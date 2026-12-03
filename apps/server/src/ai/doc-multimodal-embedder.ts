import { readFile } from 'node:fs/promises';
import type { FeishuSyncClient } from '../channels/feishu-sync-client.js';
import {
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  type MediaStore,
  type StoredMediaEntry
} from '../services/media-store.js';
import type {
  EmbeddingAndRerankClient,
  MultimodalContentPart
} from './embedding-rerank.js';

export const DOC_MULTIMODAL_MAX_IMAGE_BYTES = MAX_IMAGE_BYTES; // 20 MB
export const DOC_MULTIMODAL_MAX_VIDEO_BYTES = MAX_VIDEO_BYTES; // 200 MB
export const DASHSCOPE_INLINE_IMAGE_MAX_BYTES = 3 * 1024 * 1024; // 3 MB inline base64 cap
export const DASHSCOPE_VIDEO_TARGET_BYTES = 10 * 1024 * 1024; // Compress videos > 10MB via ffmpeg for fast OSS upload
export const DASHSCOPE_MAX_VIDEO_UPLOAD_BYTES = 48 * 1024 * 1024; // Hard guard below DashScope 50MB upstream cap
export const DASHSCOPE_INLINE_VIDEO_FALLBACK_MAX_BYTES = 8 * 1024 * 1024;

const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|mkv|avi)(?:$|[?#])/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)(?:$|[?#])/i;
const SAFE_TOKEN_RE = /^[a-zA-Z0-9_-]{3,128}$/;

export type ExtractedDocMediaRef =
  | {
      source: 'feishu_doc';
      token: string;
      kindHint: 'image' | 'video';
      alt: string;
      cacheKey: string;
    }
  | {
      source: 'feishu_whiteboard';
      token: string;
      kindHint: 'image';
      alt: string;
      cacheKey: string;
    }
  | {
      source: 'local_media';
      mediaId: string;
      kindHint: 'image' | 'video';
      alt: string;
      cacheKey: string;
    }
  | {
      source: 'remote_url';
      url: string;
      kindHint: 'image' | 'video';
      alt: string;
      cacheKey: string;
    };

export interface DocMultimodalEmbedStats {
  totalChunks: number;
  multimodalChunks: number;
  textOnlyChunks: number;
  embeddedImages: number;
  embeddedVideos: number;
  skippedVideosOverLimit: number;
  fallbackChunks: number;
}

const MARKDOWN_EMBED_RE = /!\[([^\]]*)\]\((<[^>]+>|[^)\s]+)\)/g;

