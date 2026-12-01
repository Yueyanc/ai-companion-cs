import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { FollowupRepository } from '@companion/db';
import type { FeishuAuthStatus, FeishuQrAuthSession } from '@companion/protocol';
import QRCode from 'qrcode';
import {
  buildEnhancedPath,
  resolveLarkCliBinary,
  runLarkCli,
  type FeishuSyncConfig
} from './feishu-sync-client.js';

interface StoredOpenApiUserToken {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  refreshExpiresAtMs: number;
  scopes: string[];
  userName: string;
  openId: string;
}

interface ActiveQrSession {
  session: FeishuQrAuthSession;
  expiresAtMs: number;
  child?: ChildProcess;
  pollTimer?: NodeJS.Timeout;
  cancelled: boolean;
}

const FEISHU_USER_TOKEN_KEY = 'feishu:oauth:user_token';
const DEFAULT_OPENAPI_DEVICE_SCOPES =
  'offline_access docx:document:readonly drive:drive:readonly wiki:wiki:readonly wiki:space:retrieve im:chat:readonly im:message:readonly im:message.group_msg:get_as_user';

function hasDocsScopes(scopes: string[]): boolean {
  return scopes.some(
    s =>
      s.startsWith('docx:') ||
      s.startsWith('drive:') ||
      s.startsWith('wiki:') ||
      s.includes('docs:')
  );
}

function hasImScopes(scopes: string[]): boolean {
  return scopes.some(s => s.startsWith('im:'));
}

