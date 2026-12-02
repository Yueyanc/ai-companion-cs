import { afterEach, describe, expect, it, vi } from 'vitest';
import { MediaStore } from '../services/media-store.js';
import {
  cleanChunkTextForMultimodal,
  DOC_MULTIMODAL_MAX_VIDEO_BYTES,
  embedDocumentChunks,
  extractChunkMediaRefs,
  prefetchDocumentMedia
} from './doc-multimodal-embedder.js';
import { EmbeddingAndRerankClient } from './embedding-rerank.js';

// Minimal valid PNG header (8-byte magic + padding)
const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);

// Minimal valid MP4 header (`ftypisom`)
const TINY_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00
]);

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('doc-multimodal-embedder', () => {
  it('extracts Feishu images, whiteboards, videos, and local media refs with deduplication', () => {
    const md = [
      '[产品安装手册 > 快速开始]',
      '请先看下面这张图：',
      '![文档图片](/api/media/feishu/doc/UmoBb4PWFolYRZxnbx3c4G73n6b)',
      '![重复图片](/api/media/feishu/doc/UmoBb4PWFolYRZxnbx3c4G73n6b)',
      '![飞书画板](/api/media/feishu/whiteboard/wb_token_999)',
      '![演示视频.mp4](/api/media/feishu/doc/VidToken123456#video)',
      '![上传截图](/api/media/med_local_001)',
      '![飞书原链图](https://feishu.cn/file/O9G6bKKPjo11UVxuPQDcHKgun5k)',
      '![飞书原链画板](https://zcnfltvihhiv.feishu.cn/board/WbRawToken888)'
    ].join('\n');

    const refs = extractChunkMediaRefs(md);
    expect(refs).toHaveLength(6);
    expect(refs[4]).toMatchObject({
      source: 'feishu_doc',
      token: 'O9G6bKKPjo11UVxuPQDcHKgun5k',
      kindHint: 'image',
      cacheKey: 'fs_doc_O9G6bKKPjo11UVxuPQDcHKgun5k'
    });
    expect(refs[5]).toMatchObject({
      source: 'feishu_whiteboard',
      token: 'WbRawToken888',
      kindHint: 'image',
      cacheKey: 'fs_wb_WbRawToken888'
    });
    expect(refs[0]).toMatchObject({
      source: 'feishu_doc',
      token: 'UmoBb4PWFolYRZxnbx3c4G73n6b',
      kindHint: 'image',
      cacheKey: 'fs_doc_UmoBb4PWFolYRZxnbx3c4G73n6b'
    });
    expect(refs[1]).toMatchObject({
      source: 'feishu_whiteboard',
      token: 'wb_token_999',
      kindHint: 'image',
      cacheKey: 'fs_wb_wb_token_999'
    });
    expect(refs[2]).toMatchObject({
      source: 'feishu_doc',
      token: 'VidToken123456',
      kindHint: 'video',
      cacheKey: 'fs_doc_VidToken123456'
    });
    expect(refs[3]).toMatchObject({
      source: 'local_media',
      mediaId: 'med_local_001',
      kindHint: 'image'
    });

    const cleaned = cleanChunkTextForMultimodal(md);
    expect(cleaned).toContain('[产品安装手册 > 快速开始]');
    expect(cleaned).toContain('[视频: 演示视频.mp4]');
    expect(cleaned).not.toContain('/api/media/feishu/doc/');
  });

  it('skips media downloads completely when a pure-text embedding model is configured', async () => {
    const embedder = new EmbeddingAndRerankClient(
      {
        baseUrl: 'https://api.siliconflow.cn/v1',
        apiKey: '',
        model: 'Qwen/Qwen3-Embedding-8B',
        dimensions: 16
      },
      { baseUrl: '', apiKey: '', model: '' }
    );
    const downloadDocMedia = vi.fn();

    const { embeddings, stats } = await embedDocumentChunks({
      chunks: [
        { content: '[手册]\n![文档图片](/api/media/feishu/doc/ImgToken001)' },
        { content: '[手册]\n纯文字段落' }
      ],
      embedder,
      feishuClient: { downloadDocMedia }
    });

    expect(embeddings).toHaveLength(2);
    expect(embeddings[0]).toHaveLength(16);
    expect(downloadDocMedia).not.toHaveBeenCalled();
    expect(stats.multimodalChunks).toBe(0);
  });

  it('embeds Feishu images, whiteboards, and videos via DashScope qwen3-vl-embedding (with temp OSS for video & local cache reuse)', async () => {
    const mediaStore = new MediaStore('pglite://:memory:');
    try {
      const embedder = new EmbeddingAndRerankClient(
        {
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          apiKey: 'sk-dashscope-test',
          model: 'qwen3-vl-embedding',
          dimensions: 4
        },
        { baseUrl: '', apiKey: '', model: '' }
      );

      const downloadDocMedia = vi.fn(async (token: string, type: 'media' | 'whiteboard' = 'media') => {
        if (type === 'whiteboard') {
          return { buffer: TINY_PNG, contentType: 'image/png', filename: `${token}.png` };
        }
        if (token === 'VidToken123') {
          return { buffer: TINY_MP4, contentType: 'video/mp4', filename: 'demo.mp4' };
        }
        return { buffer: TINY_PNG, contentType: 'image/png', filename: `${token}.png` };
      });

      const multimodalCalls: Array<{
        headers: Record<string, string>;
        body: Record<string, unknown>;
      }> = [];
      let policyCalls = 0;
      let ossUploadCalls = 0;

      globalThis.fetch = vi.fn(async (input, init) => {
        const url = String(input);
        if (url.includes('/api/v1/uploads?action=getPolicy')) {
          policyCalls += 1;
          return new Response(
            JSON.stringify({
              data: {
                upload_host: 'https://dashscope-temp.oss-cn-beijing.aliyuncs.com',
                upload_dir: 'dashscope-instant/test/2026-12-02',
                oss_access_key_id: 'LTAI_TEST',
                policy: 'eyJ0ZXN0IjoxfQ==',
                signature: 'sig_test',
                x_oss_object_acl: 'private',
                x_oss_forbid_overwrite: 'true'
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        if (url === 'https://dashscope-temp.oss-cn-beijing.aliyuncs.com') {
          ossUploadCalls += 1;
          return new Response('', { status: 200 });
        }

        if (url.includes('/services/embeddings/multimodal-embedding/multimodal-embedding')) {
          const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          const headers = (init?.headers ?? {}) as Record<string, string>;
          multimodalCalls.push({ headers, body: parsedBody });
          const inputContents = ((parsedBody.input as Record<string, unknown>)?.contents ??
            []) as unknown[];
          const params = (parsedBody.parameters ?? {}) as Record<string, unknown>;
          const count = params.enable_fusion ? 1 : inputContents.length;
          return new Response(
            JSON.stringify({
              output: {
                embeddings: Array.from({ length: count }, (_, idx) => ({
                  index: idx,
                  embedding: [0.5, 0.5, 0.5, 0.5]
                }))
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch;

      const chunks = [
        { content: '[指南 > 简介]\n这是一段纯文本说明。' },
        {
          content:
            '[指南 > 架构图]\n查看流程图：\n![文档图片](/api/media/feishu/doc/ImgToken001)\n![飞书画板](/api/media/feishu/whiteboard/WbToken002)'
        },
        {
          content: '[指南 > 实操演示]\n跟着视频操作：\n![安装演示.mp4](/api/media/feishu/doc/VidToken123#video)'
        }
      ];

      const { embeddings, stats } = await embedDocumentChunks({
        chunks,
        embedder,
        feishuClient: { downloadDocMedia },
        mediaStore
      });

      expect(embeddings).toHaveLength(3);
      expect(stats.textOnlyChunks).toBe(1);
      expect(stats.multimodalChunks).toBe(2);
      expect(stats.embeddedImages).toBe(2);
      expect(stats.embeddedVideos).toBe(1);
      expect(stats.fallbackChunks).toBe(0);
      expect(downloadDocMedia).toHaveBeenCalledTimes(3);
      expect(downloadDocMedia).toHaveBeenCalledWith('VidToken123', 'media', {
        maxBytes: DOC_MULTIMODAL_MAX_VIDEO_BYTES
      });

      // Video chunk must use DashScope temporary OSS + X-DashScope-OssResourceResolve header
      expect(policyCalls).toBe(1);
      expect(ossUploadCalls).toBe(1);
      const videoCall = multimodalCalls.find(c =>
        JSON.stringify(c.body).includes('oss://dashscope-instant/test/2026-12-02/')
      );
      expect(videoCall).toBeDefined();
      expect(videoCall?.headers['X-DashScope-OssResourceResolve']).toBe('enable');
      expect((videoCall?.body.parameters as Record<string, unknown>)?.enable_fusion).toBe(true);

      // Image + whiteboard chunk must send inline base64 data URLs with fusion enabled
      const imageCall = multimodalCalls.find(c =>
        JSON.stringify(c.body).includes('data:image/png;base64,')
      );
      expect(imageCall).toBeDefined();
      const imageContents = (imageCall?.body.input as { contents: Array<Record<string, string>> })
        .contents;
      expect(imageContents.filter(p => Boolean(p.image))).toHaveLength(2);
      expect(imageContents[0]?.text).toContain('[指南 > 架构图]');

      // Re-embedding the same chunks reuses MediaStore cache with ZERO redundant Feishu downloads
      downloadDocMedia.mockClear();
      const secondRun = await embedDocumentChunks({
        chunks,
        embedder,
        feishuClient: { downloadDocMedia },
        mediaStore
      });
      expect(secondRun.embeddings).toHaveLength(3);
      expect(downloadDocMedia).not.toHaveBeenCalled();
    } finally {
      await mediaStore.close();
    }
  });

  it('skips videos exceeding maxVideoBytes (200MB limit) and falls back cleanly to text embedding', async () => {
    const mediaStore = new MediaStore('pglite://:memory:');
    try {
      const embedder = new EmbeddingAndRerankClient(
        {
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          apiKey: 'sk-dashscope-test',
          model: 'qwen3-vl-embedding',
          dimensions: 4
        },
        { baseUrl: '', apiKey: '', model: '' }
      );

      const downloadDocMedia = vi.fn(async () => {
        const err = new Error('飞书素材体积超过 200MB 限制，已跳过下载') as Error & { code: string };
        err.code = 'MEDIA_TOO_LARGE';
        throw err;
      });

      globalThis.fetch = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            output: { embeddings: [{ index: 0, embedding: [0.5, 0.5, 0.5, 0.5] }] }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const { embeddings, stats } = await embedDocumentChunks({
        chunks: [
          { content: '[培训录像]\n![超大录像.mp4](/api/media/feishu/doc/HugeVideo999#video)' }
        ],
        embedder,
        feishuClient: { downloadDocMedia },
        mediaStore
      });

      expect(embeddings).toHaveLength(1);
      expect(embeddings[0]).toHaveLength(4);
      expect(stats.skippedVideosOverLimit).toBe(1);
      expect(stats.embeddedVideos).toBe(0);
      expect(stats.fallbackChunks).toBe(1);
    } finally {
      await mediaStore.close();
    }
  });

  it('prefetchDocumentMedia downloads and caches images, whiteboards, and videos in Step 1 with 200MB cap', async () => {
    const mediaStore = new MediaStore('pglite://:memory:');
    try {
      const downloadDocMedia = vi.fn(async (token: string) => {
        if (token === 'HugeVid') {
          const err = new Error('over 200MB') as Error & { code: string };
          err.code = 'MEDIA_TOO_LARGE';
          throw err;
        }
        if (token === 'OkVid') {
          return { buffer: TINY_MP4, contentType: 'video/mp4', filename: 'ok.mp4' };
        }
        return { buffer: TINY_PNG, contentType: 'image/png', filename: `${token}.png` };
      });

      const md = [
        '![文档图片](/api/media/feishu/doc/ImgA)',
        '![飞书画板](/api/media/feishu/whiteboard/WbA)',
        '![演示.mp4](/api/media/feishu/doc/OkVid#video)',
        '![超大.mp4](/api/media/feishu/doc/HugeVid#video)'
      ].join('\n');

      const first = await prefetchDocumentMedia({
        contentMarkdown: md,
        feishuClient: { downloadDocMedia },
        mediaStore
      });
      expect(first).toEqual({
        total: 4,
        downloaded: 3,
        cached: 0,
        skippedOverLimit: 1,
        failed: 0
      });

      downloadDocMedia.mockClear();
      const second = await prefetchDocumentMedia({
        contentMarkdown: md,
        feishuClient: { downloadDocMedia },
        mediaStore
      });
      expect(second).toEqual({
        total: 4,
        downloaded: 0,
        cached: 3,
        skippedOverLimit: 1,
        failed: 0
      });
      // Only the previously skipped oversized video attempted re-check; cached 3 items hit disk!
      expect(downloadDocMedia).toHaveBeenCalledTimes(1);
    } finally {
      await mediaStore.close();
    }
  });
});
