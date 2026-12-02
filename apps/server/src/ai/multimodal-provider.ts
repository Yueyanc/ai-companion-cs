import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, type ModelMessage } from 'ai';
import type { MessageAttachment } from '@companion/protocol';
import type { LlmConfig } from './companion-agent.js';
import type { MediaStore } from '../services/media-store.js';

export interface MultimodalVideoPayload {
  dataUrl: string;
  mediaType: string;
  filename: string;
  keyframeDataUrls: string[];
}

const VIDEO_SENTINEL_PREFIX = '__COMPANION_VIDEO_PART__:';
const VIDEO_SENTINEL_SUFFIX = '__';

export function encodeVideoPlaceholder(id: string): string {
  return `${VIDEO_SENTINEL_PREFIX}${id}${VIDEO_SENTINEL_SUFFIX}`;
}

function decodeVideoPlaceholder(text: string): string | null {
  if (!text.startsWith(VIDEO_SENTINEL_PREFIX) || !text.endsWith(VIDEO_SENTINEL_SUFFIX)) {
    return null;
  }
  return text.slice(VIDEO_SENTINEL_PREFIX.length, -VIDEO_SENTINEL_SUFFIX.length);
}

/**
 * Rewrites OpenAI-compatible chat/completions request bodies so our video placeholder parts
 * become standard multimodal `video_url` content parts (or `image_url` keyframes on fallback).
 */
export function rewriteChatBodyWithVideoParts(
  rawBody: string,
  videoMap: Map<string, MultimodalVideoPayload>,
  mode: 'video_url' | 'keyframes'
): { body: string; replacedCount: number; hasFallbackFrames: boolean } {
  let replacedCount = 0;
  let hasFallbackFrames = false;
  if (videoMap.size === 0 || !rawBody.includes(VIDEO_SENTINEL_PREFIX)) {
    return { body: rawBody, replacedCount: 0, hasFallbackFrames: false };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return { body: rawBody, replacedCount: 0, hasFallbackFrames: false };
  }

  const messages = Array.isArray(parsed.messages) ? parsed.messages : null;
  if (!messages) return { body: rawBody, replacedCount: 0, hasFallbackFrames: false };

  for (const rawMsg of messages) {
    if (!rawMsg || typeof rawMsg !== 'object') continue;
    const msg = rawMsg as Record<string, unknown>;
    if (!Array.isArray(msg.content)) continue;

    const nextContent: unknown[] = [];
    for (const part of msg.content) {
      if (
        part &&
        typeof part === 'object' &&
        (part as Record<string, unknown>).type === 'text' &&
        typeof (part as Record<string, unknown>).text === 'string'
      ) {
        const vidId = decodeVideoPlaceholder(String((part as Record<string, unknown>).text));
        if (vidId && videoMap.has(vidId)) {
          const payload = videoMap.get(vidId)!;
          replacedCount += 1;
          if (payload.keyframeDataUrls.length > 0) hasFallbackFrames = true;

          if (mode === 'video_url') {
            nextContent.push({
              type: 'video_url',
              video_url: { url: payload.dataUrl }
            });
          } else if (payload.keyframeDataUrls.length > 0) {
            nextContent.push({
              type: 'text',
              text: `[视频「${payload.filename}」按时间抽取的 ${payload.keyframeDataUrls.length} 张连续关键帧]`
            });
            for (const frameUrl of payload.keyframeDataUrls) {
              nextContent.push({
                type: 'image_url',
                image_url: { url: frameUrl }
              });
            }
          } else {
            nextContent.push({
              type: 'text',
              text: `[视频附件: ${payload.filename}（当前模型接口暂不支持直接解析 video_url）]`
            });
          }
          continue;
        }
      }
      nextContent.push(part);
    }
    msg.content = nextContent;
  }

  return {
    body: JSON.stringify(parsed),
    replacedCount,
    hasFallbackFrames
  };
}

/**
 * Creates an OpenAI-compatible AI SDK provider that natively supports BOTH `image_url`
 * AND `video_url` payloads (Bypassing `@ai-sdk/openai-compatible`'s lack of `video/*`
 * file-part support) with transparent automatic fallback to `ffmpeg` keyframes if an
 * image-only vision model rejects `video_url`.
 */
