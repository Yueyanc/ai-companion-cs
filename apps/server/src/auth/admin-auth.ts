import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AdminUserRepository, FollowupRepository } from '@companion/db';
import type { FastifyReply, FastifyRequest } from 'fastify';

export const ADMIN_COOKIE_NAME = 'companion_admin_session';
const SESSION_SECRET_KV_KEY = 'system:session_secret';
const SESSION_TTL_SECONDS = 7 * 86400;
const LOGIN_WINDOW_MS = 15 * 60_000;
const MAX_LOGIN_FAILURES = 8;

const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/logout'
]);

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(hexHash, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

interface SessionPayload {
  u: string;
  v: number;
  exp: number;
}

export function issueSessionToken(
  username: string,
  tokenVersion: number,
  secret: string,
  ttlSeconds = SESSION_TTL_SECONDS
): string {
  const payload: SessionPayload = {
    u: username,
    v: tokenVersion,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('hex');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(
  token: string | undefined,
  secret: string
): { username: string; tokenVersion: number } | null {
  if (!token || !secret) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(encoded).digest('hex');
  if (!safeEqual(sig, expected)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SessionPayload>;
    if (
      typeof parsed.u !== 'string' ||
      !parsed.u ||
      typeof parsed.v !== 'number' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (!Number.isFinite(parsed.exp) || parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return { username: parsed.u, tokenVersion: parsed.v };
  } catch {
    return null;
  }
}

export interface AdminAuthManagerOptions {
  authRequired: boolean;
  initialUsername: string;
  initialPassword: string;
  envSessionSecret: string;
  adminUserRepo: AdminUserRepository;
  followupRepo: FollowupRepository;
}

export class AdminAuthManager {
  readonly authRequired: boolean;
  private sessionSecret: string;
  private readonly tokenVersionCache = new Map<string, number>();
  private readonly failedAttempts = new Map<string, { count: number; windowStartMs: number }>();

  constructor(private readonly opts: AdminAuthManagerOptions) {
    this.authRequired = opts.authRequired;
    this.sessionSecret = opts.envSessionSecret.trim();
  }

  async initialize(): Promise<void> {
    if (!this.authRequired) return;

    if (!this.sessionSecret) {
      const stored = await this.opts.followupRepo.getCursor(SESSION_SECRET_KV_KEY);
      if (stored && stored.trim().length >= 32) {
        this.sessionSecret = stored.trim();
      } else {
        this.sessionSecret = randomBytes(32).toString('hex');
        await this.opts.followupRepo.setCursor(SESSION_SECRET_KV_KEY, this.sessionSecret);
      }
    }

    const seeded = await this.opts.adminUserRepo.ensureInitialAdmin(
      this.opts.initialUsername || 'admin',
      hashPassword(this.opts.initialPassword)
    );
    this.tokenVersionCache.set(seeded.username, seeded.tokenVersion);
  }

  async verifyCookie(
    cookie: string | undefined
  ): Promise<{ authenticated: boolean; username: string | null }> {
    if (!this.authRequired) {
      return { authenticated: true, username: null };
    }
    const parsed = verifySessionToken(cookie, this.sessionSecret);
    if (!parsed) {
      return { authenticated: false, username: null };
    }

    let currentVersion = this.tokenVersionCache.get(parsed.username);
    if (currentVersion === undefined) {
      const user = await this.opts.adminUserRepo.getByUsername(parsed.username);
      if (!user) return { authenticated: false, username: null };
      currentVersion = user.tokenVersion;
      this.tokenVersionCache.set(user.username, currentVersion);
    }

    if (parsed.tokenVersion !== currentVersion) {
      return { authenticated: false, username: null };
    }
    return { authenticated: true, username: parsed.username };
  }

  private checkRateLimit(rateKey: string): boolean {
    const now = Date.now();
    const rec = this.failedAttempts.get(rateKey);
    if (!rec) return true;
    if (now - rec.windowStartMs > LOGIN_WINDOW_MS) {
      this.failedAttempts.delete(rateKey);
      return true;
    }
    return rec.count < MAX_LOGIN_FAILURES;
  }

  private recordFailure(rateKey: string): void {
    const now = Date.now();
    const rec = this.failedAttempts.get(rateKey);
    if (!rec || now - rec.windowStartMs > LOGIN_WINDOW_MS) {
      this.failedAttempts.set(rateKey, { count: 1, windowStartMs: now });
      return;
    }
    rec.count += 1;
  }

  async authenticate(params: {
    username: string;
    password: string;
    clientIp: string;
  }): Promise<
    | { ok: true; token: string; username: string }
    | { ok: false; statusCode: 401 | 429; error: string; message: string }
  > {
    const cleanUsername = params.username.trim();
    const rateKey = `${params.clientIp}:${cleanUsername.toLowerCase()}`;

    if (!this.checkRateLimit(rateKey)) {
      return {
        ok: false,
        statusCode: 429,
        error: 'TOO_MANY_ATTEMPTS',
        message: '登录失败次数过多，请 15 分钟后再试'
      };
    }

    const user = await this.opts.adminUserRepo.getByUsername(cleanUsername);
    if (!user || !verifyPassword(params.password, user.passwordHash)) {
      this.recordFailure(rateKey);
      return {
        ok: false,
        statusCode: 401,
        error: 'INVALID_CREDENTIALS',
        message: '账号或密码错误'
      };
    }

    this.failedAttempts.delete(rateKey);
    this.tokenVersionCache.set(user.username, user.tokenVersion);
    const token = issueSessionToken(user.username, user.tokenVersion, this.sessionSecret);
    return { ok: true, token, username: user.username };
  }

  async changePassword(params: {
    username: string;
    currentPassword: string;
    newPassword: string;
  }): Promise<
    | { ok: true; token: string }
    | { ok: false; statusCode: 400 | 401 | 404; error: string; message: string }
  > {
    const user = await this.opts.adminUserRepo.getByUsername(params.username);
    if (!user) {
      return { ok: false, statusCode: 404, error: 'NOT_FOUND', message: '账号不存在' };
    }
    if (!verifyPassword(params.currentPassword, user.passwordHash)) {
      return { ok: false, statusCode: 401, error: 'INVALID_CREDENTIALS', message: '当前密码不正确' };
    }
    if (params.currentPassword === params.newPassword) {
      return { ok: false, statusCode: 400, error: 'VALIDATION_ERROR', message: '新密码不能与当前密码相同' };
    }

    const updated = await this.opts.adminUserRepo.updatePassword(
      user.username,
      hashPassword(params.newPassword)
    );
    if (!updated) {
      return { ok: false, statusCode: 404, error: 'NOT_FOUND', message: '更新密码失败' };
    }

    this.tokenVersionCache.set(updated.username, updated.tokenVersion);
    const token = issueSessionToken(updated.username, updated.tokenVersion, this.sessionSecret);
    return { ok: true, token };
  }
}

export function createAdminAuthPreHandler(authManager: AdminAuthManager) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const path = request.url.split('?')[0] ?? request.url;
    if (!path.startsWith('/api/')) return;
    if (PUBLIC_API_PATHS.has(path)) return;
    if (!authManager.authRequired) return;

    const cookie = request.cookies?.[ADMIN_COOKIE_NAME];
    const verified = await authManager.verifyCookie(cookie);
    if (verified.authenticated) return;

    return reply.code(401).send({
      error: 'UNAUTHORIZED',
      message: '请先登录管理后台'
    });
  };
}
