import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ChangePasswordInputSchema,
  CreateAdminUserInputSchema,
  LoginInputSchema,
  UpdateAdminUserInputSchema
} from '@companion/protocol';
import { ADMIN_COOKIE_NAME, type AdminAuthManager } from '../auth/admin-auth.js';

function setSessionCookie(request: FastifyRequest, reply: FastifyReply, token: string): void {
  const isHttps =
    request.protocol === 'https' ||
    String(request.headers['x-forwarded-proto'] ?? '').toLowerCase() === 'https';

  reply.setCookie(ADMIN_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
    path: '/',
    maxAge: 7 * 86400
  });
}

export function registerAuthRoutes(app: FastifyInstance, authManager: AdminAuthManager): void {
  app.get('/api/auth/status', async request => {
    if (!authManager.authRequired) {
      return {
        authRequired: false,
        authenticated: true,
        username: null,
        role: 'admin' as const,
        displayName: null
      };
    }
    const token = request.cookies?.[ADMIN_COOKIE_NAME];
    const verified = await authManager.verifyCookie(token);
    return {
      authRequired: true,
      authenticated: verified.authenticated,
      username: verified.username,
      role: verified.role,
      displayName: verified.displayName
    };
  });

  app.post('/api/auth/login', async (request, reply) => {
    if (!authManager.authRequired) {
      return {
        ok: true,
        authenticated: true,
        username: null,
        role: 'admin' as const,
        displayName: null
      };
    }

    const parsed = LoginInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '请输入账号和密码'
      });
    }

    const outcome = await authManager.authenticate({
      username: parsed.data.username,
      password: parsed.data.password,
      clientIp: request.ip || 'unknown'
    });

    if (!outcome.ok) {
      return reply.code(outcome.statusCode).send({
        error: outcome.error,
        message: outcome.message
      });
    }

    setSessionCookie(request, reply, outcome.token);
    return {
      ok: true,
      authenticated: true,
      username: outcome.username,
      role: outcome.role,
      displayName: outcome.displayName
    };
  });

  app.post('/api/auth/change-password', async (request, reply) => {
    if (!authManager.authRequired) {
      return reply.code(400).send({ error: 'AUTH_DISABLED', message: '当前未启用账号登录认证' });
    }

    const session = await authManager.verifyCookie(request.cookies?.[ADMIN_COOKIE_NAME]);
    if (!session.authenticated || !session.username) {
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: '请先登录管理后台' });
    }

    const parsed = ChangePasswordInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '密码格式有误'
      });
    }

    const outcome = await authManager.changePassword({
      username: session.username,
      currentPassword: parsed.data.currentPassword,
      newPassword: parsed.data.newPassword
    });

    if (!outcome.ok) {
      return reply.code(outcome.statusCode).send({
        error: outcome.error,
        message: outcome.message
      });
    }

    setSessionCookie(request, reply, outcome.token);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (_request, reply) => {
    reply.clearCookie(ADMIN_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  // --- Admin-only Member & Role Management APIs ---
  async function requireAdminSession(request: FastifyRequest, reply: FastifyReply) {
    if (!authManager.authRequired) {
      return { username: null as string | null };
    }
    const session = await authManager.verifyCookie(request.cookies?.[ADMIN_COOKIE_NAME]);
    if (!session.authenticated) {
      reply.code(401).send({ error: 'UNAUTHORIZED', message: '请先登录管理后台' });
      return null;
    }
    if (session.role !== 'admin') {
      reply.code(403).send({ error: 'FORBIDDEN', message: '仅超级管理员可管理成员账号' });
      return null;
    }
    return { username: session.username };
  }

  app.get('/api/admin/users', async (request, reply) => {
    const actor = await requireAdminSession(request, reply);
    if (!actor) return;
    const users = await authManager.listUsers();
    return { users, authRequired: authManager.authRequired };
  });

  app.post('/api/admin/users', async (request, reply) => {
    const actor = await requireAdminSession(request, reply);
    if (!actor) return;
    const parsed = CreateAdminUserInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '创建账号参数有误'
      });
    }
    const outcome = await authManager.createUser(parsed.data);
    if (!outcome.ok) {
      return reply.code(outcome.statusCode).send({
        error: outcome.error,
        message: outcome.message
      });
    }
    return reply.code(201).send({ user: outcome.user });
  });

  app.patch('/api/admin/users/:id', async (request, reply) => {
    const actor = await requireAdminSession(request, reply);
    if (!actor) return;
    const { id } = request.params as { id: string };
    const parsed = UpdateAdminUserInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '更新账号参数有误'
      });
    }
    const outcome = await authManager.updateUser({
      id,
      actorUsername: actor.username,
      ...parsed.data
    });
    if (!outcome.ok) {
      return reply.code(outcome.statusCode).send({
        error: outcome.error,
        message: outcome.message
      });
    }
    return { user: outcome.user };
  });

  app.delete('/api/admin/users/:id', async (request, reply) => {
    const actor = await requireAdminSession(request, reply);
    if (!actor) return;
    const { id } = request.params as { id: string };
    const outcome = await authManager.deleteUser({
      id,
      actorUsername: actor.username
    });
    if (!outcome.ok) {
      return reply.code(outcome.statusCode).send({
        error: outcome.error,
        message: outcome.message
      });
    }
    return { ok: true };
  });
}
