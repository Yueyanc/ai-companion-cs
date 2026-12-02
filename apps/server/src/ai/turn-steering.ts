import {
  experimental_createSteering,
  type UserModelMessage
} from 'ai';
import type { MessageAttachment } from '@companion/protocol';
import type { MediaStore } from '../services/media-store.js';
import {
  encodeVideoPlaceholder,
  type MultimodalVideoPayload
} from './multimodal-provider.js';

export type AiSdkSteering = ReturnType<typeof experimental_createSteering>;

export interface SteerMessageInput {
  id?: string;
  content: string;
  attachments?: MessageAttachment[];
}

export async function buildMultimodalUserMessage(params: {
  text: string;
  attachments: MessageAttachment[];
  includeFullMedia: boolean;
  mediaStore?: MediaStore;
  videoMap: Map<string, MultimodalVideoPayload>;
  videoPrefix?: string;
}): Promise<UserModelMessage> {
  const { text, attachments, includeFullMedia, mediaStore, videoMap, videoPrefix = 'turn_vid' } =
    params;

  if (attachments.length === 0) {
    return { role: 'user', content: text };
  }

  if (!includeFullMedia) {
    const marker = attachments
      .map(a => `[${a.kind === 'video' ? '历史视频' : '历史截图'}: ${a.filename}]`)
      .join(' ');
    return { role: 'user', content: [marker, text].filter(Boolean).join('\n') };
  }

  const hasVideo = attachments.some(a => a.kind === 'video');
  const effectiveText =
    text.trim() ||
    (hasVideo
      ? '请帮我看一下这段视频/画面，指出问题并给出下一步操作建议'
      : '请帮我看一下这张截图，指出问题并给出下一步操作建议');

  const parts: Array<
    { type: 'text'; text: string } | { type: 'image'; image: string; mediaType?: string }
  > = [{ type: 'text', text: effectiveText }];

  let videoCounter = videoMap.size;
  for (const att of attachments) {
    const prepared = mediaStore
      ? await mediaStore.prepareForMultimodalLlm(att).catch(() => null)
      : att.url.startsWith('data:') || /^https?:\/\//i.test(att.url)
        ? {
            kind: att.kind,
            dataUrl: att.url,
            mediaType: att.mediaType,
            filename: att.filename,
            keyframeDataUrls: []
          }
        : null;

    if (!prepared) {
      parts.push({
        type: 'text',
        text: `[${att.kind === 'video' ? '视频附件' : '图片附件'}: ${att.filename}]`
      });
      continue;
    }

    if (prepared.kind === 'video') {
      videoCounter += 1;
      const vidId = `${videoPrefix}_${videoCounter}`;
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

  return { role: 'user', content: parts };
}

/**
 * Tracks a single in-flight AI Agent turn so inbound follow-up messages from WeCom KF
 * or the Simulator Console can immediately steer the running model (via AI SDK v7
 * `experimental_createSteering` with `interrupt: true`), preserving tool results and
 * avoiding duplicate parallel replies.
 */
export class TurnSteeringSession {
  readonly steering: AiSdkSteering = experimental_createSteering();
  readonly videoMap = new Map<string, MultimodalVideoPayload>();
  private closed = false;
  private llmStarted = false;
  private readonly closeListeners = new Set<() => void>();
  private steerCount = 0;

  constructor(
    readonly conversationId: string,
    readonly wecomKey: string,
    private readonly mediaStore?: MediaStore,
    private readonly onClose?: (session: TurnSteeringSession) => void
  ) {}

  isOpen(): boolean {
    return !this.closed;
  }

  hasSteered(): boolean {
    return this.steerCount > 0;
  }

  markLlmStarted(): void {
    this.llmStarted = true;
  }

  /**
   * Builds a multimodal user message and immediately injects it into the active turn
   * with `interrupt: true` (aborting pre-output model wait or injecting on the next step).
   *
   * Returns a promise that resolves to `true` if the active LLM turn delivered & processed
   * the steering message, or `false` if the turn ended before consuming it.
   */
  async steerAndWaitDelivery(input: SteerMessageInput): Promise<boolean> {
    if (this.closed) return false;
    const enqueued = await this.enqueueInternal(input);
    if (!enqueued) return false;
    const { outcomePromise } = enqueued;

    return new Promise<boolean>(resolve => {
      let settled = false;
      const finish = (delivered: boolean) => {
        if (settled) return;
        settled = true;
        this.closeListeners.delete(onClosedBeforeLlm);
        resolve(delivered);
      };

      const onClosedBeforeLlm = () => {
        if (!this.llmStarted) {
          finish(false);
        }
      };
      this.closeListeners.add(onClosedBeforeLlm);

      outcomePromise.then(
        outcome => finish(outcome.type === 'delivered'),
        () => finish(false)
      );
    });
  }

  /**
   * Non-blocking variant for interactive UI (Simulator): injects the steering message
   * synchronously into the active LLM stream and returns `'steered'` immediately if accepted,
   * or `'idle'` if the turn already ended.
   */
  async steerImmediate(input: SteerMessageInput): Promise<'steered' | 'idle'> {
    if (this.closed) return 'idle';
    const enqueued = await this.enqueueInternal(input);
    if (!enqueued) return 'idle';
    const { outcomePromise } = enqueued;

    // If steering already ended, AI SDK returns an immediately-resolved `not-delivered` promise.
    const probe = await Promise.race([
      outcomePromise.then(o => o.type),
      Promise.resolve<'pending'>('pending')
    ]);
    if (probe === 'not-delivered') return 'idle';
    return 'steered';
  }

  private async enqueueInternal(
    input: SteerMessageInput
  ): Promise<{ outcomePromise: ReturnType<AiSdkSteering['steer']> } | null> {
    const text = input.content.trim();
    const attachments = input.attachments ?? [];
    if (!text && attachments.length === 0) return null;

    const userMsg = await buildMultimodalUserMessage({
      text,
      attachments,
      includeFullMedia: true,
      mediaStore: this.mediaStore,
      videoMap: this.videoMap,
      videoPrefix: 'steer_vid'
    });

    if (this.closed) return null;
    this.steerCount += 1;
    const outcomePromise = this.steering.steer(userMsg, {
      ...(input.id ? { id: input.id } : {}),
      interrupt: true
    });
    return { outcomePromise };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.closeListeners) {
      listener();
    }
    this.closeListeners.clear();
    this.onClose?.(this);
  }
}

export class ActiveTurnRegistry {
  private readonly byConversation = new Map<string, TurnSteeringSession>();
  private readonly byWeComKey = new Map<string, TurnSteeringSession>();

  static makeWeComKey(openKfId: string, externalUserId: string): string {
    return `${openKfId}:${externalUserId}`;
  }

  begin(params: {
    conversationId: string;
    openKfId: string;
    externalUserId: string;
    mediaStore?: MediaStore;
  }): TurnSteeringSession {
    const wecomKey = ActiveTurnRegistry.makeWeComKey(params.openKfId, params.externalUserId);
    const session = new TurnSteeringSession(
      params.conversationId,
      wecomKey,
      params.mediaStore,
      closedSession => {
        if (this.byConversation.get(closedSession.conversationId) === closedSession) {
          this.byConversation.delete(closedSession.conversationId);
        }
        if (this.byWeComKey.get(closedSession.wecomKey) === closedSession) {
          this.byWeComKey.delete(closedSession.wecomKey);
        }
      }
    );
    this.byConversation.set(params.conversationId, session);
    this.byWeComKey.set(wecomKey, session);
    return session;
  }

  getByConversationId(conversationId: string): TurnSteeringSession | undefined {
    const s = this.byConversation.get(conversationId);
    return s?.isOpen() ? s : undefined;
  }

  getByWeComKey(openKfId: string, externalUserId: string): TurnSteeringSession | undefined {
    const s = this.byWeComKey.get(ActiveTurnRegistry.makeWeComKey(openKfId, externalUserId));
    return s?.isOpen() ? s : undefined;
  }
}
