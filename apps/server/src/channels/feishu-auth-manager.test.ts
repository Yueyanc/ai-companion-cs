import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FollowupRepository } from '@companion/db';
import {
  buildLarkCliLoginArgs,
  FEISHU_CORE_DOCS_READONLY_SCOPES,
  FEISHU_DEVICE_AUTHORIZATION_ENDPOINT,
  FEISHU_DOCS_MEDIA_DOWNLOAD_SCOPES,
  FEISHU_GROUP_CHAT_READONLY_SCOPES,
  FEISHU_GROUP_MEDIA_DOWNLOAD_SCOPES,
  FEISHU_OAUTH_TOKEN_ENDPOINT,
  FeishuAuthManager,
  OPENAPI_SCOPES_BY_PRESET,
  resolveFeishuPresetScopes
} from './feishu-auth-manager.js';

const FORBIDDEN_SCOPES = [
  'space:document:delete',
  'space:document:move',
  'space:folder:create',
  'docx:document:create',
  'docx:document:write_only',
  'docs:document.media:upload',
  'docs:document.comment:create',
  'docs:document.comment:delete',
  'docs:permission.member:create',
  'docs:permission.member:delete',
  'docs:permission.member:transfer',
  'drive:file:upload',
  'wiki:node:create',
  'wiki:space:write_only',
  'base:app:update',
  'im:message',
  'im:message:recall',
  'im:message:update',
  'im:message.send_as_user',
  'im:message.p2p_msg:get_as_user',
  'im:chat:create_by_user',
  'im:chat:update',
  'im:chat.members:write_only',
  'search:message'
];

describe('Feishu minimal QR OAuth scopes', () => {
  it('never passes broad --domain or --recommend flags to lark-cli auth login', () => {
    for (const preset of ['docs_and_groups', 'docs_only', 'groups_only'] as const) {
      const args = buildLarkCliLoginArgs(preset);
      expect(args).not.toContain('--domain');
      expect(args).not.toContain('--recommend');
      expect(args.slice(0, 3)).toEqual(['auth', 'login', '--scope']);
      expect(args).toContain('--no-wait');
      expect(args).toContain('--json');
    }
  });

  it('requests strictly read-only cloud docs + read-only group chat + image/video download for docs_and_groups', () => {
    const scopes = resolveFeishuPresetScopes('docs_and_groups');

    expect(scopes).toContain('offline_access');
    for (const expected of [
      ...FEISHU_CORE_DOCS_READONLY_SCOPES,
      ...FEISHU_DOCS_MEDIA_DOWNLOAD_SCOPES,
      ...FEISHU_GROUP_CHAT_READONLY_SCOPES,
      ...FEISHU_GROUP_MEDIA_DOWNLOAD_SCOPES
    ]) {
      expect(scopes).toContain(expected);
    }

    for (const forbidden of FORBIDDEN_SCOPES) {
      expect(scopes).not.toContain(forbidden);
    }

    expect(OPENAPI_SCOPES_BY_PRESET.docs_and_groups.split(/\s+/)).toEqual(scopes);
  });

  it('keeps docs_only limited to cloud docs read-only + doc/drive media download with zero IM scopes', () => {
    const scopes = resolveFeishuPresetScopes('docs_only');

    expect(scopes).toContain('docs:document.media:download');
    expect(scopes).toContain('drive:file:download');
    expect(scopes.some(s => s.startsWith('im:'))).toBe(false);
    for (const forbidden of FORBIDDEN_SCOPES) {
      expect(scopes).not.toContain(forbidden);
    }
  });

  it('keeps groups_only limited to group chat read-only + IM media download with zero doc or DM scopes', () => {
    const scopes = resolveFeishuPresetScopes('groups_only');

    expect(scopes).toEqual([
      'offline_access',
      'im:chat:read',
      'im:message:readonly',
      'im:message.group_msg:get_as_user',
      'im:resource'
    ]);
    expect(scopes).not.toContain('im:message.p2p_msg:get_as_user');
    expect(scopes).not.toContain('im:message.send_as_user');
    expect(scopes.some(s => s.startsWith('docx:') || s.startsWith('wiki:') || s.startsWith('drive:'))).toBe(
      false
    );
  });

  it('intersects with enabled app scopes to include optional cloud-doc read-only scopes and exclude unenabled or write scopes', () => {
    const appScopes = new Set([
      'offline_access',
      'docx:document:readonly',
      'docs:document.content:read',
      'docs:document.media:download',
      'drive:file:download',
      'sheets:spreadsheet:readonly',
      'bitable:app:readonly',
      'slides:presentation:read',
      'im:chat:readonly',
      'im:message:readonly',
      'im:message.group_msg:get_as_user',
      'im:resource',
      // Write / DM scopes enabled on the Feishu app MUST still be filtered out:
      'space:document:delete',
      'docx:document:create',
      'im:message',
      'im:message.p2p_msg:get_as_user',
      'im:message.send_as_user',
      'base:app:update'
    ]);

    const scopes = resolveFeishuPresetScopes('docs_and_groups', appScopes);
    expect(scopes).toContain('docx:document:readonly');
    expect(scopes).toContain('docs:document.content:read');
    expect(scopes).toContain('docs:document.media:download');
    expect(scopes).toContain('drive:file:download');
    expect(scopes).toContain('sheets:spreadsheet:readonly');
    expect(scopes).toContain('bitable:app:readonly');
    expect(scopes).toContain('slides:presentation:read');
    expect(scopes).toContain('im:chat:readonly');
    expect(scopes).not.toContain('im:chat:read');
    expect(scopes).toContain('im:message:readonly');
    expect(scopes).toContain('im:message.group_msg:get_as_user');
    expect(scopes).toContain('im:resource');

    // Unenabled core scopes are excluded to avoid OAuth error 20027
    expect(scopes).not.toContain('wiki:space:read');
    // Forbidden write / DM scopes are NEVER included even if enabled on the app
    for (const forbidden of FORBIDDEN_SCOPES) {
      expect(scopes).not.toContain(forbidden);
    }
  });

  it('falls back to core scopes if enabledAppScopes has no matching functional scopes', () => {
    const scopes = resolveFeishuPresetScopes('groups_only', new Set(['offline_access']));
    expect(scopes).toEqual([
      'offline_access',
      'im:chat:read',
      'im:message:readonly',
      'im:message.group_msg:get_as_user',
      'im:resource'
    ]);
  });
});

