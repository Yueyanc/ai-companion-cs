import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AdminUserRecord, AdminUserRepository, FollowupRepository } from '@companion/db';
import type { AdminUserSummary, UserRole } from '@companion/protocol';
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

const PUBLIC_API_PREFIXES = ['/api/public/chat'];

function normalizeApiPath(rawUrl: string): string {
  const pathOnly = (rawUrl.split('?')[0] ?? rawUrl).trim();
  const collapsed = pathOnly.replace(/\/+/g, '/');
  if (collapsed.length > 1 && collapsed.endsWith('/')) {
    return collapsed.slice(0, -1);
  }
  return collapsed || '/';
}

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Explicit allowlist for external customer-support (`support`) accounts.
 * Everything outside these 4 workspace modules (Simulator, Conversations & Human Handoff,
 * Clients & Followups, Activation Codes) plus required supporting endpoints is denied with HTTP 403.
 *
 * Explicitly blocked for `support`:
 * - `/api/system/*` (version check, upgrade, rollback, backup)
 * - `/api/settings/*` (LLM keys, WeCom/Feishu secrets, reembed)
 * - `/api/feishu/*` (Feishu QR OAuth & account switching)
 * - `/api/knowledge/*` except read-only `GET /api/knowledge/tags` (used by scope dropdowns)
 * - `/api/messages/:id/promote-qa` (Q&A promotion)
 * - `/api/admin/users*` (account & role management)
 */
export function isSupportAllowedApiRequest(method: string, rawUrl: string): boolean {
  const upperMethod = method.toUpperCase();
  const path = normalizeApiPath(rawUrl);

  // Guard against encoded or literal path traversal attempts
  if (path.includes('..') || /%2e/i.test(path)) {
    return false;
  }

  if (path === '/api/auth/change-password' && upperMethod === 'POST') return true;
  if (path === '/api/overview' && upperMethod === 'GET') return true;
  if (path === '/api/knowledge/tags' && upperMethod === 'GET') return true;

  if (matchesPrefix(path, '/api/simulator')) {
    return upperMethod === 'GET' || upperMethod === 'POST' || upperMethod === 'DELETE';
  }
  if (matchesPrefix(path, '/api/conversations')) {
    return upperMethod === 'GET' || upperMethod === 'POST';
  }
  if (matchesPrefix(path, '/api/clients')) {
    return upperMethod === 'GET' || upperMethod === 'PATCH' || upperMethod === 'DELETE';
  }
  if (matchesPrefix(path, '/api/followups')) {
    return upperMethod === 'GET' || upperMethod === 'POST';
  }
  if (matchesPrefix(path, '/api/activation-codes')) {
    return upperMethod === 'GET' || upperMethod === 'POST';
  }
  if (matchesPrefix(path, '/api/media')) {
    return upperMethod === 'GET' || upperMethod === 'POST';
  }

  return false;
}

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

