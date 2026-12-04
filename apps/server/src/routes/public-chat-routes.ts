import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { ClientRepository, ConversationRepository } from '@companion/db';
import {
  PublicChatSendInputSchema,
  type ConversationMessage,
  type MessageAttachment,
  type PublicChatMessage
} from '@companion/protocol';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  issueSignedPublicToken,
  verifySignedPublicToken,
  type AdminAuthManager
} from '../auth/admin-auth.js';
import type { FeishuSyncClient } from '../channels/feishu-sync-client.js';
import {
  PUBLIC_WEB_OPEN_KF_ID,
  type CompanionOrchestrator
} from '../services/companion-orchestrator.js';
import type { MediaStore, StoredMediaEntry } from '../services/media-store.js';

export const PUBLIC_VISITOR_COOKIE_NAME = 'companion_web_visitor';
const VISITOR_TOKEN_TTL_SECONDS = 90 * 86400; // 90 days
const PUBLIC_MEDIA_TOKEN_TTL_SECONDS = 24 * 3600; // 24 hours
const MAX_PUBLIC_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const SAFE_FEISHU_TOKEN_RE = /^[a-zA-Z0-9_-]{6,128}$/;

export interface PublicChatRouteDeps {
  authManager: AdminAuthManager;
  clientRepo: ClientRepository;
  conversationRepo: ConversationRepository;
  orchestrator: CompanionOrchestrator;
  mediaStore: MediaStore;
  feishuClient: FeishuSyncClient;
  getBrandName: () => string;
}

interface VisitorTokenPayload extends Record<string, unknown> {
  kind: 'web_visitor';
  vid: string;
}

interface PublicMediaTokenPayload extends Record<string, unknown> {
  kind: 'web_media';
  path: string;
}

function defaultVisitorNickname(visitorId: string): string {
  const suffix = visitorId.replace(/^web_/, '').slice(-4).toUpperCase() || 'GUEST';
  return `网页访客 · ${suffix}`;
}

function isSecureRequest(request: FastifyRequest): boolean {
  const xfProto = String(request.headers['x-forwarded-proto'] ?? '').toLowerCase();
  return request.protocol === 'https' || xfProto === 'https';
}

function createSlidingRateLimiter(maxHits: number, windowMs: number) {
  const buckets = new Map<string, number[]>();
  return (key: string): boolean => {
    const now = Date.now();
    const arr = (buckets.get(key) ?? []).filter(ts => now - ts < windowMs);
    if (arr.length >= maxHits) {
      buckets.set(key, arr);
      return false;
    }
    arr.push(now);
    buckets.set(key, arr);
    if (buckets.size > 4000) {
      for (const [k, list] of buckets.entries()) {
        if (list.every(ts => now - ts >= windowMs)) buckets.delete(k);
      }
    }
    return true;
  };
}

function streamPublicMediaEntry(
  request: FastifyRequest,
  reply: FastifyReply,
  entry: StoredMediaEntry
) {
  const total = entry.sizeBytes;
  const rangeHeader = request.headers.range;

  reply.header('Content-Type', entry.mediaType);
  reply.header('Accept-Ranges', 'bytes');
  reply.header('Cache-Control', 'private, max-age=3600');

  if (rangeHeader && typeof rangeHeader === 'string') {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    if (match) {
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(Number.parseInt(match[2], 10), total - 1) : total - 1;
      if (
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        start >= 0 &&
        start <= end &&
        start < total
      ) {
        const chunkSize = end - start + 1;
        reply.code(206);
        reply.header('Content-Range', `bytes ${start}-${end}/${total}`);
        reply.header('Content-Length', chunkSize);
        return reply.send(createReadStream(entry.filePath, { start, end }));
      }
      reply.code(416);
      reply.header('Content-Range', `bytes */${total}`);
      return reply.send();
    }
  }

  reply.header('Content-Length', total);
  return reply.send(createReadStream(entry.filePath));
}

