import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import type { MessageAttachment, MessageAttachmentKind } from '@companion/protocol';

export interface StoredMediaEntry {
  id: string;
  kind: MessageAttachmentKind;
  mediaType: string;
  filename: string;
  sizeBytes: number;
  filePath: string;
}

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
export const WECOM_TEMP_MEDIA_MAX_BYTES = 10 * 1024 * 1024;
const SAFE_MEDIA_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;

export function isSafePublicHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('169.254.') ||
      host.startsWith('192.168.') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:')
    ) {
      return false;
    }
    const m172 = host.match(/^172\.(\d{1,3})\./);
    if (m172) {
      const second = Number(m172[1]);
      if (second >= 16 && second <= 31) return false;
    }
    return true;
  } catch {
    return false;
  }
}

let ffmpegPathCache: string | null | undefined;

function resolveFfmpegBinary(): string | null {
  if (ffmpegPathCache !== undefined) return ffmpegPathCache;
  const candidates = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'];
  for (const p of candidates) {
    if (existsSync(p)) {
      ffmpegPathCache = p;
      return p;
    }
  }
  ffmpegPathCache = null;
  return null;
}

function runFfmpeg(args: string[], timeoutMs = 45_000): Promise<boolean> {
  const bin = resolveFfmpegBinary();
  if (!bin) return Promise.resolve(false);
  return new Promise(resolvePromise => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore'] });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolvePromise(false);
    }, timeoutMs);
    child.on('error', () => {
      clearTimeout(timer);
      resolvePromise(false);
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolvePromise(code === 0);
    });
  });
}

export function detectMediaTypeFromBuffer(
  buffer: Buffer,
  hintType?: string,
  filename?: string
): { kind: MessageAttachmentKind; mediaType: string; ext: string } | null {
  // 1. Magic-byte detection (most reliable across Feishu / WeCom / browser uploads)
  if (buffer.length >= 8) {
    if (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      return { kind: 'image', mediaType: 'image/png', ext: '.png' };
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return { kind: 'image', mediaType: 'image/jpeg', ext: '.jpg' };
    }
    if (
      buffer[0] === 0x47 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x38
    ) {
      return { kind: 'image', mediaType: 'image/gif', ext: '.gif' };
    }
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return { kind: 'image', mediaType: 'image/webp', ext: '.webp' };
    }
    if (
      buffer.length >= 12 &&
      buffer.subarray(4, 8).toString('ascii') === 'ftyp'
    ) {
      const brand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
      if (brand.startsWith('qt')) {
        return { kind: 'video', mediaType: 'video/quicktime', ext: '.mov' };
      }
      return { kind: 'video', mediaType: 'video/mp4', ext: '.mp4' };
    }
    if (
      buffer[0] === 0x1a &&
      buffer[1] === 0x45 &&
      buffer[2] === 0xdf &&
      buffer[3] === 0xa3
    ) {
      return { kind: 'video', mediaType: 'video/webm', ext: '.webm' };
    }
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'AVI '
    ) {
      return { kind: 'video', mediaType: 'video/x-msvideo', ext: '.avi' };
    }
  }

  // 2. Fallback to hint Content-Type
  const cleanHint = (hintType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (cleanHint.startsWith('image/')) {
    const extMap: Record<string, string> = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/jpg': '.jpg',
      'image/gif': '.gif',
      'image/webp': '.webp',
      'image/bmp': '.bmp'
    };
    return {
      kind: 'image',
      mediaType: cleanHint === 'image/jpg' ? 'image/jpeg' : cleanHint,
      ext: extMap[cleanHint] ?? '.jpg'
    };
  }
  if (cleanHint.startsWith('video/')) {
    const extMap: Record<string, string> = {
      'video/mp4': '.mp4',
      'video/quicktime': '.mov',
      'video/webm': '.webm',
      'video/x-matroska': '.mkv',
      'video/x-msvideo': '.avi'
    };
    return {
      kind: 'video',
      mediaType: cleanHint,
      ext: extMap[cleanHint] ?? '.mp4'
    };
  }

  // 3. Fallback to filename extension
  const ext = extname(filename ?? '').toLowerCase();
  const byExt: Record<string, { kind: MessageAttachmentKind; mediaType: string; ext: string }> = {
    '.png': { kind: 'image', mediaType: 'image/png', ext: '.png' },
    '.jpg': { kind: 'image', mediaType: 'image/jpeg', ext: '.jpg' },
    '.jpeg': { kind: 'image', mediaType: 'image/jpeg', ext: '.jpg' },
    '.gif': { kind: 'image', mediaType: 'image/gif', ext: '.gif' },
    '.webp': { kind: 'image', mediaType: 'image/webp', ext: '.webp' },
    '.mp4': { kind: 'video', mediaType: 'video/mp4', ext: '.mp4' },
    '.mov': { kind: 'video', mediaType: 'video/quicktime', ext: '.mov' },
    '.webm': { kind: 'video', mediaType: 'video/webm', ext: '.webm' },
    '.m4v': { kind: 'video', mediaType: 'video/mp4', ext: '.mp4' },
    '.mkv': { kind: 'video', mediaType: 'video/x-matroska', ext: '.mkv' }
  };
  return byExt[ext] ?? null;
}

