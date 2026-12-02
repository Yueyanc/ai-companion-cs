import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { FollowupRepository } from '@companion/db';
import type {
  FeishuAccountSummary,
  FeishuAuthStatus,
  FeishuQrAuthSession,
  FeishuQrScopePreset
} from '@companion/protocol';
import QRCode from 'qrcode';
import {
  buildEnhancedPath,
  resolveLarkCliBinary,
  runLarkCli,
  type FeishuSyncConfig
} from './feishu-sync-client.js';

export interface StoredOpenApiAccount {
  id: string;
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  refreshExpiresAtMs: number;
  scopes: string[];
  userName: string;
  openId: string;
  avatarUrl: string;
  authorizedAt: string;
}

interface StoredOpenApiVault {
  activeAccountId: string | null;
  accounts: StoredOpenApiAccount[];
}

interface ActiveQrSession {
  session: FeishuQrAuthSession;
  expiresAtMs: number;
  child?: ChildProcess;
  pollTimer?: NodeJS.Timeout;
  cancelled: boolean;
}

const LEGACY_FEISHU_USER_TOKEN_KEY = 'feishu:oauth:user_token';
const FEISHU_ACCOUNTS_VAULT_KEY = 'feishu:oauth:accounts_v2';

export const FEISHU_DEVICE_AUTHORIZATION_ENDPOINT =
  'https://accounts.feishu.cn/oauth/v1/device_authorization';
export const FEISHU_OAUTH_TOKEN_ENDPOINT =
  'https://open.feishu.cn/open-apis/authen/v2/oauth/token';

/**
 * Minimal read-only Feishu scopes — strictly excludes write/create/edit/delete/upload/permission/send/p2p scopes.
 *
 * 1. Cloud Docs (all read-only): Docx, Docs content & comments, Whiteboard, Docs search, Drive list/metadata, Wiki spaces & nodes
 * 2. Group Chat history (read-only): Group list/search & group message history (excludes 1-on-1 p2p DMs & sending)
 * 3. Image & video download: Doc media download, Drive file download, IM message image/video resource download
 */
export const FEISHU_CORE_DOCS_READONLY_SCOPES = [
  'docx:document:readonly',
  'docs:document.content:read',
  'docs:document.comment:read',
  'board:whiteboard:node:read',
  'search:docs:read',
  'space:document:retrieve',
  'drive:drive.metadata:readonly',
  'wiki:space:read',
  'wiki:space:retrieve',
  'wiki:node:read',
  'wiki:node:retrieve'
] as const;

/**
 * Additional read-only cloud-doc scopes (legacy coarse read-only scopes + Sheets / Bitable / Slides / Mindnote).
 * In `lark-cli` mode these are intersected with `lark-cli auth scopes --json` so we automatically cover all
 * cloud-doc read-only scopes enabled on the app without ever requesting unenabled scopes (which triggers error 20027).
 */
export const FEISHU_OPTIONAL_DOCS_READONLY_SCOPES = [
  'drive:drive:readonly',
  'wiki:wiki:readonly',
  'docs:doc:readonly',
  'sheets:spreadsheet:readonly',
  'sheets:spreadsheet:read',
  'sheets:spreadsheet.meta:read',
  'bitable:app:readonly',
  'base:app:read',
  'base:table:read',
  'base:field:read',
  'base:view:read',
  'base:record:retrieve',
  'slides:presentation:read',
  'mindnote:node:read'
] as const;

export const FEISHU_DOCS_MEDIA_DOWNLOAD_SCOPES = [
  'docs:document.media:download',
  'drive:file:download'
] as const;

export const FEISHU_GROUP_CHAT_READONLY_SCOPES = [
  'im:chat:read',
  'im:message:readonly',
  'im:message.group_msg:get_as_user'
] as const;

export const FEISHU_GROUP_MEDIA_DOWNLOAD_SCOPES = ['im:resource'] as const;

