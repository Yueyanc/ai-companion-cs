import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ChangePasswordInputSchema, LoginInputSchema } from '@companion/protocol';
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
      return { authRequired: false, authenticated: true, username: null };
    }
    const token = request.cookies?.[ADMIN_COOKIE_NAME];
    const verified = await authManager.verifyCookie(token);
    return {
      authRequired: true,
      authenticated: verified.authenticated,
      username: verified.username
    };
  });

  app.post('/api/auth/login', async (request, reply) => {
    if (!authManager.authRequired) {
      return { ok: true, authenticated: true, username: null };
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
    return { ok: true, authenticated: true, username: outcome.username };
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
}