export function createMultimodalOpenAICompatible(params: {
  name: string;
  baseURL: string;
  apiKey: string;
  videoMap?: Map<string, MultimodalVideoPayload>;
}) {
  const videoMap = params.videoMap;
  if (!videoMap || videoMap.size === 0) {
    return createOpenAICompatible({
      name: params.name,
      baseURL: params.baseURL,
      apiKey: params.apiKey
    });
  }

  const multimodalFetch: typeof fetch = async (input, init) => {
    if (init?.method?.toUpperCase() === 'POST' && typeof init.body === 'string') {
      const rewritten = rewriteChatBodyWithVideoParts(init.body, videoMap, 'video_url');
      if (rewritten.replacedCount > 0) {
        const primaryRes = await fetch(input, { ...init, body: rewritten.body });
        if (primaryRes.ok || !rewritten.hasFallbackFrames) {
          return primaryRes;
        }
        if (primaryRes.status === 400 || primaryRes.status === 413 || primaryRes.status === 422) {
          // Transparently retry with extracted video keyframes for image-only vision models
          const fallback = rewriteChatBodyWithVideoParts(init.body, videoMap, 'keyframes');
          return fetch(input, { ...init, body: fallback.body });
        }
        return primaryRes;
      }
    }
    return fetch(input, init);
  };

  return createOpenAICompatible({
    name: params.name,
    baseURL: params.baseURL,
    apiKey: params.apiKey,
    fetch: multimodalFetch
  });
}

/**
 * Uses the user's configured multimodal LLM to transcribe & summarize key rules, prices,
 * dates, error details, or operational steps from Feishu group screenshots or videos so
 * the Q&A Autopilot Distiller can accurately ingest visual announcements.
 */
export async function describeMediaWithMultimodalLlm(params: {
  llmCfg: LlmConfig;
  mediaStore: MediaStore;
  attachments: MessageAttachment[];
  contextText?: string;
  instruction?: string;
  maxOutputChars?: number;
}): Promise<string> {
  if (!params.llmCfg.apiKey.trim() || !params.llmCfg.baseUrl.trim()) return '';
  if (params.attachments.length === 0) return '';

  const videoMap = new Map<string, MultimodalVideoPayload>();
  const parts: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; image: string; mediaType?: string }
  > = [];

  const promptIntro =
    params.instruction?.trim() ||
    [
      '请仔细查看下面这张图片或这段视频（来自内部运营群通知/教程/报错截图或录屏）。',
      '要求：',
      '1. 准确提取画面中所有关键文字信息（项目名称、规则变化、单价/结算周期、具体日期与截止时间、操作步骤、报错文案）；',
      '2. 去除个人隐私（手机号、微信号、具体姓名/UID）；',
      '3. 若是纯表情包、无关寒暄图或无业务信息，直接回复「无业务信息」；',
      '4. 用简洁纯文本输出（不要 Markdown 符号），控制在 300 字以内。',
      params.contextText?.trim() ? `附带消息文字：${params.contextText.trim().slice(0, 300)}` : ''
    ]
      .filter(Boolean)
      .join('\n');

  parts.push({ type: 'text', text: promptIntro });

  let addedMedia = 0;
  for (const att of params.attachments.slice(0, 4)) {
    const prepared = await params.mediaStore.prepareForMultimodalLlm(att).catch(() => null);
    if (!prepared) continue;
    addedMedia += 1;
    if (prepared.kind === 'video') {
      const vidId = `desc_vid_${addedMedia}`;
      videoMap.set(vidId, {
        dataUrl: prepared.dataUrl,
        mediaType: prepared.mediaType,
        filename: prepared.filename,
        keyframeDataUrls: prepared.keyframeDataUrls
      });
      parts.push({ type: 'text', text: encodeVideoPlaceholder(vidId) });
    } else {
      parts.push({
        type: 'image',
        image: prepared.dataUrl,
        mediaType: prepared.mediaType
      });
    }
  }

  if (addedMedia === 0) return '';

  const provider = createMultimodalOpenAICompatible({
    name: 'multimodal-media-reader',
    baseURL: params.llmCfg.baseUrl,
    apiKey: params.llmCfg.apiKey,
    videoMap
  });

  const messages: ModelMessage[] = [{ role: 'user', content: parts }];
  const res = await generateText({
    model: provider(params.llmCfg.model),
    messages,
    temperature: 0.1
  });

  const summary = res.text.trim();
  if (!summary || /^无业务信息[。！!]*$/.test(summary)) return '';
  const maxChars = params.maxOutputChars ?? 1200;
  return summary.slice(0, maxChars);
}
