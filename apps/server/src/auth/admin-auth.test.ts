import { afterEach, describe, expect, it } from 'vitest';
import { createCompanionServer, type CompanionRuntime } from '../app.js';
import type { ServerConfig } from '../config.js';
import { ADMIN_COOKIE_NAME, isSupportAllowedApiRequest } from './admin-auth.js';

function makeAuthTestConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    webDistDir: null,
    adminUsername: 'admin',
    adminPassword: 'AdminPassword123!',
    sessionSecret: 'rbac-test-session-secret-0123456789abcdef',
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
    feishu: { mode: 'disabled', larkCliProfile: 'brain', appId: '', appSecret: '', alertChatId: '' },
    wecom: {
      corpId: 'ww_test',
      kfSecret: '',
      token: 'tok',
      encodingAesKey: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
      defaultOpenKfId: 'wk_test',
      defaultServicerUserId: 'ops',
      debounceMs: 50
    },
    langfuse: { publicKey: '', secretKey: '', baseUrl: '' },
    agent: { brandName: '绘唐 / 漫像工坊', customSystemPrompt: '', extraHandoffKeywords: '' },
    build: {
      version: 'v1.8.0',
      commitSha: 'testsha',
      buildDate: '2026-12-03T00:00:00Z',
      buildType: 'source',
      githubRepo: 'Yueyanc/ai-companion-cs',
      opsDataDir: null
    },
    ...overrides
  };
}

function extractSessionCookie(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find(c => String(c).startsWith(`${ADMIN_COOKIE_NAME}=`));
  if (!matched) return '';
  return String(matched).split(';')[0] ?? '';
}