export class FeishuAuthManager {
  private readonly sessions = new Map<string, ActiveQrSession>();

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
          error: '未找到 lark-cli'
        };
      }
      const res = await runLarkCli(bin, this.config.larkCliProfile, ['auth', 'status', '--json']);
      const data = res.json ?? {};
      const identities = (data.identities as Record<string, Record<string, unknown>> | undefined) ?? {};
      const user = identities.user ?? {};
      const userAvailable = Boolean(user.available);
      const scopeStr = String(user.scope ?? '');
      const scopes = scopeStr.split(/\s+/).filter(Boolean);
      return {
        driver: 'lark-cli',
        connected: res.ok && (userAvailable || Boolean(identities.bot?.available)),
        userAuthorized: userAvailable,
        userName: String(user.userName ?? ''),
        openId: String(user.openId ?? ''),
        grantedScopes: scopes,
        hasDocsScopes: hasDocsScopes(scopes),
        hasImScopes: hasImScopes(scopes),
        error: res.ok ? '' : res.stderr || res.stdout || '检查 lark-cli 状态失败'
      };
    }

    // OpenAPI mode
    const stored = await this.readStoredOpenApiToken();
    const valid = Boolean(stored && stored.refreshExpiresAtMs > Date.now());
    const scopes = stored?.scopes ?? [];
    return {
      driver: 'openapi',
      connected: Boolean(this.config.appId && this.config.appSecret),
      userAuthorized: valid,
      userName: stored?.userName ?? '',
      openId: stored?.openId ?? '',
      grantedScopes: scopes,
      hasDocsScopes: hasDocsScopes(scopes),
      hasImScopes: hasImScopes(scopes),
      error: ''
    };
  }

  /**
   * Returns a fresh OpenAPI user_access_token (auto-refreshing via refresh_token when near expiry).
   * Returns null if not authorized yet or in non-OpenAPI mode.
   */
  async getValidOpenApiUserToken(): Promise<string | null> {
    if (this.resolveDriver() !== 'openapi') return null;
    const stored = await this.readStoredOpenApiToken();
    if (!stored) return null;

    const now = Date.now();
    if (stored.expiresAtMs > now) return stored.accessToken;
    if (!stored.refreshToken || stored.refreshExpiresAtMs <= now) return null;

    try {
      const res = await fetch('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'refresh_token',
          client_id: this.config.appId,
          client_secret: this.config.appSecret,
          refresh_token: stored.refreshToken
        })
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok || !json.access_token) return null;

      const updated: StoredOpenApiUserToken = {
        ...stored,
        accessToken: String(json.access_token),
        refreshToken: String(json.refresh_token || stored.refreshToken),
        expiresAtMs: now + Number(json.expires_in || 7200) * 1000 - 120_000,
        refreshExpiresAtMs:
          now +
          Number(json.refresh_token_expires_in || json.refresh_expires_in || 604800) * 1000 -
          120_000
      };
      await this.saveStoredOpenApiToken(updated);
      return updated.accessToken;
    } catch {
      return null;
    }
  }

  async startQrAuthSession(): Promise<FeishuQrAuthSession> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      throw new Error('飞书通道未启用：请先在 .env 中配置 FEISHU_APP_ID / FEISHU_APP_SECRET 或本机安装 lark-cli');
    }

    // Cancel any stale pending sessions so only the latest QR flow polls
    this.cleanupExpiredSessions();

    if (driver === 'lark-cli') {
      return this.startLarkCliQrSession();
    }
    return this.startOpenApiDeviceQrSession();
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

  private async startLarkCliQrSession(): Promise<FeishuQrAuthSession> {
    const bin = resolveLarkCliBinary();
    if (!bin) throw new Error('本机未找到 lark-cli');

    const initRes = await runLarkCli(
      bin,
      this.config.larkCliProfile,
      ['auth', 'login', '--domain', 'docs,drive,wiki,im', '--no-wait', '--json'],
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
      message: '请使用手机飞书扫描二维码，或在浏览器打开链接点击「确认授权」',
      userName: ''
    };

    // Spawn background `lark-cli auth login --device-code` so the browser sees instant completion once user scans!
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
          : '飞书授权成功！现在可以一键拉取全部云文档与 Wiki 知识库';
      } else {
        const errText = Buffer.concat(stderrChunks).toString('utf8').trim() ||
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

  private async startOpenApiDeviceQrSession(): Promise<FeishuQrAuthSession> {
    if (!this.config.appId || !this.config.appSecret) {
      throw new Error('请先配置 FEISHU_APP_ID 和 FEISHU_APP_SECRET');
    }

    const res = await fetch('https://accounts.feishu.cn/oauth/v1/device_authorization', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: this.config.appId,
        client_secret: this.config.appSecret,
        scope: DEFAULT_OPENAPI_DEVICE_SCOPES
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
    const intervalMs = Math.max(Number(json.interval ?? 5), 3) * 1000;

    const session: FeishuQrAuthSession = {
      sessionId,
      driver: 'openapi',
      status: 'pending',
      verificationUrl,
      userCode: json.user_code ?? '',
      qrCodeDataUrl,
      expiresAt: new Date(expiresAtMs).toISOString(),
      message: '请使用手机飞书扫描二维码，确认授予文档与知识库读取权限',
      userName: ''
    };

    const entry: ActiveQrSession = {
      session,
      expiresAtMs,
      cancelled: false
    };
    this.sessions.set(sessionId, entry);

    const deviceCode = json.device_code;
    const pollOnce = async () => {
      if (entry.cancelled || entry.session.status !== 'pending') return;
      if (Date.now() > entry.expiresAtMs) {
        entry.session.status = 'expired';
        entry.session.message = '二维码已过期，请重新生成';
        return;
      }

      try {
        const tokenRes = await fetch('https://accounts.feishu.cn/oauth/v1/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            client_id: this.config.appId,
            client_secret: this.config.appSecret,
            device_code: deviceCode
          })
        });
        const tokenJson = (await tokenRes.json()) as Record<string, unknown>;

        if (tokenRes.ok && tokenJson.access_token) {
          const accessToken = String(tokenJson.access_token);
          const refreshToken = String(tokenJson.refresh_token ?? '');
          const scopeList = String(tokenJson.scope ?? DEFAULT_OPENAPI_DEVICE_SCOPES)
            .split(/\s+/)
            .filter(Boolean);
          let userName = '';
          let openId = '';
          try {
            const infoRes = await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info', {
              headers: { Authorization: `Bearer ${accessToken}` }
            });
            const infoJson = (await infoRes.json()) as { data?: { name?: string; open_id?: string } };
            userName = infoJson.data?.name ?? '';
            openId = infoJson.data?.open_id ?? '';
          } catch {
            // Optional profile fetch
          }

          const now = Date.now();
          await this.saveStoredOpenApiToken({
            accessToken,
            refreshToken,
            expiresAtMs: now + Number(tokenJson.expires_in ?? 7200) * 1000 - 120_000,
            refreshExpiresAtMs:
              now +
              Number(tokenJson.refresh_token_expires_in ?? tokenJson.refresh_expires_in ?? 604800) *
                1000 -
              120_000,
            scopes: scopeList,
            userName,
            openId
          });

          entry.session.status = 'authorized';
          entry.session.userName = userName;
          entry.session.message = userName
            ? `授权成功！已连接飞书账号「${userName}」`
            : '飞书授权成功！';
          return;
        }

        const errCode = String(tokenJson.error ?? '');
        if (errCode === 'authorization_pending' || errCode === 'slow_down') {
          entry.pollTimer = setTimeout(() => void pollOnce(), intervalMs);
          return;
        }
        entry.session.status = errCode === 'expired_token' ? 'expired' : 'failed';
        entry.session.message = String(
          tokenJson.error_description || errCode || '授权被拒绝或失败'
        );
      } catch {
        entry.pollTimer = setTimeout(() => void pollOnce(), intervalMs);
      }
    };

    entry.pollTimer = setTimeout(() => void pollOnce(), intervalMs);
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

  private async readStoredOpenApiToken(): Promise<StoredOpenApiUserToken | null> {
    const raw = await this.kvStore.getCursor(FEISHU_USER_TOKEN_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredOpenApiUserToken;
    } catch {
      return null;
    }
  }

  private async saveStoredOpenApiToken(token: StoredOpenApiUserToken): Promise<void> {
    await this.kvStore.setCursor(FEISHU_USER_TOKEN_KEY, JSON.stringify(token));
  }
}
