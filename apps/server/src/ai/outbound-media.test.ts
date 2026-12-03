import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCompanionServer, type CompanionRuntime } from '../app.js';
import { WeComKfClient } from '../channels/wecom-kf-client.js';
import type { ServerConfig } from '../config.js';
import { isSafePublicHttpUrl, MediaStore } from '../services/media-store.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=',
  'base64'
);
// Minimal valid ftyp MP4 header bytes recognized by detectMediaTypeFromBuffer
const TINY_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32
]);

function makeTestConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    webDistDir: null,
    adminUsername: 'admin',
    adminPassword: '',
    sessionSecret: 'test-secret',
    databaseUrl: ':memory:',
    embeddingDimensions: 32,
    llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat' },
    embedding: {
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: '',
      model: 'BAAI/bge-m3',
      dimensions: 32
    },
    rerank: {
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: '',
      model: 'BAAI/bge-reranker-v2-m3'
    },
    feishu: {
      mode: 'disabled',
      larkCliProfile: 'brain',
      appId: '',
      appSecret: '',
      alertChatId: ''
    },
    wecom: {
      corpId: 'ww_test_corp',
      kfSecret: 'kf_test_secret',
      token: '',
      encodingAesKey: '',
      defaultOpenKfId: 'wk_main',
      defaultServicerUserId: 'op_1',
      debounceMs: 50
    },
    langfuse: { publicKey: '', secretKey: '', baseUrl: '' },
    agent: { brandName: '绘唐 / 漫像工坊', customSystemPrompt: '', extraHandoffKeywords: '' },
    build: {
      version: 'v1.6.0',
      commitSha: 'testsha',
      buildDate: '2026-12-03T00:00:00Z',
      buildType: 'source',
      githubRepo: 'Yueyanc/ai-companion-cs',
      opsDataDir: null
    },
    ...overrides
  };
}