export function resolveFeishuPresetScopes(
  preset: FeishuQrScopePreset,
  enabledAppScopes?: ReadonlySet<string> | null
): string[] {
  const includeDocs = preset === 'docs_only' || preset === 'docs_and_groups';
  const includeGroups = preset === 'groups_only' || preset === 'docs_and_groups';

  const core: string[] = ['offline_access'];
  if (includeDocs) {
    core.push(...FEISHU_CORE_DOCS_READONLY_SCOPES, ...FEISHU_DOCS_MEDIA_DOWNLOAD_SCOPES);
  }
  if (includeGroups) {
    core.push(...FEISHU_GROUP_CHAT_READONLY_SCOPES, ...FEISHU_GROUP_MEDIA_DOWNLOAD_SCOPES);
  }

  if (!enabledAppScopes || enabledAppScopes.size === 0) {
    return [...new Set(core)];
  }

  const candidates = [...core];
  if (includeDocs) {
    candidates.push(...FEISHU_OPTIONAL_DOCS_READONLY_SCOPES);
  }
  if (includeGroups && !enabledAppScopes.has('im:chat:read') && enabledAppScopes.has('im:chat:readonly')) {
    candidates.push('im:chat:readonly');
  }

  const filtered = [...new Set(candidates.filter(scope => enabledAppScopes.has(scope)))];
  const hasFunctionalScope = filtered.some(scope => scope !== 'offline_access');
  return hasFunctionalScope ? filtered : [...new Set(core)];
}

export const OPENAPI_SCOPES_BY_PRESET: Record<FeishuQrScopePreset, string> = {
  docs_and_groups: resolveFeishuPresetScopes('docs_and_groups').join(' '),
  docs_only: resolveFeishuPresetScopes('docs_only').join(' '),
  groups_only: resolveFeishuPresetScopes('groups_only').join(' ')
};

export function buildLarkCliLoginArgs(
  preset: FeishuQrScopePreset,
  enabledAppScopes?: ReadonlySet<string> | null
): string[] {
  const scopes = resolveFeishuPresetScopes(preset, enabledAppScopes);
  return ['auth', 'login', '--scope', scopes.join(' '), '--no-wait', '--json'];
}

function hasDocsScopes(scopes: string[]): boolean {
  return scopes.some(
    s =>
      s.startsWith('docx:') ||
      s.startsWith('drive:') ||
      s.startsWith('wiki:') ||
      s.startsWith('space:document:') ||
      s.startsWith('sheets:') ||
      s.startsWith('bitable:') ||
      s.startsWith('base:') ||
      s.includes('docs:')
  );
}

function hasImScopes(scopes: string[]): boolean {
  return scopes.some(s => s.startsWith('im:'));
}

function hasGroupMsgScope(scopes: string[]): boolean {
  return scopes.includes('im:message.group_msg:get_as_user');
}

export class FeishuAuthManager {
  private readonly sessions = new Map<string, ActiveQrSession>();
  private enabledAppScopesCache: {
    profile: string;
    scopes: ReadonlySet<string>;
    expiresAtMs: number;
  } | null = null;

  constructor(
    private readonly config: FeishuSyncConfig,
    private readonly resolveDriver: () => 'openapi' | 'lark-cli' | 'disabled',
    private readonly kvStore: FollowupRepository
  ) {}