function toUserSummary(rec: AdminUserRecord): AdminUserSummary {
  return {
    id: rec.id,
    username: rec.username,
    displayName: rec.displayName,
    role: rec.role,
    disabled: rec.disabled,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt
  };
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
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as Partial<SessionPayload>;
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

export function issueSignedPublicToken<T extends Record<string, unknown>>(
  payload: T,
  secret: string,
  ttlSeconds: number
): string {
  const wrapped = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds
  };
  const encoded = Buffer.from(JSON.stringify(wrapped), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(`pub:${encoded}`).digest('hex');
  return `${encoded}.${sig}`;
}

export function verifySignedPublicToken<T extends Record<string, unknown>>(
  token: string | undefined,
  secret: string
): (T & { exp: number }) | null {
  if (!token || !secret) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(`pub:${encoded}`).digest('hex');
  if (!safeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as T & { exp?: unknown };
    if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) return null;
    if (parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    return parsed as T & { exp: number };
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

interface CachedSessionUser {
  role: UserRole;
  tokenVersion: number;
  disabled: boolean;
  displayName: string;
}

export interface VerifiedSession {
  authenticated: boolean;
  username: string | null;
  role: UserRole | null;
  displayName: string | null;
}

export class AdminAuthManager {
  readonly authRequired: boolean;
  private sessionSecret: string;
  private readonly userCache = new Map<string, CachedSessionUser>();
  private readonly failedAttempts = new Map<string, { count: number; windowStartMs: number }>();

  constructor(private readonly opts: AdminAuthManagerOptions) {
    this.authRequired = opts.authRequired;
    this.sessionSecret = opts.envSessionSecret.trim();
  }

  private cacheUser(user: AdminUserRecord): void {
    this.userCache.set(user.username, {
      role: user.role,
      tokenVersion: user.tokenVersion,
      disabled: user.disabled,
      displayName: user.displayName
    });
  }

  async initialize(): Promise<void> {
    if (!this.sessionSecret) {
      const stored = await this.opts.followupRepo.getCursor(SESSION_SECRET_KV_KEY);
      if (stored && stored.trim().length >= 32) {
        this.sessionSecret = stored.trim();
      } else {
        this.sessionSecret = randomBytes(32).toString('hex');
        await this.opts.followupRepo.setCursor(SESSION_SECRET_KV_KEY, this.sessionSecret);
      }
    }

    if (!this.authRequired) return;

    const seeded = await this.opts.adminUserRepo.ensureInitialAdmin(
      this.opts.initialUsername || 'admin',
      hashPassword(this.opts.initialPassword)
    );
    this.cacheUser(seeded);
  }

  getSigningSecret(): string {
    return this.sessionSecret;
  }

  async verifyCookie(cookie: string | undefined): Promise<VerifiedSession> {
    if (!this.authRequired) {
      return { authenticated: true, username: null, role: 'admin', displayName: null };
    }
    const parsed = verifySessionToken(cookie, this.sessionSecret);
    if (!parsed) {
      return { authenticated: false, username: null, role: null, displayName: null };
    }

    let cached = this.userCache.get(parsed.username);
    if (!cached) {
      const user = await this.opts.adminUserRepo.getByUsername(parsed.username);
      if (!user) {
        return { authenticated: false, username: null, role: null, displayName: null };
      }
      this.cacheUser(user);
      cached = this.userCache.get(parsed.username)!;
    }

    if (cached.disabled || parsed.tokenVersion !== cached.tokenVersion) {
      return { authenticated: false, username: null, role: null, displayName: null };
    }
    return {
      authenticated: true,
      username: parsed.username,
      role: cached.role,
      displayName: cached.displayName || null
    };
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
    | { ok: true; token: string; username: string; role: UserRole; displayName: string | null }
    | { ok: false; statusCode: 401 | 403 | 429; error: string; message: string }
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

    if (user.disabled) {
      return {
        ok: false,
        statusCode: 403,
        error: 'ACCOUNT_DISABLED',
        message: '该账号已被管理员停用，请联系管理员'
      };
    }

    this.failedAttempts.delete(rateKey);
    this.cacheUser(user);
    const token = issueSessionToken(user.username, user.tokenVersion, this.sessionSecret);
    return {
      ok: true,
      token,
      username: user.username,
      role: user.role,
      displayName: user.displayName || null
    };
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
      return {
        ok: false,
        statusCode: 400,
        error: 'VALIDATION_ERROR',
        message: '新密码不能与当前密码相同'
      };
    }

    const updated = await this.opts.adminUserRepo.updatePassword(
      user.username,
      hashPassword(params.newPassword)
    );
    if (!updated) {
      return { ok: false, statusCode: 404, error: 'NOT_FOUND', message: '更新密码失败' };
    }

    this.cacheUser(updated);
    const token = issueSessionToken(updated.username, updated.tokenVersion, this.sessionSecret);
    return { ok: true, token };
  }

  async listUsers(): Promise<AdminUserSummary[]> {
    const rows = await this.opts.adminUserRepo.listUsers();
    return rows.map(toUserSummary);
  }

  async createUser(params: {
    username: string;
    displayName: string;
    password: string;
    role: UserRole;
  }): Promise<
    | { ok: true; user: AdminUserSummary }
    | { ok: false; statusCode: 409; error: string; message: string }
  > {
    const cleanUsername = params.username.trim();
    const existing = await this.opts.adminUserRepo.getByUsername(cleanUsername);
    if (existing) {
      return {
        ok: false,
        statusCode: 409,
        error: 'DUPLICATE_USERNAME',
        message: `登录账号「${cleanUsername}」已存在`
      };
    }

    const created = await this.opts.adminUserRepo.createUser({
      username: cleanUsername,
      displayName: params.displayName,
      passwordHash: hashPassword(params.password),
      role: params.role
    });
    this.cacheUser(created);
    return { ok: true, user: toUserSummary(created) };
  }

  async updateUser(params: {
    id: string;
    actorUsername: string | null;
    displayName?: string;
    role?: UserRole;
    disabled?: boolean;
    newPassword?: string;
  }): Promise<
    | { ok: true; user: AdminUserSummary }
    | { ok: false; statusCode: 400 | 404; error: string; message: string }
  > {
    const target = await this.opts.adminUserRepo.getById(params.id);
    if (!target) {
      return { ok: false, statusCode: 404, error: 'NOT_FOUND', message: '账号不存在' };
    }

    const isSelf = Boolean(params.actorUsername && target.username === params.actorUsername);
    if (isSelf && params.disabled === true) {
      return {
        ok: false,
        statusCode: 400,
        error: 'CANNOT_DISABLE_SELF',
        message: '不能停用当前正在登录的管理员账号'
      };
    }
    if (isSelf && params.role && params.role !== 'admin') {
      return {
        ok: false,
        statusCode: 400,
        error: 'CANNOT_DEMOTE_SELF',
        message: '不能降低当前正在登录的管理员账号权限'
      };
    }

    const wouldLoseAdmin =
      target.role === 'admin' &&
      !target.disabled &&
      (params.disabled === true || (params.role !== undefined && params.role !== 'admin'));
    if (wouldLoseAdmin) {
      const activeAdmins = await this.opts.adminUserRepo.countActiveAdmins();
      if (activeAdmins <= 1) {
        return {
          ok: false,
          statusCode: 400,
          error: 'LAST_ADMIN_REQUIRED',
          message: '系统至少需要保留 1 个启用状态的超级管理员账号'
        };
      }
    }

    const shouldBumpToken =
      params.disabled === true ||
      (params.role !== undefined && params.role !== target.role) ||
      Boolean(params.newPassword);

    const updated = await this.opts.adminUserRepo.updateUser(target.id, {
      displayName: params.displayName,
      role: params.role,
      disabled: params.disabled,
      passwordHash: params.newPassword ? hashPassword(params.newPassword) : undefined,
      bumpTokenVersion: shouldBumpToken
    });
    if (!updated) {
      return { ok: false, statusCode: 404, error: 'NOT_FOUND', message: '更新账号失败' };
    }

    this.cacheUser(updated);
    return { ok: true, user: toUserSummary(updated) };
  }

  async deleteUser(params: {
    id: string;
    actorUsername: string | null;
  }): Promise<
    | { ok: true }
    | { ok: false; statusCode: 400 | 404; error: string; message: string }
  > {
    const target = await this.opts.adminUserRepo.getById(params.id);
    if (!target) {
      return { ok: false, statusCode: 404, error: 'NOT_FOUND', message: '账号不存在' };
    }

    if (params.actorUsername && target.username === params.actorUsername) {
      return {
        ok: false,
        statusCode: 400,
        error: 'CANNOT_DELETE_SELF',
        message: '不能删除当前正在登录的账号'
      };
    }

    if (target.role === 'admin' && !target.disabled) {
      const activeAdmins = await this.opts.adminUserRepo.countActiveAdmins();
      if (activeAdmins <= 1) {
        return {
          ok: false,
          statusCode: 400,
          error: 'LAST_ADMIN_REQUIRED',
          message: '系统至少需要保留 1 个启用状态的超级管理员账号'
        };
      }
    }

    await this.opts.adminUserRepo.deleteUser(target.id);
    this.userCache.delete(target.username);
    return { ok: true };
  }
}

export function createAdminAuthPreHandler(authManager: AdminAuthManager) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const path = normalizeApiPath(request.url);
    if (!path.startsWith('/api/')) return;
    if (PUBLIC_API_PATHS.has(path)) return;
    if (
      !path.includes('..') &&
      !/%2e/i.test(path) &&
      PUBLIC_API_PREFIXES.some(prefix => matchesPrefix(path, prefix))
    ) {
      return;
    }
    if (!authManager.authRequired) return;

    const cookie = request.cookies?.[ADMIN_COOKIE_NAME];
    const verified = await authManager.verifyCookie(cookie);
    if (!verified.authenticated) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: '请先登录管理后台'
      });
    }

    if (verified.role !== 'admin' && !isSupportAllowedApiRequest(request.method, path)) {
      return reply.code(403).send({
        error: 'FORBIDDEN',
        message: '当前账号无权访问该功能，请联系管理员'
      });
    }
  };
}