function writeSseEvent(reply: FastifyReply, event: string, data: unknown): void {
  if (reply.raw.writableEnded || reply.raw.destroyed) return;
  reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function registerPublicChatRoutes(app: FastifyInstance, deps: PublicChatRouteDeps): void {
  const checkSendRate = createSlidingRateLimiter(24, 60_000);
  const checkUploadRate = createSlidingRateLimiter(12, 60_000);
  const inflightFeishu = new Map<string, Promise<StoredMediaEntry>>();

  const getSecret = () => deps.authManager.getSigningSecret();

  const signMediaUrl = (internalUrl: string): string => {
    if (!internalUrl.startsWith('/api/media/')) return internalUrl;
    const token = issueSignedPublicToken<PublicMediaTokenPayload>(
      { kind: 'web_media', path: internalUrl },
      getSecret(),
      PUBLIC_MEDIA_TOKEN_TTL_SECONDS
    );
    return `/api/public/chat/media?token=${encodeURIComponent(token)}`;
  };

  const resolveInternalMediaUrl = (rawUrl: string): string | null => {
    const trimmed = rawUrl.trim();
    if (trimmed.startsWith('/api/public/chat/media?')) {
      try {
        const parsed = new URL(trimmed, 'http://localhost');
        const tok = parsed.searchParams.get('token') ?? undefined;
        const verified = verifySignedPublicToken<PublicMediaTokenPayload>(tok, getSecret());
        if (verified && verified.kind === 'web_media' && typeof verified.path === 'string') {
          return verified.path;
        }
      } catch {
        return null;
      }
      return null;
    }
    return null;
  };

  const sanitizeAttachments = (attachments: MessageAttachment[]): MessageAttachment[] =>
    attachments.map(att => ({
      ...att,
      url: signMediaUrl(att.url),
      posterUrl: att.posterUrl ? signMediaUrl(att.posterUrl) : undefined
    }));

  const toPublicMessage = (msg: ConversationMessage): PublicChatMessage | null => {
    if (msg.role === 'system') return null;
    return {
      id: msg.id,
      role: msg.role,
      content: msg.content,
      attachments: sanitizeAttachments(msg.attachments ?? []),
      createdAt: msg.createdAt
    };
  };

  const extractRawVisitorToken = (request: FastifyRequest): string | undefined => {
    const header = request.headers['x-visitor-token'];
    if (typeof header === 'string' && header.trim()) return header.trim();
    const cookie = request.cookies?.[PUBLIC_VISITOR_COOKIE_NAME];
    if (typeof cookie === 'string' && cookie.trim()) return cookie.trim();
    return undefined;
  };

  const verifyVisitor = (request: FastifyRequest): { visitorId: string; token: string } | null => {
    const raw = extractRawVisitorToken(request);
    if (!raw) return null;
    const verified = verifySignedPublicToken<VisitorTokenPayload>(raw, getSecret());
    if (!verified || verified.kind !== 'web_visitor' || typeof verified.vid !== 'string') {
      return null;
    }
    if (!verified.vid.startsWith('web_')) return null;
    return { visitorId: verified.vid, token: raw };
  };

  const mintVisitor = (reply: FastifyReply): { visitorId: string; token: string } => {
    const visitorId = `web_${randomBytes(12).toString('hex')}`;
    const token = issueSignedPublicToken<VisitorTokenPayload>(
      { kind: 'web_visitor', vid: visitorId },
      getSecret(),
      VISITOR_TOKEN_TTL_SECONDS
    );
    return { visitorId, token };
  };

  const setVisitorCookie = (request: FastifyRequest, reply: FastifyReply, token: string): void => {
    reply.setCookie(PUBLIC_VISITOR_COOKIE_NAME, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecureRequest(request),
      maxAge: VISITOR_TOKEN_TTL_SECONDS
    });
  };

  const loadSessionResponse = async (visitorId: string, token: string) => {
    const client = await deps.clientRepo.findByExternal(PUBLIC_WEB_OPEN_KF_ID, visitorId);
    const conversation = client
      ? await deps.conversationRepo.getLatestConversationForClient(client.id)
      : null;
    const rawMessages = conversation
      ? await deps.conversationRepo.listMessages(conversation.id, 100)
      : [];
    const messages = rawMessages
      .map(toPublicMessage)
      .filter((m): m is PublicChatMessage => m !== null);

    return {
      visitorId,
      visitorToken: token,
      nickname: client?.nickname || defaultVisitorNickname(visitorId),
      brandName: deps.getBrandName().trim() || '绘唐 / 漫像工坊',
      conversationId: conversation?.id ?? null,
      mode: conversation?.mode ?? ('ai_active' as const),
      messages
    };
  };

  // 1. Initialize or resume anonymous visitor session (no login required)
  const handleSessionInit = async (request: FastifyRequest, reply: FastifyReply) => {
    const body = (request.body ?? {}) as { reset?: boolean; nickname?: string };
    const wantReset = Boolean(body?.reset);

    let session = wantReset ? null : verifyVisitor(request);
    if (!session) {
      session = mintVisitor(reply);
    }
    setVisitorCookie(request, reply, session.token);

    const requestedNickname =
      typeof body?.nickname === 'string' ? body.nickname.trim().slice(0, 40) : '';
    if (requestedNickname) {
      const existing = await deps.clientRepo.findByExternal(
        PUBLIC_WEB_OPEN_KF_ID,
        session.visitorId
      );
      if (existing) {
        await deps.clientRepo.updateClient(existing.id, { nickname: requestedNickname });
      } else {
        await deps.clientRepo.upsertClient({
          openKfId: PUBLIC_WEB_OPEN_KF_ID,
          externalUserId: session.visitorId,
          nickname: requestedNickname,
          tier: 'personal',
          allowedScopes: ['*']
        });
      }
    }

    return loadSessionResponse(session.visitorId, session.token);
  };

  app.get('/api/public/chat/session', handleSessionInit);
  app.post('/api/public/chat/session', handleSessionInit);

  // 2. Poll current visitor's own messages & conversation mode (for live human mentor replies)
  app.get('/api/public/chat/messages', async (request, reply) => {
    const session = verifyVisitor(request);
    if (!session) {
      return reply.code(401).send({ error: 'VISITOR_SESSION_REQUIRED', message: '访客会话未初始化' });
    }
    const payload = await loadSessionResponse(session.visitorId, session.token);
    return {
      conversationId: payload.conversationId,
      mode: payload.mode,
      nickname: payload.nickname,
      brandName: payload.brandName,
      messages: payload.messages
    };
  });

  // 3. Anonymous image upload (strictly image/* <= 10MB, returns signed public URL)
  app.post('/api/public/chat/upload', async (request, reply) => {
    const session = verifyVisitor(request);
    if (!session) {
      return reply.code(401).send({ error: 'VISITOR_SESSION_REQUIRED', message: '访客会话未初始化' });
    }
    const rateKey = `${request.ip}:${session.visitorId}`;
    if (!checkUploadRate(rateKey)) {
      return reply.code(429).send({ error: 'RATE_LIMITED', message: '上传太频繁了，请稍后再试' });
    }

    try {
      const rawContentType = String(request.headers['content-type'] ?? '').toLowerCase();
      if (Buffer.isBuffer(request.body)) {
        if (!rawContentType.startsWith('image/')) {
          return reply
            .code(400)
            .send({ error: 'VALIDATION_ERROR', message: '当前仅支持上传图片截图（PNG/JPG/WebP）' });
        }
        if (request.body.length > MAX_PUBLIC_UPLOAD_BYTES) {
          return reply.code(413).send({ error: 'MEDIA_TOO_LARGE', message: '单张图片不能超过 10MB' });
        }
        const rawNameHeader = request.headers['x-filename'];
        const filename =
          typeof rawNameHeader === 'string' && rawNameHeader.trim()
            ? decodeURIComponent(rawNameHeader.trim()).slice(0, 120)
            : 'screenshot.png';
        const entry = await deps.mediaStore.saveBuffer({
          buffer: request.body,
          mediaType: rawContentType,
          filename
        });
        const att = deps.mediaStore.toAttachment(entry);
        return reply.code(201).send({ attachment: sanitizeAttachments([att])[0] });
      }

      const body = (request.body ?? {}) as {
        dataUrl?: unknown;
        filename?: unknown;
        mediaType?: unknown;
      };
      if (typeof body.dataUrl !== 'string' || !body.dataUrl.startsWith('data:image/')) {
        return reply
          .code(400)
          .send({ error: 'VALIDATION_ERROR', message: '请上传有效的图片文件（PNG/JPG/WebP）' });
      }
      if (body.dataUrl.length > MAX_PUBLIC_UPLOAD_BYTES * 1.4) {
        return reply.code(413).send({ error: 'MEDIA_TOO_LARGE', message: '单张图片不能超过 10MB' });
      }
      const entry = await deps.mediaStore.saveFromDataUrl({
        dataUrl: body.dataUrl,
        filename: typeof body.filename === 'string' ? body.filename.slice(0, 120) : undefined,
        mediaType: typeof body.mediaType === 'string' ? body.mediaType : undefined
      });
      const att = deps.mediaStore.toAttachment(entry);
      return reply.code(201).send({ attachment: sanitizeAttachments([att])[0] });
    } catch (err) {
      return reply.code(400).send({
        error: 'MEDIA_UPLOAD_FAILED',
        message: err instanceof Error ? err.message : '图片上传失败'
      });
    }
  });

  // 4. Signed scoped media delivery for public web chat attachments (prevents media enumeration)
  app.get('/api/public/chat/media', async (request, reply) => {
    const q = request.query as { token?: string };
    const verified = verifySignedPublicToken<PublicMediaTokenPayload>(q.token, getSecret());
    if (!verified || verified.kind !== 'web_media' || typeof verified.path !== 'string') {
      return reply.code(403).send({ error: 'INVALID_MEDIA_TOKEN', message: '无效或已过期的图片链接' });
    }

    const mediaPath = verified.path;
    const localMatch = mediaPath.match(/^\/api\/media\/([a-zA-Z0-9_-]{6,128})$/);
    if (localMatch?.[1]) {
      const entry = await deps.mediaStore.getById(localMatch[1]);
      if (!entry) return reply.code(404).send({ error: 'NOT_FOUND', message: '媒体文件不存在' });
      return streamPublicMediaEntry(request, reply, entry);
    }

    const feishuMatch = mediaPath.match(
      /^\/api\/media\/feishu\/(doc|whiteboard)\/([a-zA-Z0-9_-]{6,128})$/
    );
    if (feishuMatch?.[1] && feishuMatch[2] && SAFE_FEISHU_TOKEN_RE.test(feishuMatch[2])) {
      const kind = feishuMatch[1] === 'whiteboard' ? 'whiteboard' : 'media';
      const token = feishuMatch[2];
      const cacheId = kind === 'whiteboard' ? `fs_wb_${token}` : `fs_doc_${token}`;
      let entry = await deps.mediaStore.getById(cacheId);
      if (!entry) {
        let pending = inflightFeishu.get(cacheId);
        if (!pending) {
          pending = (async () => {
            const downloaded = await deps.feishuClient.downloadDocMedia(token, kind);
            return deps.mediaStore.saveBuffer({
              buffer: downloaded.buffer,
              mediaType: downloaded.contentType,
              filename: downloaded.filename,
              fixedId: cacheId
            });
          })();
          inflightFeishu.set(cacheId, pending);
          void pending.finally(() => inflightFeishu.delete(cacheId)).catch(() => {});
        }
        try {
          entry = await pending;
        } catch {
          return reply.code(502).send({ error: 'MEDIA_FETCH_FAILED', message: '素材加载失败' });
        }
      }
      return streamPublicMediaEntry(request, reply, entry);
    }

    return reply.code(403).send({ error: 'INVALID_MEDIA_PATH', message: '不支持的媒体路径' });
  });

  // 5. Explicit human handoff button for web visitor
  app.post('/api/public/chat/handoff', async (request, reply) => {
    const session = verifyVisitor(request);
    if (!session) {
      return reply.code(401).send({ error: 'VISITOR_SESSION_REQUIRED', message: '访客会话未初始化' });
    }
    const existing = await deps.clientRepo.findByExternal(PUBLIC_WEB_OPEN_KF_ID, session.visitorId);
    const nickname = existing?.nickname || defaultVisitorNickname(session.visitorId);
    const body = (request.body ?? {}) as { reason?: string };

    const { conversation, noticeMessage } = await deps.orchestrator.requestPublicWebHandoff({
      visitorId: session.visitorId,
      nickname,
      reason: typeof body?.reason === 'string' ? body.reason.slice(0, 200) : undefined
    });

    return {
      conversationId: conversation.id,
      mode: conversation.mode,
      message: toPublicMessage(noticeMessage)
    };
  });

  // 6. Stream customer turn via sanitized SSE (zero internal tool/reasoning leakage)
  app.post('/api/public/chat/stream', async (request, reply) => {
    const session = verifyVisitor(request);
    if (!session) {
      return reply.code(401).send({ error: 'VISITOR_SESSION_REQUIRED', message: '访客会话未初始化' });
    }
    const rateKey = `${request.ip}:${session.visitorId}`;
    if (!checkSendRate(rateKey)) {
      return reply.code(429).send({ error: 'RATE_LIMITED', message: '发消息太快啦，请稍等片刻再发' });
    }

    const parsed = PublicChatSendInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '请输入消息内容或上传图片'
      });
    }

    // Only accept signed public media URLs minted by this server (prevents SSRF / arbitrary internal media injection)
    const internalAttachments: MessageAttachment[] = [];
    for (const att of parsed.data.attachments) {
      const internalPath = resolveInternalMediaUrl(att.url);
      if (!internalPath) continue;
      internalAttachments.push({
        ...att,
        kind: 'image',
        url: internalPath,
        posterUrl: undefined
      });
    }

    if (!parsed.data.content && internalAttachments.length === 0) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: '请输入消息内容或上传有效图片'
      });
    }

    const existing = await deps.clientRepo.findByExternal(PUBLIC_WEB_OPEN_KF_ID, session.visitorId);
    const nickname = existing?.nickname || defaultVisitorNickname(session.visitorId);

    const abortController = new AbortController();
    request.raw.on('close', () => {
      if (!reply.raw.writableEnded) {
        abortController.abort();
      }
    });

    const turn = await deps.orchestrator.streamPublicWebTurn({
      visitorId: session.visitorId,
      nickname,
      content: parsed.data.content,
      attachments: internalAttachments,
      abortSignal: abortController.signal
    });

    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    writeSseEvent(reply, 'start', {
      conversationId: turn.conversation.id,
      mode: turn.mode,
      customerMessage: toPublicMessage(turn.customerMessage)
    });

    if (!turn.stream) {
      writeSseEvent(reply, 'done', {
        conversationId: turn.conversation.id,
        mode: turn.mode,
        handedOff: turn.mode === 'human_handoff',
        message: null
      });
      reply.raw.end();
      return;
    }

    const reader = turn.stream.getReader();
    let statusSent = false;
    let hadError = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || typeof value !== 'object') continue;
        const chunk = value as { type?: string; delta?: string; errorText?: string };
        if (chunk.type === 'text-delta' && typeof chunk.delta === 'string' && chunk.delta) {
          writeSseEvent(reply, 'delta', { text: chunk.delta });
        } else if (
          !statusSent &&
          (chunk.type === 'tool-input-start' || chunk.type === 'tool-input-available')
        ) {
          statusSent = true;
          writeSseEvent(reply, 'status', { label: '正在为你核对最新资料…' });
        } else if (chunk.type === 'error' && chunk.errorText) {
          hadError = true;
          writeSseEvent(reply, 'error', { message: chunk.errorText });
        }
      }

      if (!abortController.signal.aborted && !hadError) {
        const result = await Promise.race([
          turn.completion,
          new Promise<{ assistantMessage: null; handedOff: false }>(resolve => {
            setTimeout(() => resolve({ assistantMessage: null, handedOff: false }), 2500);
          })
        ]);
        const latestConv =
          (await deps.conversationRepo.getConversationById(turn.conversation.id)) ??
          turn.conversation;
        writeSseEvent(reply, 'done', {
          conversationId: latestConv.id,
          mode: latestConv.mode,
          handedOff: result.handedOff || latestConv.mode === 'human_handoff',
          message: result.assistantMessage ? toPublicMessage(result.assistantMessage) : null
        });
      }
    } catch (err) {
      if (!abortController.signal.aborted) {
        writeSseEvent(reply, 'error', {
          message: err instanceof Error ? err.message : '回复生成异常，请稍后重试'
        });
      }
    } finally {
      reader.releaseLock();
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  });
}