describe('AI outbound image & video replies', () => {
  const runtimes: CompanionRuntime[] = [];
  const stores: MediaStore[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (runtimes.length > 0) {
      await runtimes.pop()?.close();
    }
    while (stores.length > 0) {
      await stores.pop()?.close();
    }
  });

  it('blocks private/loopback URLs in isSafePublicHttpUrl while allowing public HTTPS URLs', () => {
    expect(isSafePublicHttpUrl('https://cdn.example.com/tutorial.png')).toBe(true);
    expect(isSafePublicHttpUrl('http://127.0.0.1:3800/api/media/med_1')).toBe(false);
    expect(isSafePublicHttpUrl('http://localhost/secret.png')).toBe(false);
    expect(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isSafePublicHttpUrl('http://192.168.1.10/a.mp4')).toBe(false);
    expect(isSafePublicHttpUrl('http://10.0.0.5/a.png')).toBe(false);
    expect(isSafePublicHttpUrl('http://172.16.0.1/a.png')).toBe(false);
    expect(isSafePublicHttpUrl('file:///etc/passwd')).toBe(false);
  });

  it('uploads temporary image/video and sends image/video messages via WeComKfClient', async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      requests.push({ url, method, body: init?.body });

      if (url.includes('/gettoken')) {
        return new Response(
          JSON.stringify({ errcode: 0, access_token: 'tok_wecom_123', expires_in: 7200 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/media/upload') && url.includes('type=image')) {
        return new Response(
          JSON.stringify({ errcode: 0, type: 'image', media_id: 'media_img_001' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/media/upload') && url.includes('type=video')) {
        return new Response(
          JSON.stringify({ errcode: 0, type: 'video', media_id: 'media_vid_002' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/kf/send_msg')) {
        return new Response(JSON.stringify({ errcode: 0, msgid: 'kf_msg_ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('not found', { status: 404 });
    });

    const client = new WeComKfClient(makeTestConfig().wecom);

    const imgUpload = await client.uploadTempMedia({
      type: 'image',
      buffer: TINY_PNG,
      filename: 'guide.png',
      mediaType: 'image/png'
    });
    expect(imgUpload).toEqual({ ok: true, mediaId: 'media_img_001' });

    const imgSent = await client.sendImageMessage({
      openKfId: 'wk_main',
      externalUserId: 'wm_learner_1',
      mediaId: imgUpload.mediaId!
    });
    expect(imgSent).toEqual({ ok: true, msgid: 'kf_msg_ok' });

    const vidUpload = await client.uploadTempMedia({
      type: 'video',
      buffer: TINY_MP4,
      filename: 'demo.mp4',
      mediaType: 'video/mp4'
    });
    expect(vidUpload).toEqual({ ok: true, mediaId: 'media_vid_002' });

    const vidSent = await client.sendVideoMessage({
      openKfId: 'wk_main',
      externalUserId: 'wm_learner_1',
      mediaId: vidUpload.mediaId!
    });
    expect(vidSent).toEqual({ ok: true, msgid: 'kf_msg_ok' });

    const sendCalls = requests
      .filter(r => r.url.includes('/kf/send_msg'))
      .map(r => JSON.parse(String(r.body)) as Record<string, unknown>);
    expect(sendCalls).toHaveLength(2);
    expect(sendCalls[0]).toMatchObject({
      touser: 'wm_learner_1',
      open_kfid: 'wk_main',
      msgtype: 'image',
      image: { media_id: 'media_img_001' }
    });
    expect(sendCalls[1]).toMatchObject({
      touser: 'wm_learner_1',
      open_kfid: 'wk_main',
      msgtype: 'video',
      video: { media_id: 'media_vid_002' }
    });
  });

  it('persists assistant outbound image/video attachments and delivers them via WeCom KF respecting 5-msg window quota', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig() });
    runtimes.push(rt);

    const savedImg = await rt.mediaStore.saveBuffer({
      buffer: TINY_PNG,
      mediaType: 'image/png',
      filename: '报备按钮位置.png'
    });
    const savedVid = await rt.mediaStore.saveBuffer({
      buffer: TINY_MP4,
      mediaType: 'video/mp4',
      filename: '报备演示.mp4'
    });
    const imgAtt = rt.mediaStore.toAttachment(savedImg);
    const vidAtt = rt.mediaStore.toAttachment(savedVid);

    // Mock WeCom HTTP API calls
    const sentPayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/gettoken')) {
        return new Response(
          JSON.stringify({ errcode: 0, access_token: 'tok_live', expires_in: 7200 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/media/upload')) {
        const isVid = url.includes('type=video');
        return new Response(
          JSON.stringify({ errcode: 0, media_id: isVid ? 'mid_vid' : 'mid_img' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/kf/send_msg')) {
        sentPayloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ errcode: 0, msgid: `m_${sentPayloads.length}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('not found', { status: 404 });
    });

    // Spy on agent turn to simulate LLM calling send_media_to_user with 1 image + 1 video
    const agent = (rt.orchestrator as unknown as { getAgent: () => { handleCustomerTurn: (...args: unknown[]) => unknown } }).getAgent();
    vi.spyOn(agent, 'handleCustomerTurn').mockResolvedValue({
      replyText: '报备按钮截图和演示视频发你啦，按图里红框点就行。',
      reasoningText: '',
      attachments: [imgAtt, vidAtt],
      handedOff: false,
      handoffReason: null,
      toolTraces: [
        {
          toolName: 'send_media_to_user',
          args: { mediaUrls: [imgAtt.url, vidAtt.url] },
          resultPreview: '已附带发送 1 张图片、1 段视频',
          durationMs: 12
        }
      ],
      citations: [],
      modelUsed: 'mock-llm'
    });

    const result = await rt.orchestrator.processCustomerMessageBatch({
      openKfId: 'wk_main',
      externalUserId: 'wm_student_media_1',
      nickname: '视频测试学员',
      messages: [{ content: '老师报备入口在哪？有教程截图或视频吗？' }],
      combinedContent: '老师报备入口在哪？有教程截图或视频吗？',
      deliverViaWeCom: true
    });

    // 1. Persisted on assistant message in DB
    expect(result.assistantMessage?.attachments).toHaveLength(2);
    expect(result.assistantMessage?.attachments[0]?.kind).toBe('image');
    expect(result.assistantMessage?.attachments[1]?.kind).toBe('video');

    // 2. Delivered via WeCom KF as 1 text + 1 image + 1 video (3/5 window quota consumed)
    expect(sentPayloads.map(p => p.msgtype)).toEqual(['text', 'image', 'video']);
    expect(sentPayloads[1]?.image).toEqual({ media_id: 'mid_img' });
    expect(sentPayloads[2]?.video).toEqual({ media_id: 'mid_vid' });
    expect(result.client.windowQuotaLeft).toBe(2);
  });

  it('prepares local image and MP4 video cleanly via MediaStore.prepareForWeComUpload', async () => {
    const store = new MediaStore(':memory:');
    stores.push(store);

    const imgEntry = await store.saveBuffer({
      buffer: TINY_PNG,
      mediaType: 'image/png',
      filename: 'step1.png'
    });
    const vidEntry = await store.saveBuffer({
      buffer: TINY_MP4,
      mediaType: 'video/mp4',
      filename: 'step2.mp4'
    });

    const prepImg = await store.prepareForWeComUpload(store.toAttachment(imgEntry));
    expect(prepImg.kind).toBe('image');
    expect(prepImg.buffer.equals(TINY_PNG)).toBe(true);

    const prepVid = await store.prepareForWeComUpload(store.toAttachment(vidEntry));
    expect(prepVid.kind).toBe('video');
    expect(prepVid.mediaType).toBe('video/mp4');
    expect(prepVid.buffer.equals(TINY_MP4)).toBe(true);
  });

  it('resolves local + Feishu doc media in send_media_to_user tool, deduplicates, and reports inaccessible assets gracefully', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig() });
    runtimes.push(rt);

    const savedImg = await rt.mediaStore.saveBuffer({
      buffer: TINY_PNG,
      mediaType: 'image/png',
      filename: 'local_guide.png'
    });
    const localUrl = rt.mediaStore.toAttachment(savedImg).url;

    const agent = (
      rt.orchestrator as unknown as {
        getAgent: () => {
          buildAgentTools: (ctx: unknown) => {
            send_media_to_user: {
              execute: (args: { mediaUrls: string[]; reason?: string }) => Promise<{
                ok: boolean;
                attachedCount: number;
                attached: Array<{ kind: string; url: string; filename: string }>;
                failed?: Array<{ url: string; reason: string }>;
              }>;
            };
          };
          feishuClient?: { downloadDocMedia: (...args: unknown[]) => unknown };
        };
      }
    ).getAgent();

    // Stub Feishu media download: 1 succeeds with MP4 video, 1 throws 403
    vi.spyOn(agent.feishuClient!, 'downloadDocMedia').mockImplementation(async (token: unknown) => {
      if (token === 'feishu_vid_ok') {
        return { buffer: TINY_MP4, contentType: 'video/mp4', filename: 'feishu_demo.mp4' };
      }
      throw Object.assign(new Error('403 Forbidden'), { statusCode: 403 });
    });

    const outboundAttachments: Array<{ kind: string; url: string; filename: string }> = [];
    const tools = agent.buildAgentTools({
      client: {
        id: 'cli_1',
        openKfId: 'wk_main',
        externalUserId: 'wm_1',
        nickname: '测试学员',
        tier: 'personal',
        allowedScopes: ['*']
      },
      conversation: { id: 'conv_1' },
      toolTraces: [],
      citations: [],
      outboundAttachments,
      handoffState: { handedOff: false, handoffReason: null }
    });

    const res = await tools.send_media_to_user.execute({
      mediaUrls: [
        localUrl,
        '/api/media/feishu/doc/feishu_vid_ok#video',
        '/api/media/feishu/doc/feishu_403_blocked'
      ],
      reason: '发送操作截图和教学视频'
    });

    expect(res.ok).toBe(true);
    expect(res.attachedCount).toBe(2);
    expect(outboundAttachments).toHaveLength(2);
    expect(outboundAttachments[0]?.kind).toBe('image');
    expect(outboundAttachments[1]?.kind).toBe('video');
    expect(outboundAttachments[1]?.url).toBe('/api/media/fs_doc_feishu_vid_ok');
    expect(res.failed).toHaveLength(1);
    expect(res.failed?.[0]?.url).toBe('/api/media/feishu/doc/feishu_403_blocked');

    // Calling again with duplicate localUrl does not duplicate outboundAttachments
    const dupRes = await tools.send_media_to_user.execute({ mediaUrls: [localUrl] });
    expect(dupRes.ok).toBe(true);
    expect(outboundAttachments).toHaveLength(2);
  });
});