function resolveMediaDir(databaseUrl: string): { dir: string; ephemeral: boolean } {
  const clean = databaseUrl.trim();
  if (!clean || clean === ':memory:' || clean === 'pglite://:memory:') {
    return {
      dir: join(tmpdir(), `companion-media-${randomUUID().replace(/-/g, '').slice(0, 10)}`),
      ephemeral: true
    };
  }
  if (clean.startsWith('pglite://')) {
    const rawPath = clean.slice('pglite://'.length);
    const absDbPath = resolve(rawPath);
    return { dir: join(dirname(absDbPath), 'media'), ephemeral: false };
  }
  return { dir: resolve('data', 'media'), ephemeral: false };
}

/**
 * Local disk-backed media store for uploaded screenshots/videos, WeCom KF inbound media,
 * and cached Feishu doc/chat image & video resources. Keeps Postgres/PGlite lean while
 * supporting HTTP 206 byte-range video streaming and LLM base64 / keyframe encoding.
 */
export class MediaStore {
  private readonly dir: string;
  private readonly ephemeral: boolean;
  private dirReady = false;

  constructor(databaseUrl: string) {
    const resolved = resolveMediaDir(databaseUrl);
    this.dir = resolved.dir;
    this.ephemeral = resolved.ephemeral;
  }

  get directory(): string {
    return this.dir;
  }

  private async ensureDir(): Promise<void> {
    if (this.dirReady) return;
    await mkdir(this.dir, { recursive: true });
    this.dirReady = true;
  }

  private metaPath(id: string): string {
    return join(this.dir, `${id}.meta.json`);
  }