describe('Feishu OpenAPI device QR authorization flow', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('polls open.feishu.cn/open-apis/authen/v2/oauth/token and saves account upon authorization', async () => {
    vi.useFakeTimers();

    const kv = new Map<string, string>();
    const kvStore = {
      getCursor: async (k: string) => kv.get(k) ?? null,
      setCursor: async (k: string, v: string) => {
        kv.set(k, v);
      }
    } as unknown as FollowupRepository;

    const calledUrls: string[] = [];
    let tokenPollCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calledUrls.push(url);

      if (url === FEISHU_DEVICE_AUTHORIZATION_ENDPOINT) {
        return new Response(
          JSON.stringify({
            device_code: 'dev_code_123',
            user_code: 'ABCD-1234',
            verification_uri_complete: 'https://accounts.feishu.cn/oauth/v1/user_code?user_code=ABCD-1234',
            expires_in: 600,
            interval: 3
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === FEISHU_OAUTH_TOKEN_ENDPOINT) {
        tokenPollCount += 1;
        if (tokenPollCount === 1) {
          return new Response(
            JSON.stringify({ error: 'authorization_pending', error_description: 'pending' }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            code: 0,
            access_token: 'u-access-token',
            refresh_token: 'u-refresh-token',
            expires_in: 7200,
            refresh_token_expires_in: 604800,
            scope: 'offline_access docx:document:readonly'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === 'https://open.feishu.cn/open-apis/authen/v1/user_info') {
        return new Response(
          JSON.stringify({
            data: { name: '张三', open_id: 'ou_zhangsan', avatar_url: 'https://example.com/a.png' }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('Not Found', { status: 404 });
    });

    const mgr = new FeishuAuthManager(
      {
        mode: 'openapi',
        larkCliProfile: '',
        appId: 'cli_test_app',
        appSecret: 'secret_test',
        alertChatId: ''
      },
      () => 'openapi',
      kvStore
    );

    const session = await mgr.startQrAuthSession('docs_only');
    expect(session.status).toBe('pending');
    expect(session.userCode).toBe('ABCD-1234');

    // First poll -> authorization_pending
    await vi.advanceTimersByTimeAsync(3000);
    expect(mgr.getQrAuthSession(session.sessionId)?.status).toBe('pending');

    // Second poll -> authorized + saved to vault
    await vi.advanceTimersByTimeAsync(3000);
    const done = mgr.getQrAuthSession(session.sessionId);
    expect(done?.status).toBe('authorized');
    expect(done?.userName).toBe('张三');

    const status = await mgr.getAuthStatus();
    expect(status.userAuthorized).toBe(true);
    expect(status.userName).toBe('张三');
    expect(status.accounts).toHaveLength(1);
    expect(calledUrls).toContain(FEISHU_OAUTH_TOKEN_ENDPOINT);
    expect(calledUrls).not.toContain('https://accounts.feishu.cn/oauth/v1/token');

    mgr.stopAll();
  });
});
