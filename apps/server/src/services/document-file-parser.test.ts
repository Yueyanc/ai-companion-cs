import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createCompanionServer, type CompanionRuntime } from '../app.js';
import type { ServerConfig } from '../config.js';
import { parseUploadedDocumentFile } from './document-file-parser.js';
import { MediaStore } from './media-store.js';

// Minimal valid 1x1 PNG binary
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

/**
 * Builds a spec-compliant ZIP archive (DEFLATE method=8) in memory for testing `.docx` and `.zip` parsing.
 */
function buildTestZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = deflateRawSync(entry.data);

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // DEFLATE
    localHeader.writeUInt32LE(0, 14); // crc32 (unused by reader)
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes + name)
    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(0x0800, 8);
    cdHeader.writeUInt16LE(8, 10);
    cdHeader.writeUInt32LE(0, 16);
    cdHeader.writeUInt32LE(compressed.length, 20);
    cdHeader.writeUInt32LE(entry.data.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt32LE(offset, 42);

    cdParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function createTestConfig(opsDataDir: string): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    webDistDir: null,
    adminUsername: 'admin',
    adminPassword: '',
    sessionSecret: 'test-secret',
    databaseUrl: ':memory:',
    embeddingDimensions: 16,
    llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat' },
    embedding: { baseUrl: '', apiKey: '', model: 'test-emb', dimensions: 16 },
    rerank: { baseUrl: '', apiKey: '', model: 'test-rerank' },
    feishu: { mode: 'disabled', larkCliProfile: '', appId: '', appSecret: '', alertChatId: '' },
    wecom: {
      corpId: '',
      kfSecret: '',
      token: '',
      encodingAesKey: '',
      defaultOpenKfId: 'wk_test',
      defaultServicerUserId: 'servicer_1',
      debounceMs: 0
    },
    langfuse: { publicKey: '', secretKey: '', baseUrl: '' },
    agent: { brandName: '绘唐 / 漫像工坊', customSystemPrompt: '', extraHandoffKeywords: '' },
    build: {
      version: 'v1.8.4-test',
      commitSha: 'test',
      buildDate: '',
      buildType: 'source',
      githubRepo: 'Yueyanc/ai-companion-cs',
      opsDataDir
    }
  };
}

