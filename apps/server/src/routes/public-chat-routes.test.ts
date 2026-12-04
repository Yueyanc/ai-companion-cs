import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateQaInputSchema } from '@companion/protocol';
import { createCompanionServer, type CompanionRuntime } from '../app.js';
import type { ServerConfig } from '../config.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=',
  'base64'
);

function makeLockedTestConfig(): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    webDistDir: null,
    adminUsername: 'admin',
    adminPassword: 'TestPassword123!',
    sessionSecret: 'test-public-chat-signing-secret-0123456789',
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
      defaultOpenKfId: 'wk_test_kf',
      defaultServicerUserId: 'op_1',
      debounceMs: 50
    },
    langfuse: { publicKey: '', secretKey: '', baseUrl: '' },
    agent: { brandName: '绘唐 / 漫像工坊', customSystemPrompt: '', extraHandoffKeywords: '' },
    build: {
      version: 'v1.9.0',
      commitSha: 'testsha',
      buildDate: '2026-12-04T00:00:00Z',
      buildType: 'source',
      githubRepo: 'Yueyanc/ai-companion-cs',
      opsDataDir: null
    }
  };
}

describe('Anonymous public web customer support routes (/api/public/chat/*)', () => {
  let rt: CompanionRuntime | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (rt) {
      await rt.close();
      rt = null;
    }
  });

  it('supports anonymous sessions with strict admin auth intact, visitor isolation, SSE streaming, signed image upload, and live human handoff', async () => {
    const wecomFetchSpy = vi.spyOn(globalThis, 'fetch');
    rt = await createCompanionServer({ config: makeLockedTestConfig(), logger: false });

    // Seed an approved QA entry so offline retrieval preview replies immediately
    await rt.orchestrator.createQa(
      CreateQaInputSchema.parse({
        question: '新手怎么开始做海外拉新项目',
        answer: '第一步准备苹果手机，第二步配置稳定海外线路，官网教程地址 https://huitangaigc.cn/guide',
        scopeTag: '通用',
        sourceLabel: 'public_chat_test',
        status: 'approved'
      })
    );

    // 1. Admin routes remain strictly protected (401 without admin login)
    const lockedAdmin = await rt.app.inject({ method: 'GET', url: '/api/conversations' });
    expect(lockedAdmin.statusCode).toBe(401);

    // 2. Anonymous visitor A opens /chat without logging in
    const initA = await rt.app.inject({
      method: 'POST',
      url: '/api/public/chat/session',
      payload: {}
    });
    expect(initA.statusCode).toBe(200);
    const sessionA = initA.json() as {
      visitorId: string;
      visitorToken: string;
      brandName: string;
      mode: string;
      messages: unknown[];
    };
    expect(sessionA.visitorId.startsWith('web_')).toBe(true);
    expect(sessionA.visitorToken.length).toBeGreaterThan(20);
    expect(sessionA.brandName).toBe('绘唐 / 漫像工坊');
    expect(sessionA.mode).toBe('ai_active');
    expect(sessionA.messages).toEqual([]);

    // 3. Anonymous visitor A uploads a screenshot and accesses it ONLY via signed public media URL
    const uploadRes = await rt.app.inject({
      method: 'POST',
      url: '/api/public/chat/upload',
      headers: {
        'x-visitor-token': sessionA.visitorToken,
        'content-type': 'image/png',
        'x-filename': encodeURIComponent('mobile-shot.png')
      },
      payload: TINY_PNG
    });
    expect(uploadRes.statusCode).toBe(201);
    const uploaded = uploadRes.json() as {
      attachment: { url: string; mediaType: string; filename: string; kind: string };
    };
    expect(uploaded.attachment.url.startsWith('/api/public/chat/media?token=')).toBe(true);

    const signedMediaFetch = await rt.app.inject({
      method: 'GET',
      url: uploaded.attachment.url
    });
    expect(signedMediaFetch.statusCode).toBe(200);
    expect(signedMediaFetch.headers['content-type']).toContain('image/png');
    expect(signedMediaFetch.rawPayload.equals(TINY_PNG)).toBe(true);

    const tamperedMedia = await rt.app.inject({
      method: 'GET',
      url: '/api/public/chat/media?token=tampered.token'
    });
    expect(tamperedMedia.statusCode).toBe(403);

    // 4. Visitor A streams a question with the uploaded screenshot via SSE
    const streamRes = await rt.app.inject({
      method: 'POST',
      url: '/api/public/chat/stream',
      headers: {
        'x-visitor-token': sessionA.visitorToken,
        'content-type': 'application/json'
      },
      payload: {
        content: '新手怎么开始做海外拉新项目',
        attachments: [uploaded.attachment]
      }
    });
    expect(streamRes.statusCode).toBe(200);
    expect(streamRes.headers['content-type']).toContain('text/event-stream');
    expect(streamRes.body).toContain('event: start');
    expect(streamRes.body).toContain('event: delta');
    expect(streamRes.body).toContain('event: done');
    expect(streamRes.body).toContain('https://huitangaigc.cn/guide');
    // Must never leak internal tool traces or reasoning fields in public SSE stream
    expect(streamRes.body).not.toContain('toolTraces');
    expect(streamRes.body).not.toContain('reasoningText');

    // 5. Visitor B cannot see Visitor A's messages; tampered visitor token is rejected
    const initB = await rt.app.inject({
      method: 'POST',
      url: '/api/public/chat/session',
      payload: {}
    });
    const sessionB = initB.json() as { visitorId: string; visitorToken: string };
    expect(sessionB.visitorId).not.toBe(sessionA.visitorId);

    const msgB = await rt.app.inject({
      method: 'GET',
      url: '/api/public/chat/messages',
      headers: { 'x-visitor-token': sessionB.visitorToken }
    });
    expect(msgB.statusCode).toBe(200);
    expect((msgB.json() as { messages: unknown[] }).messages).toHaveLength(0);

    const badToken = await rt.app.inject({
      method: 'GET',
      url: '/api/public/chat/messages',
      headers: { 'x-visitor-token': 'forged.invalid' }
    });
    expect(badToken.statusCode).toBe(401);

    // 6. Visitor A clicks "转人工" and human mentor replies from admin console without touching WeCom API
    const handoffRes = await rt.app.inject({
      method: 'POST',
      url: '/api/public/chat/handoff',
      headers: {
        'x-visitor-token': sessionA.visitorToken,
        'content-type': 'application/json'
      },
      payload: { reason: '想咨询定制合作' }
    });
    expect(handoffRes.statusCode).toBe(200);
    const handoffBody = handoffRes.json() as { conversationId: string; mode: string };
    expect(handoffBody.mode).toBe('human_handoff');

    // Operator sends a manual reply in ConversationsView -> must NOT call WeCom API for web_public!
    await rt.orchestrator.sendHumanReply(
      handoffBody.conversationId,
      '你好，我是真人老师，看到你的截图了，我直接带你操作！',
      'ops_lead'
    );
    expect(wecomFetchSpy).not.toHaveBeenCalled();

    // Visitor A polls /api/public/chat/messages and immediately sees the human mentor's reply
    const msgA = await rt.app.inject({
      method: 'GET',
      url: '/api/public/chat/messages',
      headers: { 'x-visitor-token': sessionA.visitorToken }
    });
    expect(msgA.statusCode).toBe(200);
    const msgABody = msgA.json() as {
      mode: string;
      messages: Array<{ role: string; content: string; attachments: Array<{ url: string }> }>;
    };
    expect(msgABody.mode).toBe('human_handoff');
    expect(msgABody.messages.some(m => m.role === 'human_agent' && m.content.includes('真人老师'))).toBe(true);
    // Customer attachment URL is still returned as a signed public URL (not /api/media/...)
    const firstCustomer = msgABody.messages.find(m => m.role === 'customer')!;
    expect(firstCustomer.attachments[0]?.url.startsWith('/api/public/chat/media?token=')).toBe(true);

    // 7. Reset starts a brand-new isolated anonymous session
    const resetA = await rt.app.inject({
      method: 'POST',
      url: '/api/public/chat/session',
      headers: { 'x-visitor-token': sessionA.visitorToken },
      payload: { reset: true }
    });
    expect(resetA.statusCode).toBe(200);
    const resetBody = resetA.json() as { visitorId: string; messages: unknown[] };
    expect(resetBody.visitorId).not.toBe(sessionA.visitorId);
    expect(resetBody.messages).toHaveLength(0);
  });
});
