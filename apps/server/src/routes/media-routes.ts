import { createReadStream } from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { FeishuSyncClient } from '../channels/feishu-sync-client.js';
import type { MediaStore, StoredMediaEntry } from '../services/media-store.js';

export interface MediaRouteDeps {
  mediaStore: MediaStore;
  feishuClient: FeishuSyncClient;
}

const SAFE_FEISHU_TOKEN_RE = /^[a-zA-Z0-9_-]{6,128}$/;

function streamStoredEntry(
  request: FastifyRequest,
  reply: FastifyReply,
  entry: StoredMediaEntry
) {
  const total = entry.sizeBytes;
  const rangeHeader = request.headers.range;

  reply.header('Content-Type', entry.mediaType);
  reply.header('Accept-Ranges', 'bytes');
  reply.header('Cache-Control', 'private, max-age=86400');

  if (rangeHeader && typeof rangeHeader === 'string') {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    if (match) {
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(Number.parseInt(match[2], 10), total - 1) : total - 1;
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < total) {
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

export function registerMediaRoutes(app: FastifyInstance, deps: MediaRouteDeps): void {
  const inflightFeishu = new Map<string, Promise<StoredMediaEntry>>();

  // Allow direct binary image/* and video/* uploads without base64 overhead
  app.addContentTypeParser(
    /^(?:image|video)\//i,
    { parseAs: 'buffer', bodyLimit: 60 * 1024 * 1024 },
    (_req, body, done) => {
      done(null, body);
    }
  );

  // Upload image or video (binary body OR JSON { dataUrl, filename, mediaType })
  app.post('/api/media/upload', async (request, reply) => {
    try {
      const rawContentType = String(request.headers['content-type'] ?? '').toLowerCase();
      if (Buffer.isBuffer(request.body)) {
        const rawNameHeader = request.headers['x-filename'];
        const filename =
          typeof rawNameHeader === 'string' && rawNameHeader.trim()
            ? decodeURIComponent(rawNameHeader.trim())
            : undefined;
        const entry = await deps.mediaStore.saveBuffer({
          buffer: request.body,
          mediaType: rawContentType,
          filename
        });
        return reply.code(201).send({ attachment: deps.mediaStore.toAttachment(entry) });
      }

      const body = (request.body ?? {}) as {
        dataUrl?: unknown;
        filename?: unknown;
        mediaType?: unknown;
        posterUrl?: unknown;
        durationSec?: unknown;
      };
      if (typeof body.dataUrl !== 'string' || !body.dataUrl.startsWith('data:')) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: '请以二进制 image/*/video/* 或 JSON dataUrl 上传图片/视频'
        });
      }
      const entry = await deps.mediaStore.saveFromDataUrl({
        dataUrl: body.dataUrl,
        filename: typeof body.filename === 'string' ? body.filename : undefined,
        mediaType: typeof body.mediaType === 'string' ? body.mediaType : undefined
      });
      const posterUrl =
        typeof body.posterUrl === 'string' &&
        (body.posterUrl.startsWith('data:image/') || body.posterUrl.startsWith('/api/media/'))
          ? body.posterUrl
          : undefined;
      const durationSec =
        typeof body.durationSec === 'number' && Number.isFinite(body.durationSec) && body.durationSec >= 0
          ? body.durationSec
          : undefined;
      return reply.code(201).send({
        attachment: deps.mediaStore.toAttachment(entry, { posterUrl, durationSec })
      });
    } catch (err) {
      return reply.code(400).send({
        error: 'MEDIA_UPLOAD_FAILED',
        message: err instanceof Error ? err.message : '上传图片/视频失败'
      });
    }
  });

  // Stream stored local image or video with HTTP 206 byte-range support
  app.get('/api/media/:mediaId', async (request, reply) => {
    const { mediaId } = request.params as { mediaId: string };
    const entry = await deps.mediaStore.getById(mediaId);
    if (!entry) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '媒体文件不存在' });
    }
    return streamStoredEntry(request, reply, entry);
  });

  // Authenticated, disk-cached proxy for Feishu doc embedded images, videos, and whiteboards
  const serveFeishuDocMedia = async (
    request: FastifyRequest,
    reply: FastifyReply,
    kind: 'media' | 'whiteboard'
  ) => {
    const { token } = request.params as { token: string };
    const cleanToken = (token ?? '').trim();
    if (!SAFE_FEISHU_TOKEN_RE.test(cleanToken)) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '无效的飞书素材 token' });
    }

    const cacheId = kind === 'whiteboard' ? `fs_wb_${cleanToken}` : `fs_doc_${cleanToken}`;
    let entry = await deps.mediaStore.getById(cacheId);

    if (!entry) {
      let pending = inflightFeishu.get(cacheId);
      if (!pending) {
        pending = (async () => {
          const downloaded = await deps.feishuClient.downloadDocMedia(cleanToken, kind);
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
      } catch (err) {
        const errCode = (err as { code?: string })?.code;
        const status =
          errCode === 'MEDIA_TOO_LARGE'
            ? 413
            : (err as { statusCode?: number })?.statusCode === 403
              ? 403
              : 502;
        return reply.code(status).send({
          error:
            status === 413
              ? 'FEISHU_MEDIA_TOO_LARGE'
              : status === 403
                ? 'FEISHU_MEDIA_FORBIDDEN'
                : 'FEISHU_MEDIA_FETCH_FAILED',
          message: err instanceof Error ? err.message : '拉取飞书素材失败'
        });
      }
    }

    return streamStoredEntry(request, reply, entry);
  };

  app.get('/api/media/feishu/doc/:token', (req, reply) => serveFeishuDocMedia(req, reply, 'media'));
  app.get('/api/media/feishu/whiteboard/:token', (req, reply) =>
    serveFeishuDocMedia(req, reply, 'whiteboard')
  );

  // Authenticated, disk-cached on-demand proxy for Feishu IM chat message images & videos
  app.get('/api/media/feishu/im/:messageId/:fileKey', async (request, reply) => {
    const { messageId, fileKey } = request.params as { messageId: string; fileKey: string };
    const query = request.query as { type?: string };
    const cleanMsgId = (messageId ?? '').trim();
    const cleanFileKey = (fileKey ?? '').trim();
    if (!SAFE_FEISHU_TOKEN_RE.test(cleanMsgId) || !SAFE_FEISHU_TOKEN_RE.test(cleanFileKey)) {
      return reply
        .code(400)
        .send({ error: 'VALIDATION_ERROR', message: '无效的飞书消息 ID 或素材 Key' });
    }

    const resourceType: 'image' | 'file' =
      query.type === 'file' || (!query.type && cleanFileKey.startsWith('file_'))
        ? 'file'
        : 'image';
    const sanitize = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    const cacheId = `fs_im_${sanitize(cleanMsgId.slice(-18))}_${sanitize(cleanFileKey.slice(-24))}`;
    let entry = await deps.mediaStore.getById(cacheId);

    if (!entry) {
      let pending = inflightFeishu.get(cacheId);
      if (!pending) {
        pending = (async () => {
          const downloaded = await deps.feishuClient.downloadChatMessageResource({
            messageId: cleanMsgId,
            fileKey: cleanFileKey,
            resourceType
          });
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
      } catch (err) {
        return reply.code(502).send({
          error: 'FEISHU_IM_MEDIA_FETCH_FAILED',
          message: err instanceof Error ? err.message : '拉取飞书群消息媒体失败'
        });
      }
    }

    return streamStoredEntry(request, reply, entry);
  });
}