describe('RBAC support allowlist & AdminAuthManager end-to-end', () => {
  const runtimes: CompanionRuntime[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) {
      const rt = runtimes.pop();
      if (rt) await rt.close();
    }
  });

  it('strictly allows only the 4 support modules + supporting reads and blocks admin/system/knowledge/qa APIs', () => {
    // Allowed
    expect(isSupportAllowedApiRequest('GET', '/api/overview')).toBe(true);
    expect(isSupportAllowedApiRequest('GET', '/api/knowledge/tags')).toBe(true);
    expect(isSupportAllowedApiRequest('POST', '/api/auth/change-password')).toBe(true);
    expect(isSupportAllowedApiRequest('GET', '/api/simulator/testers')).toBe(true);
    expect(isSupportAllowedApiRequest('POST', '/api/simulator/stream')).toBe(true);
    expect(isSupportAllowedApiRequest('GET', '/api/conversations?mode=human_handoff')).toBe(true);
    expect(isSupportAllowedApiRequest('POST', '/api/conversations/conv_1/human-reply')).toBe(true);
    expect(isSupportAllowedApiRequest('GET', '/api/clients')).toBe(true);
    expect(isSupportAllowedApiRequest('PATCH', '/api/clients/cli_1')).toBe(true);
    expect(isSupportAllowedApiRequest('GET', '/api/followups')).toBe(true);
    expect(isSupportAllowedApiRequest('POST', '/api/activation-codes')).toBe(true);
    expect(isSupportAllowedApiRequest('GET', '/api/media/feishu/doc/token123')).toBe(true);

    // Blocked (system updates, settings, knowledge docs/qa, feishu auth, qa promotion, user management, traversal)
    expect(isSupportAllowedApiRequest('GET', '/api/system/version')).toBe(false);
    expect(isSupportAllowedApiRequest('POST', '/api/system/upgrade')).toBe(false);
    expect(isSupportAllowedApiRequest('POST', '/api/system/rollback')).toBe(false);
    expect(isSupportAllowedApiRequest('POST', '/api/system/backup')).toBe(false);
    expect(isSupportAllowedApiRequest('GET', '/api/settings')).toBe(false);
    expect(isSupportAllowedApiRequest('PUT', '/api/settings')).toBe(false);
    expect(isSupportAllowedApiRequest('GET', '/api/knowledge/docs')).toBe(false);
    expect(isSupportAllowedApiRequest('POST', '/api/knowledge/tags')).toBe(false);
    expect(isSupportAllowedApiRequest('GET', '/api/knowledge/qa')).toBe(false);
    expect(isSupportAllowedApiRequest('GET', '/api/feishu/auth/status')).toBe(false);
    expect(isSupportAllowedApiRequest('POST', '/api/messages/msg_1/promote-qa')).toBe(false);
    expect(isSupportAllowedApiRequest('GET', '/api/admin/users')).toBe(false);
    expect(isSupportAllowedApiRequest('POST', '/api/admin/users')).toBe(false);
    expect(isSupportAllowedApiRequest('GET', '/api/simulator/../settings')).toBe(false);
  });

  it('enforces end-to-end RBAC isolation for support users and instant revocation on disable', async () => {
    const rt = await createCompanionServer({
      config: makeAuthTestConfig(),
      enableScheduler: false,
      logger: false
    });
    runtimes.push(rt);

    // 1. Admin logs in
    const adminLogin = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'AdminPassword123!' }
    });
    expect(adminLogin.statusCode).toBe(200);
    expect(adminLogin.json()).toMatchObject({
      ok: true,
      username: 'admin',
      role: 'admin'
    });
    const adminCookie = extractSessionCookie(adminLogin);
    expect(adminCookie).toContain(`${ADMIN_COOKIE_NAME}=`);

    // 2. Admin creates an external support account
    const createRes = await rt.app.inject({
      method: 'POST',
      url: '/api/admin/users',
      headers: { cookie: adminCookie },
      payload: {
        username: 'kf_xiaowang',
        displayName: '外包客服-小王',
        password: 'SupportPassword123!',
        role: 'support'
      }
    });
    expect(createRes.statusCode).toBe(201);
    const createdUser = (createRes.json() as { user: { id: string; role: string } }).user;
    expect(createdUser.role).toBe('support');

    // 3. Support user logs in
    const supportLogin = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'kf_xiaowang', password: 'SupportPassword123!' }
    });
    expect(supportLogin.statusCode).toBe(200);
    expect(supportLogin.json()).toMatchObject({
      ok: true,
      username: 'kf_xiaowang',
      role: 'support',
      displayName: '外包客服-小王'
    });
    const supportCookie = extractSessionCookie(supportLogin);

    // 4. Support user CAN access the 4 allowed pages' APIs
    for (const allowedUrl of [
      '/api/overview',
      '/api/knowledge/tags',
      '/api/simulator/testers',
      '/api/conversations',
      '/api/clients',
      '/api/activation-codes'
    ]) {
      const res = await rt.app.inject({
        method: 'GET',
        url: allowedUrl,
        headers: { cookie: supportCookie }
      });
      expect(res.statusCode, `expected 200 on ${allowedUrl}`).toBe(200);
    }

    // 5. Support user gets 403 FORBIDDEN on restricted APIs (updates, settings, docs, qa, promote-qa, admin users)
    const blockedRequests: Array<{ method: 'GET' | 'POST'; url: string }> = [
      { method: 'GET', url: '/api/system/version' },
      { method: 'POST', url: '/api/system/upgrade' },
      { method: 'POST', url: '/api/system/rollback' },
      { method: 'GET', url: '/api/settings' },
      { method: 'GET', url: '/api/knowledge/docs' },
      { method: 'POST', url: '/api/knowledge/tags' },
      { method: 'GET', url: '/api/knowledge/qa' },
      { method: 'GET', url: '/api/feishu/auth/status' },
      { method: 'POST', url: '/api/messages/msg_1/promote-qa' },
      { method: 'GET', url: '/api/admin/users' }
    ];
    for (const reqSpec of blockedRequests) {
      const res = await rt.app.inject({
        method: reqSpec.method,
        url: reqSpec.url,
        headers: { cookie: supportCookie },
        payload: reqSpec.method === 'POST' ? {} : undefined
      });
      expect(res.statusCode, `expected 403 on ${reqSpec.method} ${reqSpec.url}`).toBe(403);
    }

    // 6. Admin cannot disable or delete self
    const listRes = await rt.app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: { cookie: adminCookie }
    });
    const adminRow = (
      listRes.json() as { users: Array<{ id: string; username: string }> }
    ).users.find(u => u.username === 'admin')!;
    const selfDisableRes = await rt.app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${adminRow.id}`,
      headers: { cookie: adminCookie },
      payload: { disabled: true }
    });
    expect(selfDisableRes.statusCode).toBe(400);

    // 7. Admin disables support user -> existing support cookie is IMMEDIATELY invalidated (401)
    const disableRes = await rt.app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${createdUser.id}`,
      headers: { cookie: adminCookie },
      payload: { disabled: true }
    });
    expect(disableRes.statusCode).toBe(200);

    const afterDisable = await rt.app.inject({
      method: 'GET',
      url: '/api/conversations',
      headers: { cookie: supportCookie }
    });
    expect(afterDisable.statusCode).toBe(401);

    const reloginDisabled = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'kf_xiaowang', password: 'SupportPassword123!' }
    });
    expect(reloginDisabled.statusCode).toBe(403);
  });
});