function stripAngleBrackets(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Extracts deduplicated image, whiteboard, and video references from a Markdown chunk.
 */
export function extractChunkMediaRefs(chunkContent: string): ExtractedDocMediaRef[] {
  const refs: ExtractedDocMediaRef[] = [];
  const seen = new Set<string>();

  for (const match of chunkContent.matchAll(MARKDOWN_EMBED_RE)) {
    const alt = (match[1] ?? '').trim();
    const rawTarget = stripAngleBrackets(match[2] ?? '');
    if (!rawTarget) continue;

    const hasVideoHash = /#video$/i.test(rawTarget);
    const urlWithoutHash = rawTarget.replace(/#.*$/, '');

    // 1. Feishu doc image / video proxy OR raw lark-cli Feishu file URL:
    //    `/api/media/feishu/doc/<token>` or `https://feishu.cn/file/<token>`
    const feishuDocMatch =
      urlWithoutHash.match(/^\/api\/media\/feishu\/doc\/([a-zA-Z0-9_%-]+)$/i) ??
      urlWithoutHash.match(
        /^https?:\/\/(?:[^/\s]+\.)?(?:feishu\.cn|larksuite\.com)\/file\/([a-zA-Z0-9_%-]+)(?:\?.*)?$/i
      );
    if (feishuDocMatch?.[1]) {
      let token = feishuDocMatch[1];
      try {
        token = decodeURIComponent(token);
      } catch {
        // Keep raw token if malformed percent-encoding
      }
      if (!SAFE_TOKEN_RE.test(token)) continue;
      const cacheKey = `fs_doc_${token}`;
      if (seen.has(cacheKey)) continue;
      seen.add(cacheKey);
      refs.push({
        source: 'feishu_doc',
        token,
        kindHint: hasVideoHash || VIDEO_EXT_RE.test(alt) ? 'video' : 'image',
        alt,
        cacheKey
      });
      continue;
    }

    // 2. Feishu whiteboard proxy OR raw Feishu board URL
    const feishuWbMatch =
      urlWithoutHash.match(/^\/api\/media\/feishu\/whiteboard\/([a-zA-Z0-9_%-]+)$/i) ??
      urlWithoutHash.match(
        /^https?:\/\/(?:[^/\s]+\.)?(?:feishu\.cn|larksuite\.com)\/board\/([a-zA-Z0-9_%-]+)(?:\?.*)?$/i
      );
    if (feishuWbMatch?.[1]) {
      let token = feishuWbMatch[1];
      try {
        token = decodeURIComponent(token);
      } catch {
        // Keep raw token
      }
      if (!SAFE_TOKEN_RE.test(token)) continue;
      const cacheKey = `fs_wb_${token}`;
      if (seen.has(cacheKey)) continue;
      seen.add(cacheKey);
      refs.push({
        source: 'feishu_whiteboard',
        token,
        kindHint: 'image',
        alt,
        cacheKey
      });
      continue;
    }

    // 3. Locally stored uploaded media: /api/media/<mediaId>(#video)?
    const localMediaMatch = urlWithoutHash.match(/^\/api\/media\/([a-zA-Z0-9_-]{3,128})$/i);
    if (localMediaMatch?.[1]) {
      const mediaId = localMediaMatch[1];
      const cacheKey = `local:${mediaId}`;
      if (seen.has(cacheKey)) continue;
      seen.add(cacheKey);
      refs.push({
        source: 'local_media',
        mediaId,
        kindHint: hasVideoHash || VIDEO_EXT_RE.test(alt) ? 'video' : 'image',
        alt,
        cacheKey
      });
      continue;
    }

    // 4. Direct public HTTP(S) image / video URLs
    if (/^https?:\/\//i.test(urlWithoutHash)) {
      const isVideo = hasVideoHash || VIDEO_EXT_RE.test(urlWithoutHash) || VIDEO_EXT_RE.test(alt);
      const isImage = !isVideo && (IMAGE_EXT_RE.test(urlWithoutHash) || IMAGE_EXT_RE.test(alt));
      if (!isVideo && !isImage) continue;
      const cacheKey = `remote:${urlWithoutHash}`;
      if (seen.has(cacheKey)) continue;
      seen.add(cacheKey);
      refs.push({
        source: 'remote_url',
        url: urlWithoutHash,
        kindHint: isVideo ? 'video' : 'image',
        alt,
        cacheKey
      });
    }
  }

  return refs;
}

/**
 * Removes noisy internal proxy paths (`/api/media/feishu/...`) from the text modality sent
 * alongside images/videos in fused multimodal embedding, while preserving heading breadcrumbs,
 * body prose, and meaningful media filenames.
 */
export function cleanChunkTextForMultimodal(chunkContent: string): string {
  return chunkContent
    .replace(MARKDOWN_EMBED_RE, (_full, rawAlt: string, rawUrl: string) => {
      const alt = (rawAlt ?? '').trim();
      const target = stripAngleBrackets(rawUrl ?? '');
      const isVideo = /#video$/i.test(target) || VIDEO_EXT_RE.test(alt);
      if (!alt || alt === '文档图片' || alt === '飞书画板') {
        return '';
      }
      return isVideo ? `[视频: ${alt}]` : `[图片: ${alt}]`;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  const runners = Array.from({ length: limit }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
}

export interface PrefetchDocumentMediaResult {
  total: number;
  downloaded: number;
  cached: number;
  skippedOverLimit: number;
  failed: number;
}

/**
 * Step-1 helper: pre-downloads and disk-caches every embedded Feishu image, whiteboard,
 * and video (<= maxVideoBytes, default 200MB) referenced in a document's Markdown so both
 * Step-2 multimodal embedding and Web UI preview hit the local cache immediately.
 */
export async function prefetchDocumentMedia(params: {
  contentMarkdown: string;
  feishuClient?: Pick<FeishuSyncClient, 'downloadDocMedia'>;
  mediaStore?: MediaStore;
  maxVideoBytes?: number;
  concurrency?: number;
  onMediaDelta?: (delta: Partial<PrefetchDocumentMediaResult>) => void;
}): Promise<PrefetchDocumentMediaResult> {
  const {
    contentMarkdown,
    feishuClient,
    mediaStore,
    maxVideoBytes = DOC_MULTIMODAL_MAX_VIDEO_BYTES,
    concurrency = 3,
    onMediaDelta
  } = params;

  const refs = extractChunkMediaRefs(contentMarkdown).filter(
    (ref): ref is Extract<ExtractedDocMediaRef, { source: 'feishu_doc' | 'feishu_whiteboard' }> =>
      ref.source === 'feishu_doc' || ref.source === 'feishu_whiteboard'
  );

  const result: PrefetchDocumentMediaResult = {
    total: refs.length,
    downloaded: 0,
    cached: 0,
    skippedOverLimit: 0,
    failed: 0
  };

  if (refs.length === 0) return result;
  onMediaDelta?.({ total: refs.length });

  if (!mediaStore || !feishuClient) {
    return result;
  }

  await runWithConcurrency(refs, concurrency, async ref => {
    const cacheId = ref.cacheKey;
    const existing = await mediaStore.getById(cacheId);
    if (existing) {
      if (existing.kind === 'video' && existing.sizeBytes > maxVideoBytes) {
        result.skippedOverLimit += 1;
        onMediaDelta?.({ skippedOverLimit: 1 });
      } else {
        result.cached += 1;
        onMediaDelta?.({ cached: 1 });
      }
      return;
    }

    const downloadType = ref.source === 'feishu_whiteboard' ? 'whiteboard' : 'media';
    const downloadMaxBytes =
      ref.source === 'feishu_whiteboard' ? DOC_MULTIMODAL_MAX_IMAGE_BYTES : maxVideoBytes;

    try {
      const downloaded = await feishuClient.downloadDocMedia(ref.token, downloadType, {
        maxBytes: downloadMaxBytes
      });
      const saved = await mediaStore.saveBuffer({
        buffer: downloaded.buffer,
        mediaType: downloaded.contentType,
        filename: ref.alt || downloaded.filename,
        fixedId: cacheId
      });
      if (saved.kind === 'video' && saved.sizeBytes > maxVideoBytes) {
        result.skippedOverLimit += 1;
        onMediaDelta?.({ skippedOverLimit: 1 });
      } else {
        result.downloaded += 1;
        onMediaDelta?.({ downloaded: 1 });
      }
    } catch (err) {
      if ((err as { code?: string })?.code === 'MEDIA_TOO_LARGE') {
        result.skippedOverLimit += 1;
        onMediaDelta?.({ skippedOverLimit: 1 });
      } else {
        result.failed += 1;
        onMediaDelta?.({ failed: 1 });
      }
    }
  });

  return result;
}

export async function embedDocumentChunks(params: {
  chunks: Array<{ content: string }>;
  embedder: EmbeddingAndRerankClient;
  feishuClient?: Pick<FeishuSyncClient, 'downloadDocMedia'>;
  mediaStore?: MediaStore;
  maxVideoBytes?: number;
  maxImagesPerChunk?: number;
  maxVideosPerChunk?: number;
  concurrency?: number;
}): Promise<{ embeddings: number[][]; stats: DocMultimodalEmbedStats }> {
  const {
    chunks,
    embedder,
    feishuClient,
    mediaStore,
    maxVideoBytes = DOC_MULTIMODAL_MAX_VIDEO_BYTES,
    maxImagesPerChunk = 4,
    maxVideosPerChunk = 1,
    concurrency = 2
  } = params;

  const stats: DocMultimodalEmbedStats = {
    totalChunks: chunks.length,
    multimodalChunks: 0,
    textOnlyChunks: chunks.length,
    embeddedImages: 0,
    embeddedVideos: 0,
    skippedVideosOverLimit: 0,
    fallbackChunks: 0
  };

  if (chunks.length === 0) {
    return { embeddings: [], stats };
  }

  // Fast path: non-multimodal embedding model (pure text) -> zero overhead, zero media downloads
  if (!embedder.isMultimodalEmbeddingEnabled()) {
    const embeddings = await embedder.embedBatch(chunks.map(c => c.content));
    return { embeddings, stats };
  }

  const chunkRefs = chunks.map(c => extractChunkMediaRefs(c.content));
  const textOnlyIndices: number[] = [];
  const mediaChunkIndices: number[] = [];

  for (let i = 0; i < chunks.length; i += 1) {
    if (chunkRefs[i]!.length > 0) {
      mediaChunkIndices.push(i);
    } else {
      textOnlyIndices.push(i);
    }
  }

  stats.textOnlyChunks = textOnlyIndices.length;

  const embeddings: Array<number[] | undefined> = new Array(chunks.length);

  // 1. Batch all text-only chunks via standard DashScope multimodal text batch endpoint
  if (textOnlyIndices.length > 0) {
    const textBatch = await embedder.embedBatch(textOnlyIndices.map(i => chunks[i]!.content));
    for (let k = 0; k < textOnlyIndices.length; k += 1) {
      embeddings[textOnlyIndices[k]!] = textBatch[k];
    }
  }

  if (mediaChunkIndices.length === 0) {
    return { embeddings: embeddings as number[][], stats };
  }

  // Per-call dedupe caches so repeated media across chunks are only downloaded & uploaded once
  const resolvedEntryCache = new Map<
    string,
    Promise<{ entry: StoredMediaEntry | null; skippedOverLimit?: boolean }>
  >();
  const uploadedUriCache = new Map<string, Promise<string | null>>();

  const resolveMediaEntry = (
    ref: Exclude<ExtractedDocMediaRef, { source: 'remote_url' }>
  ): Promise<{ entry: StoredMediaEntry | null; skippedOverLimit?: boolean }> => {
    const existing = resolvedEntryCache.get(ref.cacheKey);
    if (existing) return existing;

    const promise = (async (): Promise<{
      entry: StoredMediaEntry | null;
      skippedOverLimit?: boolean;
    }> => {
      if (!mediaStore) return { entry: null };

      if (ref.source === 'local_media') {
        const entry = await mediaStore.getById(ref.mediaId);
        if (!entry) return { entry: null };
        if (entry.kind === 'video' && entry.sizeBytes > maxVideoBytes) {
          return { entry: null, skippedOverLimit: true };
        }
        if (entry.kind === 'image' && entry.sizeBytes > DOC_MULTIMODAL_MAX_IMAGE_BYTES) {
          return { entry: null };
        }
        return { entry };
      }

      // Feishu doc image/video or whiteboard -> reuse exact same cache ID as media-routes.ts
      const cacheId = ref.cacheKey;
      const cached = await mediaStore.getById(cacheId);
      if (cached) {
        if (cached.kind === 'video' && cached.sizeBytes > maxVideoBytes) {
          return { entry: null, skippedOverLimit: true };
        }
        if (cached.kind === 'image' && cached.sizeBytes > DOC_MULTIMODAL_MAX_IMAGE_BYTES) {
          return { entry: null };
        }
        return { entry: cached };
      }

      if (!feishuClient) return { entry: null };

      const downloadType = ref.source === 'feishu_whiteboard' ? 'whiteboard' : 'media';
      const downloadMaxBytes =
        ref.source === 'feishu_whiteboard' ? DOC_MULTIMODAL_MAX_IMAGE_BYTES : maxVideoBytes;

      try {
        const downloaded = await feishuClient.downloadDocMedia(ref.token, downloadType, {
          maxBytes: downloadMaxBytes
        });
        const saved = await mediaStore.saveBuffer({
          buffer: downloaded.buffer,
          mediaType: downloaded.contentType,
          filename: ref.alt || downloaded.filename,
          fixedId: cacheId
        });
        if (saved.kind === 'video' && saved.sizeBytes > maxVideoBytes) {
          return { entry: null, skippedOverLimit: true };
        }
        if (saved.kind === 'image' && saved.sizeBytes > DOC_MULTIMODAL_MAX_IMAGE_BYTES) {
          return { entry: null };
        }
        return { entry: saved };
      } catch (err) {
        if ((err as { code?: string })?.code === 'MEDIA_TOO_LARGE') {
          return { entry: null, skippedOverLimit: true };
        }
        return { entry: null };
      }
    })();

    resolvedEntryCache.set(ref.cacheKey, promise);
    return promise;
  };

  const uploadOnceToTempOss = (
    uploadKey: string,
    payload: { buffer: Buffer; filename: string; mediaType: string }
  ): Promise<string | null> => {
    const existing = uploadedUriCache.get(uploadKey);
    if (existing) return existing;
    const promise = embedder
      .uploadToDashScopeTempOss(payload)
      .catch(() => null);
    uploadedUriCache.set(uploadKey, promise);
    return promise;
  };

  // 2. Process media-bearing chunks with bounded concurrency
  await runWithConcurrency(mediaChunkIndices, concurrency, async chunkIndex => {
    const chunk = chunks[chunkIndex]!;
    const refs = chunkRefs[chunkIndex]!;

    const mediaParts: MultimodalContentPart[] = [];
    let imageCount = 0;
    let videoCount = 0;

    for (const ref of refs) {
      if (ref.source === 'remote_url') {
        if (ref.kindHint === 'video') {
          if (videoCount >= maxVideosPerChunk) continue;
          mediaParts.push({ video: ref.url });
          videoCount += 1;
        } else {
          if (imageCount >= maxImagesPerChunk) continue;
          mediaParts.push({ image: ref.url });
          imageCount += 1;
        }
        continue;
      }

      const { entry, skippedOverLimit } = await resolveMediaEntry(ref);
      if (skippedOverLimit) {
        stats.skippedVideosOverLimit += 1;
        continue;
      }
      if (!entry) continue;

      if (entry.kind === 'image') {
        if (imageCount >= maxImagesPerChunk) continue;
        try {
          const buf = await readFile(entry.filePath);
          if (buf.length === 0) continue;
          if (buf.length <= DASHSCOPE_INLINE_IMAGE_MAX_BYTES) {
            mediaParts.push({
              image: `data:${entry.mediaType};base64,${buf.toString('base64')}`
            });
            imageCount += 1;
          } else {
            const ossUri = await uploadOnceToTempOss(`img:${entry.id}`, {
              buffer: buf,
              filename: entry.filename,
              mediaType: entry.mediaType
            });
            if (ossUri) {
              mediaParts.push({ image: ossUri });
              imageCount += 1;
            } else if (buf.length <= 5 * 1024 * 1024) {
              mediaParts.push({
                image: `data:${entry.mediaType};base64,${buf.toString('base64')}`
              });
              imageCount += 1;
            }
          }
        } catch {
          // Skip broken local file and continue with remaining media/text
        }
        continue;
      }

      // Video entry (within maxVideoBytes, default 200MB)
      if (videoCount >= maxVideosPerChunk) continue;
      if (!mediaStore) continue;

      try {
        const prepared = await mediaStore.prepareVideoForEmbedding(
          entry,
          DASHSCOPE_VIDEO_TARGET_BYTES
        );
        if (prepared.buffer.length === 0) continue;

        // Hard guard: never spend minutes uploading a >48MB video that DashScope (50MB cap) will reject
        if (prepared.buffer.length > DASHSCOPE_MAX_VIDEO_UPLOAD_BYTES) {
          const remainingSlots = Math.max(0, maxImagesPerChunk - imageCount);
          if (remainingSlots > 0) {
            const frames = await mediaStore.extractVideoKeyframes(entry, Math.min(4, remainingSlots));
            if (frames.length > 0) {
              for (const frameUrl of frames) {
                mediaParts.push({ image: frameUrl });
                imageCount += 1;
              }
              continue;
            }
          }
          stats.skippedVideosOverLimit += 1;
          continue;
        }

        const ossUri = await uploadOnceToTempOss(`vid:${entry.id}:${prepared.filename}`, {
          buffer: prepared.buffer,
          filename: prepared.filename,
          mediaType: prepared.mediaType
        });

        if (ossUri) {
          mediaParts.push({ video: ossUri });
          videoCount += 1;
        } else if (prepared.buffer.length <= DASHSCOPE_INLINE_VIDEO_FALLBACK_MAX_BYTES) {
          mediaParts.push({
            video: `data:${prepared.mediaType};base64,${prepared.buffer.toString('base64')}`
          });
          videoCount += 1;
        } else {
          // Fallback to video keyframes as images if temp OSS endpoint is unavailable
          const remainingSlots = Math.max(0, maxImagesPerChunk - imageCount);
          if (remainingSlots > 0) {
            const frames = await mediaStore.extractVideoKeyframes(entry, Math.min(4, remainingSlots));
            for (const frameUrl of frames) {
              mediaParts.push({ image: frameUrl });
              imageCount += 1;
            }
          }
        }
      } catch {
        // Skip failed video prep; chunk still embeds text below
      }
    }

    if (mediaParts.length === 0) {
      embeddings[chunkIndex] = await embedder.embedOne(chunk.content);
      stats.fallbackChunks += 1;
      return;
    }

    const cleanText = cleanChunkTextForMultimodal(chunk.content);
    const contents: MultimodalContentPart[] = cleanText
      ? [{ text: cleanText }, ...mediaParts]
      : mediaParts;

    try {
      embeddings[chunkIndex] = await embedder.embedMultimodal(contents, true);
      stats.multimodalChunks += 1;
      stats.embeddedImages += imageCount;
      stats.embeddedVideos += videoCount;
    } catch {
      // Never fail document sync on an upstream multimodal error; gracefully degrade to text embedding
      embeddings[chunkIndex] = await embedder.embedOne(chunk.content);
      stats.fallbackChunks += 1;
    }
  });

  return { embeddings: embeddings as number[][], stats };
}