  async saveBuffer(params: {
    buffer: Buffer;
    mediaType?: string;
    filename?: string;
    fixedId?: string;
  }): Promise<StoredMediaEntry> {
    await this.ensureDir();

    const detected = detectMediaTypeFromBuffer(params.buffer, params.mediaType, params.filename);
    if (!detected) {
      throw new Error('仅支持常见图片（PNG/JPG/WebP/GIF）或视频（MP4/MOV/WebM）格式');
    }

    const limit = detected.kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (params.buffer.length === 0) {
      throw new Error('媒体文件内容为空');
    }
    if (params.buffer.length > limit) {
      const mb = Math.round(limit / (1024 * 1024));
      throw new Error(`${detected.kind === 'video' ? '视频' : '图片'}体积不能超过 ${mb}MB`);
    }

    const id =
      params.fixedId && SAFE_MEDIA_ID_RE.test(params.fixedId)
        ? params.fixedId
        : `med_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const safeFilename =
      (params.filename ?? '').trim().slice(0, 120) ||
      `${detected.kind === 'video' ? 'video' : 'image'}${detected.ext}`;
    const filePath = join(this.dir, `${id}${detected.ext}`);

    await writeFile(filePath, params.buffer);
    const entry: StoredMediaEntry = {
      id,
      kind: detected.kind,
      mediaType: detected.mediaType,
      filename: safeFilename,
      sizeBytes: params.buffer.length,
      filePath
    };
    await writeFile(
      this.metaPath(id),
      JSON.stringify({
        id: entry.id,
        kind: entry.kind,
        mediaType: entry.mediaType,
        filename: entry.filename,
        sizeBytes: entry.sizeBytes,
        ext: detected.ext
      }),
      'utf8'
    );
    return entry;
  }

  async saveFromDataUrl(params: {
    dataUrl: string;
    filename?: string;
    mediaType?: string;
  }): Promise<StoredMediaEntry> {
    const match = params.dataUrl.match(/^data:([^;,\s]+);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match?.[1] || !match[2]) {
      throw new Error('无效的 Base64 Data URL');
    }
    const buffer = Buffer.from(match[2], 'base64');
    return this.saveBuffer({
      buffer,
      mediaType: params.mediaType || match[1],
      filename: params.filename
    });
  }

  async getById(id: string): Promise<StoredMediaEntry | null> {
    if (!SAFE_MEDIA_ID_RE.test(id)) return null;
    try {
      const raw = await readFile(this.metaPath(id), 'utf8');
      const meta = JSON.parse(raw) as {
        id: string;
        kind: MessageAttachmentKind;
        mediaType: string;
        filename: string;
        sizeBytes: number;
        ext: string;
      };
      const filePath = join(this.dir, `${meta.id}${meta.ext}`);
      const st = await stat(filePath);
      if (!st.isFile()) return null;
      return {
        id: meta.id,
        kind: meta.kind === 'video' ? 'video' : 'image',
        mediaType: meta.mediaType,
        filename: meta.filename,
        sizeBytes: st.size,
        filePath
      };
    } catch {
      return null;
    }
  }

  async resolveLocalUrl(url: string): Promise<StoredMediaEntry | null> {
    const trimmed = url.trim();
    const match = trimmed.match(
      /^(?:https?:\/\/[^/\s]+)?\/api\/media\/([a-zA-Z0-9_-]{3,128})(?:\?.*)?$/i
    );
    if (!match?.[1]) return null;
    return this.getById(match[1]);
  }

  toAttachment(entry: StoredMediaEntry, extra?: Partial<MessageAttachment>): MessageAttachment {
    return {
      kind: entry.kind,
      url: `/api/media/${entry.id}`,
      mediaType: entry.mediaType,
      filename: entry.filename,
      sizeBytes: entry.sizeBytes,
      ...extra
    };
  }

  /**
   * Resolves any attachment URL (`/api/media/<id>`, `data:...`, or `https://...`) into an
   * LLM-ready payload. For large local videos (> 8MB), transcodes a compact cached MP4 if
   * `ffmpeg` is available so inline `video_url` stays well within multimodal API limits.
   */
  async prepareForMultimodalLlm(attachment: MessageAttachment): Promise<{
    kind: MessageAttachmentKind;
    dataUrl: string;
    mediaType: string;
    filename: string;
    keyframeDataUrls: string[];
  } | null> {
    const rawUrl = attachment.url.trim();
    if (!rawUrl) return null;

    if (rawUrl.startsWith('data:')) {
      return {
        kind: attachment.kind,
        dataUrl: rawUrl,
        mediaType: attachment.mediaType,
        filename: attachment.filename,
        keyframeDataUrls: []
      };
    }

    if (/^https?:\/\//i.test(rawUrl)) {
      return {
        kind: attachment.kind,
        dataUrl: rawUrl,
        mediaType: attachment.mediaType,
        filename: attachment.filename,
        keyframeDataUrls: []
      };
    }

    const entry = await this.resolveLocalUrl(rawUrl);
    if (!entry) return null;

    if (entry.kind === 'image') {
      const buf = await readFile(entry.filePath);
      return {
        kind: 'image',
        dataUrl: `data:${entry.mediaType};base64,${buf.toString('base64')}`,
        mediaType: entry.mediaType,
        filename: entry.filename,
        keyframeDataUrls: []
      };
    }

    // Video: optionally produce a compact cached MP4 for LLM transport if original > 8MB
    let videoBuffer: Buffer;
    let videoMediaType = entry.mediaType;
    const compactPath = join(this.dir, `${entry.id}_llm.mp4`);

    if (entry.sizeBytes > 8 * 1024 * 1024 && resolveFfmpegBinary()) {
      if (!existsSync(compactPath)) {
        await runFfmpeg([
          '-y',
          '-i',
          entry.filePath,
          '-vf',
          "scale='min(640,iw)':-2",
          '-r',
          '2',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '30',
          '-an',
          '-movflags',
          '+faststart',
          compactPath
        ]);
      }
      if (existsSync(compactPath)) {
        videoBuffer = await readFile(compactPath);
        videoMediaType = 'video/mp4';
      } else {
        videoBuffer = await readFile(entry.filePath);
      }
    } else {
      videoBuffer = await readFile(entry.filePath);
    }

    const keyframeDataUrls = await this.extractVideoKeyframes(entry, 6);
    return {
      kind: 'video',
      dataUrl: `data:${videoMediaType};base64,${videoBuffer.toString('base64')}`,
      mediaType: videoMediaType,
      filename: entry.filename,
      keyframeDataUrls
    };
  }

  /**
   * Prepares a stored video (up to 200MB) for native multimodal embedding models (e.g., DashScope
   * `qwen3-vl-embedding`, whose upstream video cap is ~50MB). Videos already under `maxTargetBytes`
   * (default 10MB) are returned verbatim; larger videos are transparently transcoded via `ffmpeg`
   * into a cached compact MP4 (640p, 0.5 fps, silent) so even 160MB+ screen recordings shrink to
   * ~2-8MB, upload quickly over international links, and stay well within DashScope's 50MB limit.
   */
  async prepareVideoForEmbedding(
    entry: StoredMediaEntry,
    maxTargetBytes = 10 * 1024 * 1024
  ): Promise<{
    buffer: Buffer;
    mediaType: string;
    filename: string;
    sizeBytes: number;
    transcoded: boolean;
  }> {
    if (entry.sizeBytes <= maxTargetBytes) {
      const buffer = await readFile(entry.filePath);
      return {
        buffer,
        mediaType: entry.mediaType,
        filename: entry.filename,
        sizeBytes: buffer.length,
        transcoded: false
      };
    }

    const compactPath = join(this.dir, `${entry.id}_emb.mp4`);
    if (resolveFfmpegBinary()) {
      if (!existsSync(compactPath)) {
        await runFfmpeg(
          [
            '-y',
            '-i',
            entry.filePath,
            '-vf',
            "scale='min(640,iw)':-2",
            '-r',
            '0.5',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '32',
            '-an',
            '-movflags',
            '+faststart',
            compactPath
          ],
          120_000
        );
      }

      if (existsSync(compactPath)) {
        const st = await stat(compactPath).catch(() => null);
        // Second tighter pass if a very long 150MB+ recording is still above 15MB
        const secondPassThreshold = Math.max(maxTargetBytes, 15 * 1024 * 1024);
        if (st && st.size > secondPassThreshold) {
          const tighterPath = join(this.dir, `${entry.id}_emb_lite.mp4`);
          if (!existsSync(tighterPath)) {
            await runFfmpeg(
              [
                '-y',
                '-i',
                entry.filePath,
                '-vf',
                "scale='min(480,iw)':-2",
                '-r',
                '0.25',
                '-c:v',
                'libx264',
                '-preset',
                'veryfast',
                '-crf',
                '35',
                '-an',
                '-movflags',
                '+faststart',
                tighterPath
              ],
              120_000
            );
          }
          if (existsSync(tighterPath)) {
            const tighterBuf = await readFile(tighterPath);
            return {
              buffer: tighterBuf,
              mediaType: 'video/mp4',
              filename: `${entry.id}_emb_lite.mp4`,
              sizeBytes: tighterBuf.length,
              transcoded: true
            };
          }
        }
        if (st && st.size > 0) {
          const compactBuf = await readFile(compactPath);
          return {
            buffer: compactBuf,
            mediaType: 'video/mp4',
            filename: `${entry.id}_emb.mp4`,
            sizeBytes: compactBuf.length,
            transcoded: true
          };
        }
      }
    }

    const buffer = await readFile(entry.filePath);
    return {
      buffer,
      mediaType: entry.mediaType,
      filename: entry.filename,
      sizeBytes: buffer.length,
      transcoded: false
    };
  }

  /**
   * Extracts up to `maxFrames` JPEG keyframes via `ffmpeg` (cached on disk) so if an upstream
   * vision model rejects `video_url`, we transparently fall back to sequential video frames.
   */
  async extractVideoKeyframes(entry: StoredMediaEntry, maxFrames = 6): Promise<string[]> {
    if (!resolveFfmpegBinary()) return [];
    const framesDir = join(this.dir, `${entry.id}_frames`);
    try {
      if (!existsSync(framesDir)) {
        await mkdir(framesDir, { recursive: true });
        // Sample frames cleanly across the clip (1 fps up to maxFrames, resized to max 960px wide)
        const ok = await runFfmpeg([
          '-y',
          '-i',
          entry.filePath,
          '-vf',
          "fps=1,scale='min(960,iw)':-2",
          '-frames:v',
          String(maxFrames),
          '-q:v',
          '5',
          join(framesDir, 'frame_%02d.jpg')
        ]);
        if (!ok) return [];
      }
      const files = (await readdir(framesDir))
        .filter(f => f.endsWith('.jpg'))
        .sort()
        .slice(0, maxFrames);
      const out: string[] = [];
      for (const f of files) {
        const buf = await readFile(join(framesDir, f));
        out.push(`data:image/jpeg;base64,${buf.toString('base64')}`);
      }
      return out;
    } catch {
      return [];
    }
  }

  /**
   * Prepares an outbound image or video attachment for Enterprise WeChat KF temporary media upload
   * (`/cgi-bin/media/upload`, strict 10MB cap for both image and MP4 video).
   * Large videos are transparently transcoded via `ffmpeg` WITH audio preserved so learners receive
   * a smooth, audible tutorial video within WeCom's 10MB limit.
   */
  async prepareForWeComUpload(attachment: MessageAttachment): Promise<{
    kind: MessageAttachmentKind;
    buffer: Buffer;
    mediaType: string;
    filename: string;
  }> {
    const rawUrl = attachment.url.trim();
    if (!rawUrl) {
      throw new Error('媒体附件 URL 为空');
    }

    const safeTargetBytes = 9.5 * 1024 * 1024;
    const localEntry = await this.resolveLocalUrl(rawUrl);

    if (localEntry) {
      if (localEntry.kind === 'image') {
        const buf = await readFile(localEntry.filePath);
        if (buf.length > WECOM_TEMP_MEDIA_MAX_BYTES) {
          throw new Error(`图片「${localEntry.filename}」超过企微 10MB 上传限制`);
        }
        return {
          kind: 'image',
          buffer: buf,
          mediaType: localEntry.mediaType,
          filename: localEntry.filename
        };
      }

      // Video: keep original if already <= 9.5MB MP4; otherwise transcode with audio preserved
      if (localEntry.sizeBytes <= safeTargetBytes && localEntry.mediaType === 'video/mp4') {
        const buf = await readFile(localEntry.filePath);
        return {
          kind: 'video',
          buffer: buf,
          mediaType: 'video/mp4',
          filename: localEntry.filename.endsWith('.mp4')
            ? localEntry.filename
            : `${localEntry.filename}.mp4`
        };
      }

      if (resolveFfmpegBinary()) {
        const pass1Path = join(this.dir, `${localEntry.id}_wecom.mp4`);
        if (!existsSync(pass1Path)) {
          await runFfmpeg(
            [
              '-y',
              '-i',
              localEntry.filePath,
              '-vf',
              "scale='min(720,iw)':-2",
              '-r',
              '15',
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-crf',
              '30',
              '-c:a',
              'aac',
              '-b:a',
              '64k',
              '-ac',
              '1',
              '-movflags',
              '+faststart',
              pass1Path
            ],
            120_000
          );
        }
        const st1 = existsSync(pass1Path) ? await stat(pass1Path).catch(() => null) : null;
        if (st1 && st1.size > 0 && st1.size <= WECOM_TEMP_MEDIA_MAX_BYTES) {
          const buf = await readFile(pass1Path);
          return {
            kind: 'video',
            buffer: buf,
            mediaType: 'video/mp4',
            filename: `${localEntry.id}_wecom.mp4`
          };
        }

        // Second tighter pass for longer recordings
        const pass2Path = join(this.dir, `${localEntry.id}_wecom_lite.mp4`);
        if (!existsSync(pass2Path)) {
          await runFfmpeg(
            [
              '-y',
              '-i',
              localEntry.filePath,
              '-vf',
              "scale='min(480,iw)':-2",
              '-r',
              '10',
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-crf',
              '34',
              '-c:a',
              'aac',
              '-b:a',
              '48k',
              '-ac',
              '1',
              '-movflags',
              '+faststart',
              pass2Path
            ],
            120_000
          );
        }
        const st2 = existsSync(pass2Path) ? await stat(pass2Path).catch(() => null) : null;
        if (st2 && st2.size > 0 && st2.size <= WECOM_TEMP_MEDIA_MAX_BYTES) {
          const buf = await readFile(pass2Path);
          return {
            kind: 'video',
            buffer: buf,
            mediaType: 'video/mp4',
            filename: `${localEntry.id}_wecom_lite.mp4`
          };
        }
      }

      const rawBuf = await readFile(localEntry.filePath);
      if (rawBuf.length > WECOM_TEMP_MEDIA_MAX_BYTES) {
        throw new Error(`视频「${localEntry.filename}」压缩后仍超过企微 10MB 上传限制`);
      }
      return {
        kind: 'video',
        buffer: rawBuf,
        mediaType: localEntry.mediaType,
        filename: localEntry.filename
      };
    }

    if (rawUrl.startsWith('data:')) {
      const m = rawUrl.match(/^data:([^;,\s]+);base64,([A-Za-z0-9+/=\s]+)$/);
      if (!m?.[1] || !m[2]) throw new Error('无效的 Base64 媒体数据');
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > WECOM_TEMP_MEDIA_MAX_BYTES) {
        throw new Error('媒体体积超过企微 10MB 上传限制');
      }
      return {
        kind: attachment.kind,
        buffer: buf,
        mediaType: attachment.mediaType || m[1],
        filename: attachment.filename
      };
    }

    if (!isSafePublicHttpUrl(rawUrl)) {
      throw new Error('不支持向企业微信上传该非公开媒体地址');
    }

    const res = await fetch(rawUrl, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      throw new Error(`拉取远程媒体失败 (${res.status})`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > WECOM_TEMP_MEDIA_MAX_BYTES) {
      throw new Error('远程媒体为空或超过企微 10MB 上传限制');
    }
    return {
      kind: attachment.kind,
      buffer: buf,
      mediaType: res.headers.get('content-type')?.split(';')[0]?.trim() || attachment.mediaType,
      filename: attachment.filename
    };
  }

  async close(): Promise<void> {
    if (this.ephemeral && existsSync(this.dir)) {
      await rm(this.dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
