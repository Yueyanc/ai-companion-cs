import { generateText } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createMultimodalOpenAICompatible,
  encodeVideoPlaceholder,
  rewriteChatBodyWithVideoParts,
  type MultimodalVideoPayload
} from './multimodal-provider.js';

describe('multimodal-provider (native video_url + automatic keyframe fallback)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rewrites video sentinel parts into native video_url and keyframe image_url payloads', () => {
    const videoMap = new Map<string, MultimodalVideoPayload>([
      [
        'vid_0',
        {
          dataUrl: 'data:video/mp4;base64,AAAAIGZ0eXBpc29t',
          mediaType: 'video/mp4',
          filename: 'screen-record.mp4',
          keyframeDataUrls: [
            'data:image/jpeg;base64,/9j/frame1',
            'data:image/jpeg;base64,/9j/frame2'
          ]
        }
      ]
    ]);

    const rawBody = JSON.stringify({
      model: 'gemini-2.5-pro',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: encodeVideoPlaceholder('vid_0') },
            { type: 'text', text: '这段录屏里报错是什么原因？' }
          ]
        }
      ]
    });

    const nativeResult = rewriteChatBodyWithVideoParts(rawBody, videoMap, 'video_url');
    expect(nativeResult.replacedCount).toBe(1);
    expect(nativeResult.hasFallbackFrames).toBe(true);
    const nativeParsed = JSON.parse(nativeResult.body) as {
      messages: Array<{ content: Array<Record<string, unknown>> }>;
    };
    expect(nativeParsed.messages[0]?.content).toEqual([
      {
        type: 'video_url',
        video_url: { url: 'data:video/mp4;base64,AAAAIGZ0eXBpc29t' }
      },
      { type: 'text', text: '这段录屏里报错是什么原因？' }
    ]);

    const fallbackResult = rewriteChatBodyWithVideoParts(rawBody, videoMap, 'keyframes');
    expect(fallbackResult.replacedCount).toBe(1);
    const fallbackParsed = JSON.parse(fallbackResult.body) as {
      messages: Array<{ content: Array<Record<string, unknown>> }>;
    };
    expect(fallbackParsed.messages[0]?.content).toEqual([
      {
        type: 'text',
        text: '[视频「screen-record.mp4」按时间抽取的 2 张连续关键帧]'
      },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/frame1' } },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/frame2' } },
      { type: 'text', text: '这段录屏里报错是什么原因？' }
    ]);
  });

  it('sends video_url first and transparently falls back to keyframes when upstream rejects video_url with HTTP 400', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      const parsed = JSON.parse(bodyStr) as Record<string, unknown>;
      capturedBodies.push(parsed);

      if (capturedBodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'video_url is not supported by this model' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          id: 'chatcmpl_test_1',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'vision-model',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '看到录屏第2步报备弹窗提示账号重复添加。' },
              finish_reason: 'stop'
            }
          ],
          usage: { prompt_tokens: 10, completion_tokens: 12, total_tokens: 22 }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const videoMap = new Map<string, MultimodalVideoPayload>([
      [
        'vid_1',
        {
          dataUrl: 'data:video/mp4;base64,AAAAIGZ0eXBpc29t',
          mediaType: 'video/mp4',
          filename: 'demo.mp4',
          keyframeDataUrls: ['data:image/jpeg;base64,/9j/frameA']
        }
      ]
    ]);

    const provider = createMultimodalOpenAICompatible({
      name: 'test-mm',
      baseURL: 'https://example.invalid/v1',
      apiKey: 'sk-test-key',
      videoMap
    });

    const res = await generateText({
      model: provider('vision-model'),
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: encodeVideoPlaceholder('vid_1') },
            { type: 'text', text: '帮我看下录屏哪里报错' }
          ]
        }
      ]
    });

    expect(res.text).toContain('报备弹窗提示账号重复添加');
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const firstContent = (
      capturedBodies[0]?.messages as Array<{ content: Array<Record<string, unknown>> }>
    )[0]?.content;
    expect(firstContent?.some(p => p.type === 'video_url')).toBe(true);

    const secondContent = (
      capturedBodies[1]?.messages as Array<{ content: Array<Record<string, unknown>> }>
    )[0]?.content;
    expect(secondContent?.some(p => p.type === 'video_url')).toBe(false);
    expect(secondContent?.some(p => p.type === 'image_url')).toBe(true);
  });
});