  async getAuthStatus(): Promise<FeishuAuthStatus> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      return {
        driver: 'disabled',
        connected: false,
        userAuthorized: false,
        userName: '',
        openId: '',
        grantedScopes: [],
        hasDocsScopes: false,
        hasImScopes: false,
        hasGroupMsgScope: false,
        activeAccountId: null,
        supportsMultiAccount: false,
        accounts: [],
        error: '未配置 FEISHU_APP_ID/SECRET，也未检测到本机 lark-cli'
      };
    }

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary();
      if (!bin) {
        return {
          driver: 'lark-cli',
          connected: false,
          userAuthorized: false,
          userName: '',
          openId: '',
          grantedScopes: [],
          hasDocsScopes: false,
          hasImScopes: false,
          hasGroupMsgScope: false,
          activeAccountId: null,
          supportsMultiAccount: false,
          accounts: [],
          error: '未找到 lark-cli'
        };
      }
      const profileName = this.config.larkCliProfile || 'default';
      const res = await runLarkCli(bin, this.config.larkCliProfile, ['auth', 'status', '--json']);
      const data = res.json ?? {};
      const identities = (data.identities as Record<string, Record<string, unknown>> | undefined) ?? {};
      const user = identities.user ?? {};
      const userAvailable = Boolean(user.available);
      const scopeStr = String(user.scope ?? '');
      const scopes = scopeStr.split(/\s+/).filter(Boolean);
      const userName = String(user.userName ?? '');
      const openId = String(user.openId ?? '');
      const accounts: FeishuAccountSummary[] = userAvailable
        ? [
            {
              id: profileName,
              driver: 'lark-cli',
              openId,
              userName: userName || `CLI (${profileName})`,
              avatarUrl: '',
              profile: profileName,
              active: true,
              valid: String(user.tokenStatus ?? 'valid') !== 'expired',
              hasDocsScopes: hasDocsScopes(scopes),
              hasGroupMsgScope: hasGroupMsgScope(scopes),
              scopesCount: scopes.length,
              expiresAt: typeof user.refreshExpiresAt === 'string' ? user.refreshExpiresAt : null,
              authorizedAt: typeof user.grantedAt === 'string' ? user.grantedAt : null
            }
          ]
        : [];

      return {
        driver: 'lark-cli',
        connected: res.ok && (userAvailable || Boolean(identities.bot?.available)),
        userAuthorized: userAvailable,
        userName,
        openId,
        grantedScopes: scopes,
        hasDocsScopes: hasDocsScopes(scopes),
        hasImScopes: hasImScopes(scopes),
        hasGroupMsgScope: hasGroupMsgScope(scopes),
        activeAccountId: userAvailable ? profileName : null,
        supportsMultiAccount: false,
        accounts,
        error: res.ok ? '' : res.stderr || res.stdout || '检查 lark-cli 状态失败'
      };
    }

    // OpenAPI Multi-Account Vault mode
    const vault = await this.readVault();
    const now = Date.now();
    const active =
      vault.accounts.find(a => a.id === vault.activeAccountId) ??
      vault.accounts.find(a => a.refreshExpiresAtMs > now) ??
      vault.accounts[0] ??
      null;

    const validActive = Boolean(active && active.refreshExpiresAtMs > now);
    const scopes = active?.scopes ?? [];

    const accounts: FeishuAccountSummary[] = vault.accounts.map(a => ({
      id: a.id,
      driver: 'openapi',
      openId: a.openId,
      userName: a.userName || a.openId || '飞书用户',
      avatarUrl: a.avatarUrl || '',
      profile: '',
      active: Boolean(active && a.id === active.id),
      valid: a.refreshExpiresAtMs > now,
      hasDocsScopes: hasDocsScopes(a.scopes),
      hasGroupMsgScope: hasGroupMsgScope(a.scopes),
      scopesCount: a.scopes.length,
      expiresAt: new Date(a.refreshExpiresAtMs).toISOString(),
      authorizedAt: a.authorizedAt
    }));

    return {
      driver: 'openapi',
      connected: Boolean(this.config.appId && this.config.appSecret),
      userAuthorized: validActive,
      userName: active?.userName ?? '',
      openId: active?.openId ?? '',
      grantedScopes: scopes,
      hasDocsScopes: hasDocsScopes(scopes),
      hasImScopes: hasImScopes(scopes),
      hasGroupMsgScope: hasGroupMsgScope(scopes),
      activeAccountId: active?.id ?? null,
      supportsMultiAccount: true,
      accounts,
      error: ''
    };
  }

  /**
   * Switches the active authorized Feishu account immediately.
   * Subsequent doc syncs, group discovery, and chat backfills run under the selected person's identity.
   */
  async switchAccount(accountId: string): Promise<FeishuAuthStatus> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      throw new Error('飞书通道未启用');
    }

    if (driver === 'lark-cli') {
      const targetProfile = accountId.trim();
      const bin = resolveLarkCliBinary();
      if (!bin) throw new Error('未找到 lark-cli');
      const check = await runLarkCli(bin, targetProfile, ['auth', 'status', '--json']);
      if (!check.ok) {
        throw new Error(`未找到可用的 lark-cli 配置「${targetProfile}」`);
      }
      this.config.larkCliProfile = targetProfile;
      return this.getAuthStatus();
    }

    const vault = await this.readVault();
    const target = vault.accounts.find(a => a.id === accountId);
    if (!target) {
      throw new Error('该飞书账号不存在或已移除');
    }
    vault.activeAccountId = target.id;
    await this.saveVault(vault);
    return this.getAuthStatus();
  }

  /**
   * Removes a saved Feishu account authorization without affecting other colleagues in the vault.
   */
  async removeAccount(accountId: string): Promise<FeishuAuthStatus> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      throw new Error('飞书通道未启用');
    }

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary();
      if (!bin) throw new Error('未找到 lark-cli');
      await runLarkCli(bin, this.config.larkCliProfile, ['auth', 'logout', '--json']);
      return this.getAuthStatus();
    }

    const vault = await this.readVault();
    const remaining = vault.accounts.filter(a => a.id !== accountId);
    if (remaining.length === vault.accounts.length) {
      throw new Error('该飞书账号不存在');
    }
    const now = Date.now();
    const nextActive =
      vault.activeAccountId === accountId
        ? (remaining.find(a => a.refreshExpiresAtMs > now)?.id ?? remaining[0]?.id ?? null)
        : vault.activeAccountId;
    await this.saveVault({ activeAccountId: nextActive, accounts: remaining });
    return this.getAuthStatus();
  }

  /**
   * Upserts an OpenAPI account into the persistent multi-account vault and selects it as active.
   */
  async saveOpenApiAccount(account: StoredOpenApiAccount, setActive = true): Promise<void> {
    const vault = await this.readVault();
    const matchKey = account.openId || account.id;
    const idx = vault.accounts.findIndex(
      a => (matchKey && (a.openId === matchKey || a.id === matchKey)) || a.id === account.id
    );
    const nextAccount: StoredOpenApiAccount = {
      ...account,
      id: account.openId || account.id,
      scopes: [...new Set(account.scopes)]
    };

    if (idx >= 0) {
      vault.accounts[idx] = nextAccount;
    } else {
      vault.accounts.unshift(nextAccount);
    }
    if (setActive || !vault.activeAccountId) {
      vault.activeAccountId = nextAccount.id;
    }
    await this.saveVault(vault);
  }

  /**
   * Returns a fresh OpenAPI user_access_token for the currently active account
   * (auto-refreshing via refresh_token when near expiry).
   */
  async getValidOpenApiUserToken(): Promise<string | null> {
    if (this.resolveDriver() !== 'openapi') return null;
    const vault = await this.readVault();
    const now = Date.now();
    const active =
      vault.accounts.find(a => a.id === vault.activeAccountId) ??
      vault.accounts.find(a => a.refreshExpiresAtMs > now) ??
      null;
    if (!active) return null;

    if (active.expiresAtMs > now) return active.accessToken;
    if (!active.refreshToken || active.refreshExpiresAtMs <= now) return null;

    try {
      const res = await fetch(FEISHU_OAUTH_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'refresh_token',
          client_id: this.config.appId,
          client_secret: this.config.appSecret,
          refresh_token: active.refreshToken
        })
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok || !json.access_token) return null;

      const updated: StoredOpenApiAccount = {
        ...active,
        accessToken: String(json.access_token),
        refreshToken: String(json.refresh_token || active.refreshToken),
        expiresAtMs: now + Number(json.expires_in || 7200) * 1000 - 120_000,
        refreshExpiresAtMs:
          now +
          Number(json.refresh_token_expires_in || json.refresh_expires_in || 604800) * 1000 -
          120_000
      };
      await this.saveOpenApiAccount(updated, false);
      return updated.accessToken;
    } catch {
      return null;
    }
  }

  async startQrAuthSession(
    scopePreset: FeishuQrScopePreset = 'docs_and_groups'
  ): Promise<FeishuQrAuthSession> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      throw new Error(
        '飞书通道未启用：请先在「系统设置」配置飞书 App ID / App Secret，或在本机登录 lark-cli'
      );
    }

    this.cleanupExpiredSessions();

    if (driver === 'lark-cli') {
      return this.startLarkCliQrSession(scopePreset);
    }
    return this.startOpenApiDeviceQrSession(scopePreset);
  }

  getQrAuthSession(sessionId: string): FeishuQrAuthSession | null {
    const entry = this.sessions.get(sessionId);
    if (!entry) return null;
    if (entry.session.status === 'pending' && Date.now() > entry.expiresAtMs) {
      entry.session.status = 'expired';
      entry.session.message = '二维码已过期，请重新点击生成';
      this.terminateSessionResources(entry);
    }
    return entry.session;
  }

  cancelQrAuthSession(sessionId: string): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    entry.cancelled = true;
    if (entry.session.status === 'pending') {
      entry.session.status = 'expired';
      entry.session.message = '已取消本次扫码授权';
    }
    this.terminateSessionResources(entry);
    return true;
  }

  stopAll(): void {
    for (const entry of this.sessions.values()) {
      entry.cancelled = true;
      this.terminateSessionResources(entry);
    }
    this.sessions.clear();
  }

  private async queryLarkCliEnabledScopes(bin: string): Promise<ReadonlySet<string> | null> {
    const profile = this.config.larkCliProfile || '';
    const now = Date.now();
    if (
      this.enabledAppScopesCache &&
      this.enabledAppScopesCache.profile === profile &&
      this.enabledAppScopesCache.expiresAtMs > now
    ) {
      return this.enabledAppScopesCache.scopes;
    }

    const res = await runLarkCli(bin, profile, ['auth', 'scopes', '--json'], 8_000).catch(
      () => null
    );
    const rawScopes = res?.ok && Array.isArray(res.json?.userScopes) ? res.json.userScopes : null;
    if (!rawScopes || rawScopes.length === 0) return null;

    const scopes = new Set(
      rawScopes.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    );
    if (scopes.size === 0) return null;

    this.enabledAppScopesCache = {
      profile,
      scopes,
      expiresAtMs: now + 5 * 60_000
    };
    return scopes;
  }

  private async startLarkCliQrSession(
    scopePreset: FeishuQrScopePreset
  ): Promise<FeishuQrAuthSession> {
    const bin = resolveLarkCliBinary();
    if (!bin) throw new Error('本机未找到 lark-cli');

    const enabledAppScopes = await this.queryLarkCliEnabledScopes(bin);
    const initRes = await runLarkCli(
      bin,
      this.config.larkCliProfile,
      buildLarkCliLoginArgs(scopePreset, enabledAppScopes),
      15_000
    );

    const verificationUrl = String(
      initRes.json?.verification_url ?? initRes.json?.verification_uri_complete ?? ''
    );
    const deviceCode = String(initRes.json?.device_code ?? '');
    const expiresInSec = Number(initRes.json?.expires_in ?? 600);

    if (!initRes.ok || !verificationUrl || !deviceCode) {
      const errObj = initRes.json?.error as { message?: string } | undefined;
      throw new Error(
        errObj?.message || initRes.stderr || initRes.stdout || '发起飞书扫码授权失败'
      );
    }

    const userCodeMatch = verificationUrl.match(/user_code=([A-Za-z0-9-]+)/);
    const qrCodeDataUrl = await QRCode.toDataURL(verificationUrl, {
      width: 260,
      margin: 2
    });

    const sessionId = `fsqr_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const expiresAtMs = Date.now() + expiresInSec * 1000;
    const session: FeishuQrAuthSession = {
      sessionId,
      driver: 'lark-cli',
      status: 'pending',
      verificationUrl,
      userCode: userCodeMatch?.[1] ?? '',
      qrCodeDataUrl,
      expiresAt: new Date(expiresAtMs).toISOString(),
      message: '请使用手机飞书扫码，或在浏览器打开链接确认授权',
      userName: ''
    };

    const pollArgs: string[] = [];
    if (this.config.larkCliProfile) {
      pollArgs.push('--profile', this.config.larkCliProfile);
    }
    pollArgs.push('auth', 'login', '--device-code', deviceCode, '--json');

    const child = spawn(bin, pollArgs, {
      env: {
        ...buildEnhancedPath(process.env),
        LARK_CLI_NO_PROXY_WARN: '1',
        LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
        LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const entry: ActiveQrSession = {
      session,
      expiresAtMs,
      child,
      cancelled: false
    };
    this.sessions.set(sessionId, entry);

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout?.on('data', c => stdoutChunks.push(c));
    child.stderr?.on('data', c => stderrChunks.push(c));

    child.on('close', async code => {
      entry.child = undefined;
      if (entry.cancelled || entry.session.status !== 'pending') return;

      if (code === 0) {
        const status = await this.getAuthStatus().catch(() => null);
        entry.session.status = 'authorized';
        entry.session.userName = status?.userName ?? '';
        entry.session.message = status?.userName
          ? `授权成功！已连接飞书账号「${status.userName}」`
          : '飞书授权成功！';
      } else {
        const errText =
          Buffer.concat(stderrChunks).toString('utf8').trim() ||
          Buffer.concat(stdoutChunks).toString('utf8').trim();
        entry.session.status = Date.now() > entry.expiresAtMs ? 'expired' : 'failed';
        entry.session.message = errText.slice(0, 240) || '飞书授权未完成或已过期';
      }
    });

    child.on('error', err => {
      entry.child = undefined;
      if (!entry.cancelled && entry.session.status === 'pending') {
        entry.session.status = 'failed';
        entry.session.message = err.message;
      }
    });

    return session;
  }

  private async startOpenApiDeviceQrSession(
    scopePreset: FeishuQrScopePreset
  ): Promise<FeishuQrAuthSession> {
    if (!this.config.appId || !this.config.appSecret) {
      throw new Error('请先配置 FEISHU_APP_ID 和 FEISHU_APP_SECRET');
    }

    const requestedScopes = OPENAPI_SCOPES_BY_PRESET[scopePreset];
    const res = await fetch(FEISHU_DEVICE_AUTHORIZATION_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: this.config.appId,
        client_secret: this.config.appSecret,
        scope: requestedScopes
      })
    });
    const json = (await res.json()) as {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      verification_uri_complete?: string;
      expires_in?: number;
      interval?: number;
      error_description?: string;
      error?: string;
    };

    const verificationUrl = json.verification_uri_complete || json.verification_uri || '';
    if (!res.ok || !json.device_code || !verificationUrl) {
      throw new Error(
        json.error_description || json.error || `飞书设备授权发起失败 (${res.status})`
      );
    }

    const qrCodeDataUrl = await QRCode.toDataURL(verificationUrl, {
      width: 260,
      margin: 2
    });
    const sessionId = `fsqr_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const expiresAtMs = Date.now() + Number(json.expires_in ?? 600) * 1000;
    let currentIntervalMs = Math.max(Number(json.interval ?? 5), 3) * 1000;

    const session: FeishuQrAuthSession = {
      sessionId,
      driver: 'openapi',
      status: 'pending',
      verificationUrl,
      userCode: json.user_code ?? '',
      qrCodeDataUrl,
      expiresAt: new Date(expiresAtMs).toISOString(),
      message: '请使用手机飞书扫码确认授权（支持多人分别扫码保留）',
      userName: ''
    };

    const entry: ActiveQrSession = {
      session,
      expiresAtMs,
      cancelled: false
    };
    this.sessions.set(sessionId, entry);

    const deviceCode = json.device_code;
    let consecutiveErrors = 0;

    const pollOnce = async () => {
      if (entry.cancelled || entry.session.status !== 'pending') return;
      if (Date.now() > entry.expiresAtMs) {
        entry.session.status = 'expired';
        entry.session.message = '二维码已过期，请重新生成';
        return;
      }

      try {
        const tokenRes = await fetch(FEISHU_OAUTH_TOKEN_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            client_id: this.config.appId,
            client_secret: this.config.appSecret,
            device_code: deviceCode
          })
        });
        const rawBody = await tokenRes.text();
        let tokenJson: Record<string, unknown> = {};
        try {
          tokenJson = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          consecutiveErrors += 1;
          if (consecutiveErrors >= 5) {
            entry.session.status = 'failed';
            entry.session.message = `飞书授权轮询接口返回异常 (HTTP ${tokenRes.status})`;
            return;
          }
          entry.pollTimer = setTimeout(() => void pollOnce(), currentIntervalMs);
          return;
        }

        consecutiveErrors = 0;

        if (tokenRes.ok && tokenJson.access_token) {
          const accessToken = String(tokenJson.access_token);
          const refreshToken = String(tokenJson.refresh_token ?? '');
          const scopeList = String(tokenJson.scope ?? requestedScopes)
            .split(/\s+/)
            .filter(Boolean);
          let userName = '';
          let openId = '';
          let avatarUrl = '';
          try {
            const infoRes = await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info', {
              headers: { Authorization: `Bearer ${accessToken}` }
            });
            const infoJson = (await infoRes.json()) as {
              data?: { name?: string; open_id?: string; avatar_url?: string };
            };
            userName = infoJson.data?.name ?? '';
            openId = infoJson.data?.open_id ?? '';
            avatarUrl = infoJson.data?.avatar_url ?? '';
          } catch {
            // Optional profile fetch
          }

          const now = Date.now();
          await this.saveOpenApiAccount(
            {
              id: openId || `acct_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
              accessToken,
              refreshToken,
              expiresAtMs: now + Number(tokenJson.expires_in ?? 7200) * 1000 - 120_000,
              refreshExpiresAtMs:
                now +
                Number(tokenJson.refresh_token_expires_in ?? tokenJson.refresh_expires_in ?? 604800) *
                  1000 -
                120_000,
              scopes: scopeList,
              userName: userName || '飞书用户',
              openId,
              avatarUrl,
              authorizedAt: new Date(now).toISOString()
            },
            true
          );

          entry.session.status = 'authorized';
          entry.session.userName = userName;
          entry.session.message = userName
            ? `授权成功！已切换为飞书账号「${userName}」`
            : '飞书授权成功！';
          return;
        }

        const errCode = String(tokenJson.error ?? '');
        if (errCode === 'authorization_pending') {
          entry.pollTimer = setTimeout(() => void pollOnce(), currentIntervalMs);
          return;
        }
        if (errCode === 'slow_down' || tokenJson.code === 20095) {
          currentIntervalMs = Math.min(currentIntervalMs + 5000, 15_000);
          entry.pollTimer = setTimeout(() => void pollOnce(), currentIntervalMs);
          return;
        }
        entry.session.status = errCode === 'expired_token' ? 'expired' : 'failed';
        entry.session.message = String(
          tokenJson.error_description || tokenJson.msg || errCode || '授权被拒绝或失败'
        );
      } catch (err) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= 5) {
          entry.session.status = 'failed';
          entry.session.message =
            err instanceof Error ? `轮询飞书授权失败：${err.message}` : '轮询飞书授权网络异常';
          return;
        }
        entry.pollTimer = setTimeout(() => void pollOnce(), currentIntervalMs);
      }
    };

    entry.pollTimer = setTimeout(() => void pollOnce(), currentIntervalMs);
    return session;
  }

  private terminateSessionResources(entry: ActiveQrSession): void {
    if (entry.pollTimer) {
      clearTimeout(entry.pollTimer);
      entry.pollTimer = undefined;
    }
    if (entry.child) {
      try {
        entry.child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      entry.child = undefined;
    }
  }

  private cleanupExpiredSessions(): void {
    const now = Date.now();
    for (const [id, entry] of this.sessions.entries()) {
      if (now > entry.expiresAtMs + 300_000) {
        this.terminateSessionResources(entry);
        this.sessions.delete(id);
      }
    }
  }

  private async readVault(): Promise<StoredOpenApiVault> {
    const rawVault = await this.kvStore.getCursor(FEISHU_ACCOUNTS_VAULT_KEY);
    if (rawVault) {
      try {
        const parsed = JSON.parse(rawVault) as StoredOpenApiVault;
        if (parsed && Array.isArray(parsed.accounts)) {
          return {
            activeAccountId: parsed.activeAccountId ?? null,
            accounts: parsed.accounts
          };
        }
      } catch {
        // Fall through to legacy migration
      }
    }

    // Seamlessly migrate legacy single-user token if present
    const legacyRaw = await this.kvStore.getCursor(LEGACY_FEISHU_USER_TOKEN_KEY);
    if (legacyRaw) {
      try {
        const old = JSON.parse(legacyRaw) as {
          accessToken: string;
          refreshToken: string;
          expiresAtMs: number;
          refreshExpiresAtMs: number;
          scopes: string[];
          userName: string;
          openId: string;
        };
        if (old?.accessToken) {
          const migrated: StoredOpenApiAccount = {
            id: old.openId || 'acct_legacy',
            accessToken: old.accessToken,
            refreshToken: old.refreshToken ?? '',
            expiresAtMs: Number(old.expiresAtMs ?? 0),
            refreshExpiresAtMs: Number(old.refreshExpiresAtMs ?? 0),
            scopes: Array.isArray(old.scopes) ? old.scopes : [],
            userName: old.userName ?? '飞书用户',
            openId: old.openId ?? '',
            avatarUrl: '',
            authorizedAt: new Date().toISOString()
          };
          const vault: StoredOpenApiVault = {
            activeAccountId: migrated.id,
            accounts: [migrated]
          };
          await this.saveVault(vault);
          return vault;
        }
      } catch {
        // Ignore invalid legacy value
      }
    }

    return { activeAccountId: null, accounts: [] };
  }

  private async saveVault(vault: StoredOpenApiVault): Promise<void> {
    await this.kvStore.setCursor(FEISHU_ACCOUNTS_VAULT_KEY, JSON.stringify(vault));
  }
}