describe('document-file-parser (rich image-bearing documents & multimodal Q&A ingest)', () => {
  const tempDirs: string[] = [];
  const runtimes: CompanionRuntime[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'companion-doc-parser-test-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()?.close();
    }
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('extracts headings, tables, and inline embedded PNG images from Word .docx in reading order', async () => {
    const dir = await makeTempDir();
    const mediaStore = new MediaStore(dir);

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>一、开白操作步骤</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>请先在小程序点击立即推广，参考下图入口：</w:t></w:r>
    </w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <wp:docPr id="1" name="开白入口截图" descr="开白入口截图"/>
            <a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill>
            </pic:pic></a:graphicData></a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>结算周期</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>PineDrama</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>T+3</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/step1.png"/>
</Relationships>`;

    const docxBuf = buildTestZip([
      { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
      { name: 'word/_rels/document.xml.rels', data: Buffer.from(relsXml, 'utf8') },
      { name: 'word/media/step1.png', data: TINY_PNG }
    ]);

    const parsed = await parseUploadedDocumentFile({
      buffer: docxBuf,
      filename: '松果短剧开白教程.docx',
      mediaStore
    });

    expect(parsed.format).toBe('docx');
    expect(parsed.title).toBe('松果短剧开白教程');
    expect(parsed.imageCount).toBe(1);
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]?.url).toMatch(/^\/api\/media\//);
    expect(parsed.markdown).toContain('# 一、开白操作步骤');
    expect(parsed.markdown).toContain(`![开白入口截图](${parsed.attachments[0]!.url})`);
    expect(parsed.markdown).toContain('| PineDrama | T+3 |');

    // Verify reading order: heading before image before table
    const idxHeading = parsed.markdown.indexOf('# 一、开白操作步骤');
    const idxImg = parsed.markdown.indexOf('![开白入口截图]');
    const idxTable = parsed.markdown.indexOf('| PineDrama | T+3 |');
    expect(idxHeading).toBeLessThan(idxImg);
    expect(idxImg).toBeLessThan(idxTable);
  });

  it('cleans up 1x1 banner tables, empty image-grid layout tables, and AlternateContent duplicates in .docx', async () => {
    const dir = await makeTempDir();
    const mediaStore = new MediaStore(dir);

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
            xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
            xmlns:v="urn:schemas-microsoft-com:vml">
  <w:body>
    <w:tbl>
      <w:tr><w:tc><w:p><w:r><w:t>六、网盘项目专项FAQ</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
    <w:p><w:r><w:t>A：格式按下方示例图，不要提取码</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc>
          <w:p>
            <mc:AlternateContent>
              <mc:Choice>
                <w:r><w:drawing><wp:inline><wp:docPr id="1" descr="示例图1"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>
              </mc:Choice>
              <mc:Fallback>
                <w:r><w:pict><v:shape><v:imagedata r:id="rIdImg1"/></v:shape></w:pict></w:r>
              </mc:Fallback>
            </mc:AlternateContent>
          </w:p>
        </w:tc>
        <w:tc>
          <w:p><w:r><w:drawing><wp:inline><wp:docPr id="2" descr="示例图2"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg2"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
        </w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/example1.png"/>
  <Relationship Id="rIdImg2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/example2.png"/>
</Relationships>`;

    const docxBuf = buildTestZip([
      { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
      { name: 'word/_rels/document.xml.rels', data: Buffer.from(relsXml, 'utf8') },
      { name: 'word/media/example1.png', data: TINY_PNG },
      { name: 'word/media/example2.png', data: Buffer.concat([TINY_PNG, Buffer.from('2')]) }
    ]);

    const parsed = await parseUploadedDocumentFile({
      buffer: docxBuf,
      filename: '网盘FAQ.docx',
      mediaStore
    });

    expect(parsed.imageCount).toBe(2);
    expect(parsed.markdown).toContain('六、网盘项目专项FAQ');
    expect(parsed.markdown).not.toContain('| --- |');
    expect(parsed.markdown).not.toContain('|  |  |');
    expect(parsed.markdown.match(/!\[示例图1\]/g)).toHaveLength(1);
    expect(parsed.markdown.match(/!\[示例图2\]/g)).toHaveLength(1);
  });

  it('extracts Markdown + local images from .zip bundles and inline base64 images from Markdown/HTML', async () => {
    const dir = await makeTempDir();
    const mediaStore = new MediaStore(dir);

    const zipBuf = buildTestZip([
      {
        name: '回填教程/操作指南.md',
        data: Buffer.from('# 回填步骤\n\n请看截图：\n\n![回填按钮](./images/回填示意图.png)', 'utf8')
      },
      {
        name: '回填教程/images/回填示意图.png',
        data: TINY_PNG
      }
    ]);

    const zipParsed = await parseUploadedDocumentFile({
      buffer: zipBuf,
      filename: '回填教程.zip',
      mediaStore
    });
    expect(zipParsed.format).toBe('zip');
    expect(zipParsed.imageCount).toBe(1);
    expect(zipParsed.markdown).toContain(`![回填按钮](${zipParsed.attachments[0]!.url})`);

    const b64 = TINY_PNG.toString('base64');
    const htmlInput = `<html><body><h1>违规词提醒</h1><p>禁止夸大收益</p><img alt="红线示例" src="data:image/png;base64,${b64}"/></body></html>`;
    const htmlParsed = await parseUploadedDocumentFile({
      buffer: Buffer.from(htmlInput, 'utf8'),
      filename: '红线说明.html',
      mediaStore
    });
    expect(htmlParsed.format).toBe('html');
    expect(htmlParsed.imageCount).toBe(1);
    expect(htmlParsed.markdown).toContain('# 违规词提醒');
    expect(htmlParsed.markdown).toContain(`![红线示例](${htmlParsed.attachments[0]!.url})`);

    // Reject legacy binary .doc cleanly
    await expect(
      parseUploadedDocumentFile({
        buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x01]),
        filename: '旧教程.doc',
        mediaStore
      })
    ).rejects.toThrow(/\.docx/);
  });

  it('serves POST /api/knowledge/parse-file and supports image-bearing Q&A transcript ingestion', async () => {
    const dir = await makeTempDir();
    const runtime = await createCompanionServer({ config: createTestConfig(dir), logger: false });
    runtimes.push(runtime);

    // 1. Parse a Markdown file with inline base64 image via HTTP binary upload
    const b64 = TINY_PNG.toString('base64');
    const mdContent = [
      '问：怎么找到小程序实名认证入口？',
      '答：在个人主页左上角设置按钮位置即可进入实名认证。',
      '',
      `![实名入口截图](data:image/png;base64,${b64})`
    ].join('\n');

    const parseRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/knowledge/parse-file',
      headers: {
        'content-type': 'application/octet-stream',
        'x-filename': encodeURIComponent('实名教程.md')
      },
      payload: Buffer.from(mdContent, 'utf8')
    });
    expect(parseRes.statusCode).toBe(200);
    const parsedJson = parseRes.json() as {
      parsed: { title: string; imageCount: number; markdown: string; attachments: Array<{ url: string }> };
    };
    expect(parsedJson.parsed.title).toBe('实名教程');
    expect(parsedJson.parsed.imageCount).toBe(1);
    const imgUrl = parsedJson.parsed.attachments[0]!.url;

    // Extracted media URL must be directly fetchable
    const mediaRes = await runtime.app.inject({ method: 'GET', url: imgUrl });
    expect(mediaRes.statusCode).toBe(200);
    expect(mediaRes.headers['content-type']).toContain('image/png');

    // 2. Feed parsed markdown + attachments into POST /api/knowledge/qa/ingest-transcript
    const ingestRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa/ingest-transcript',
      payload: {
        transcript: parsedJson.parsed.markdown,
        attachments: parsedJson.parsed.attachments,
        sourceLabel: '实名认证带图文档',
        scopeTag: '通用'
      }
    });
    expect(ingestRes.statusCode).toBe(200);
    const ingestJson = ingestRes.json() as {
      result: {
        added: number;
        events: Array<{ qaId: string }>;
      };
    };
    expect(ingestJson.result.added).toBe(1);
    const qaListRes = await runtime.app.inject({ method: 'GET', url: '/api/knowledge/qa' });
    expect(qaListRes.statusCode).toBe(200);
    const qaList = (
      qaListRes.json() as {
        items: Array<{
          id: string;
          sourceEvidence: Array<{ attachments?: Array<{ url: string }> }>;
        }>;
      }
    ).items;
    const createdQa = qaList.find(item => item.id === ingestJson.result.events[0]!.qaId);
    const evidenceUrls = (createdQa?.sourceEvidence ?? []).flatMap(ev =>
      (ev.attachments ?? []).map(a => a.url)
    );
    expect(evidenceUrls).toContain(imgUrl);

    // 3. Also verify image-only submission (empty transcript + attachment) passes validation cleanly
    const imageOnlyRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa/ingest-transcript',
      payload: {
        transcript: '',
        attachments: parsedJson.parsed.attachments,
        sourceLabel: '纯截图投喂',
        scopeTag: '通用'
      }
    });
    expect(imageOnlyRes.statusCode).toBe(200);
  });
});
