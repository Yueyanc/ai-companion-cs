import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, posix } from 'node:path';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import type { MessageAttachment, ParsedDocumentFileResult } from '@companion/protocol';
import type { MediaStore } from './media-store.js';

const execFileAsync = promisify(execFile);

export const MAX_DOCUMENT_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 120 * 1024 * 1024;
const MAX_EXTRACTED_IMAGES = 60;
const MAX_SCANNED_PDF_PAGES = 12;
const MIN_PDF_IMAGE_BYTES = 2048;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp'
};

const UNSUPPORTED_VECTOR_EXTS = new Set(['.emf', '.wmf', '.svg', '.tif', '.tiff']);

interface OrderedXmlNode {
  [key: string]: unknown;
  ':@'?: Record<string, unknown>;
}

const xmlOrderedParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: false,
  parseTagValue: false
});

function inferImageMimeFromPath(filePath: string): string | null {
  const ext = extname(filePath).toLowerCase();
  return IMAGE_MIME_BY_EXT[ext] ?? null;
}

function cleanDocTitleFromFilename(filename: string): string {
  const base = basename(filename.trim() || '导入文档');
  const stripped = base.replace(/\.[^.]{1,12}$/, '').trim();
  return stripped || '导入文档';
}

function normalizeZipPath(rawPath: string): string {
  const replaced = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return posix.normalize(replaced);
}

/**
 * Pure-Node ZIP archive extractor supporting STORED (0) and DEFLATE (8) entries
 * with strict zip-bomb and path-traversal guards.
 */
export function extractZipEntries(buffer: Buffer): Map<string, Buffer> {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from end
  const minEocdOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocdOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('压缩包/Word 文件格式已损坏（未找到 ZIP 目录尾）');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`文件内部包含超过 ${MAX_ZIP_ENTRIES} 个条目，暂不支持解析`);
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new Error('压缩包/Word 文件目录索引越界，请确认文件完整');
  }

  const entries = new Map<string, Buffer>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > buffer.length) break;
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('压缩包/Word 文件目录项签名异常');
    }

    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!rawName || rawName.endsWith('/')) continue;
    if (rawName.startsWith('__MACOSX/') || rawName.includes('/._')) continue;

    const safeName = normalizeZipPath(rawName);
    if (!safeName || safeName.startsWith('..') || safeName.startsWith('/')) continue;

    if (uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`文件内单个资源「${basename(safeName)}」超过 25MB 限制`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
      throw new Error('解压后的内容总大小超过 120MB 限制，请拆分文档后导入');
    }

    if (localHeaderOffset + 30 > buffer.length) continue;
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) continue;

    const compressed = buffer.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (compressionMethod === 0) {
      content = Buffer.from(compressed);
    } else if (compressionMethod === 8) {
      content = inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
    } else {
      continue;
    }

    entries.set(safeName, content);
  }

  return entries;
}

function getNodeTag(node: OrderedXmlNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ':@') return key;
  }
  return null;
}

function getNodeChildren(node: OrderedXmlNode, tag: string): OrderedXmlNode[] {
  const val = node[tag];
  return Array.isArray(val) ? (val as OrderedXmlNode[]) : [];
}

function getNodeAttr(node: OrderedXmlNode, attrName: string): string | null {
  const attrs = node[':@'];
  if (!attrs || typeof attrs !== 'object') return null;
  const val = attrs[`@_${attrName}`];
  return val !== undefined && val !== null ? String(val) : null;
}

function parseDocxRels(xmlText: string): Map<string, string> {
  const map = new Map<string, string>();
  const parsed = xmlOrderedParser.parse(xmlText) as OrderedXmlNode[];
  const walk = (nodes: OrderedXmlNode[]) => {
    for (const node of nodes) {
      const tag = getNodeTag(node);
      if (!tag) continue;
      if (tag === 'Relationship') {
        const id = getNodeAttr(node, 'Id');
        const target = getNodeAttr(node, 'Target');
        const targetMode = getNodeAttr(node, 'TargetMode');
        if (id && target && targetMode?.toLowerCase() !== 'external') {
          const resolved = target.startsWith('/')
            ? normalizeZipPath(target)
            : normalizeZipPath(posix.join('word', target));
          map.set(id, resolved);
        }
      }
      walk(getNodeChildren(node, tag));
    }
  };
  walk(parsed);
  return map;
}

function inferHeadingLevelFromName(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const en = s.match(/^heading\s*([1-6])$/i);
  if (en?.[1]) return Math.min(4, Number(en[1]));
  const zh = s.match(/^标题\s*([1-6])$/);
  if (zh?.[1]) return Math.min(4, Number(zh[1]));
  if (/^[1-4]$/.test(s)) return Number(s);
  return null;
}

function parseDocxHeadingStyles(stylesXml: string): Map<string, number> {
  const map = new Map<string, number>();
  try {
    const parsed = xmlOrderedParser.parse(stylesXml) as OrderedXmlNode[];
    const walk = (nodes: OrderedXmlNode[]) => {
      for (const node of nodes) {
        const tag = getNodeTag(node);
        if (!tag) continue;
        if (tag === 'w:style') {
          const styleId = getNodeAttr(node, 'w:styleId');
          if (styleId) {
            let level = inferHeadingLevelFromName(styleId);
            const children = getNodeChildren(node, tag);
            for (const ch of children) {
              const chTag = getNodeTag(ch);
              if (chTag === 'w:name') {
                const nameVal = getNodeAttr(ch, 'w:val') ?? '';
                level = level ?? inferHeadingLevelFromName(nameVal);
              } else if (chTag === 'w:pPr') {
                for (const pChild of getNodeChildren(ch, chTag)) {
                  if (getNodeTag(pChild) === 'w:outlineLvl') {
                    const lvl = Number(getNodeAttr(pChild, 'w:val'));
                    if (Number.isInteger(lvl) && lvl >= 0 && lvl <= 3) {
                      level = lvl + 1;
                    }
                  }
                }
              }
            }
            if (level) map.set(styleId, level);
          }
        } else {
          walk(getNodeChildren(node, tag));
        }
      }
    };
    walk(parsed);
  } catch {
    // Non-fatal: fallback to inline styleId matching
  }
  return map;
}

/**
 * Parses a Word `.docx` buffer into clean Markdown while preserving headings, tables,
 * and EVERY embedded raster image in its exact inline reading order.
 */
async function parseDocxBuffer(params: {
  buffer: Buffer;
  filename: string;
  mediaStore: MediaStore;
}): Promise<ParsedDocumentFileResult> {
  const entries = extractZipEntries(params.buffer);
  const lowerEntryMap = new Map<string, Buffer>();
  for (const [key, val] of entries.entries()) {
    lowerEntryMap.set(key.toLowerCase(), val);
  }
  const getEntry = (path: string): Buffer | undefined =>
    entries.get(path) ?? lowerEntryMap.get(path.toLowerCase());

  const docXmlBuf = getEntry('word/document.xml');
  if (!docXmlBuf) {
    throw new Error('无效的 Word (.docx) 文件：缺少 word/document.xml 正文');
  }

  const relsBuf = getEntry('word/_rels/document.xml.rels');
  const relsMap = relsBuf ? parseDocxRels(relsBuf.toString('utf8')) : new Map<string, string>();
  const stylesBuf = getEntry('word/styles.xml');
  const headingStyleMap = stylesBuf
    ? parseDocxHeadingStyles(stylesBuf.toString('utf8'))
    : new Map<string, number>();

  const warnings: string[] = [];
  const attachments: MessageAttachment[] = [];
  const savedByZipPath = new Map<string, MessageAttachment>();
  let skippedVectorCount = 0;
  let skippedLimitCount = 0;

  const saveZipImage = async (zipPath: string, altHint?: string): Promise<MessageAttachment | null> => {
    const cacheKey = zipPath.toLowerCase();
    const existing = savedByZipPath.get(cacheKey);
    if (existing) return existing;

    const ext = extname(zipPath).toLowerCase();
    if (UNSUPPORTED_VECTOR_EXTS.has(ext)) {
      skippedVectorCount += 1;
      return null;
    }
    const mime = inferImageMimeFromPath(zipPath);
    if (!mime) return null;

    if (attachments.length >= MAX_EXTRACTED_IMAGES) {
      skippedLimitCount += 1;
      return null;
    }

    const imgBuf = getEntry(zipPath);
    if (!imgBuf || imgBuf.length === 0) return null;

    const cleanName = (altHint?.trim() || basename(zipPath)).replace(/[\r\n]+/g, ' ').slice(0, 80);
    const saved = await params.mediaStore.saveBuffer({
      buffer: imgBuf,
      mediaType: mime,
      filename: cleanName.includes('.') ? cleanName : `${cleanName}${ext || '.png'}`
    });
    const att = params.mediaStore.toAttachment(saved);
    savedByZipPath.set(cacheKey, att);
    attachments.push(att);
    return att;
  };

  interface ParagraphParseResult {
    headingLevel: number | null;
    isListItem: boolean;
    text: string;
    images: Array<{ alt: string; url: string }>;
  }

  const extractParagraph = async (pNode: OrderedXmlNode): Promise<ParagraphParseResult> => {
    let headingLevel: number | null = null;
    let isListItem = false;
    const textParts: string[] = [];
    const images: Array<{ alt: string; url: string }> = [];
    const seenImageUrls = new Set<string>();
    let currentAlt = '';

    const pushUniqueImage = (alt: string, url: string) => {
      if (seenImageUrls.has(url)) return;
      seenImageUrls.add(url);
      images.push({ alt, url });
    };

    const walk = async (nodes: OrderedXmlNode[]) => {
      for (const node of nodes) {
        const tag = getNodeTag(node);
        if (!tag) continue;

        if (tag === '#text') {
          textParts.push(String(node['#text'] ?? ''));
          continue;
        }

        // Prefer <mc:Choice> over <mc:Fallback> so Word AlternateContent images are not emitted twice
        if (tag === 'mc:AlternateContent') {
          const children = getNodeChildren(node, tag);
          const choices = children.filter(c => getNodeTag(c) === 'mc:Choice');
          if (choices.length > 0) {
            await walk(choices);
          } else {
            await walk(children);
          }
          continue;
        }

        if (tag === 'w:pPr') {
          for (const ch of getNodeChildren(node, tag)) {
            const chTag = getNodeTag(ch);
            if (chTag === 'w:pStyle') {
              const val = getNodeAttr(ch, 'w:val') ?? '';
              headingLevel = headingStyleMap.get(val) ?? inferHeadingLevelFromName(val);
            } else if (chTag === 'w:outlineLvl') {
              const lvl = Number(getNodeAttr(ch, 'w:val'));
              if (Number.isInteger(lvl) && lvl >= 0 && lvl <= 3) {
                headingLevel = lvl + 1;
              }
            } else if (chTag === 'w:numPr') {
              isListItem = true;
            }
          }
          continue;
        }

        if (tag === 'w:tab') {
          textParts.push(' ');
          continue;
        }
        if (tag === 'w:br' || tag === 'w:cr') {
          textParts.push('\n');
          continue;
        }
        if (tag === 'wp:docPr') {
          const descr = getNodeAttr(node, 'descr')?.trim() || getNodeAttr(node, 'name')?.trim() || '';
          if (descr && !/^picture\s*\d+$/i.test(descr) && !/^图片\s*\d+$/.test(descr)) {
            currentAlt = descr;
          }
          continue;
        }
        if (tag === 'a:blip') {
          const rId = getNodeAttr(node, 'r:embed') || getNodeAttr(node, 'r:link');
          if (rId) {
            const zipPath = relsMap.get(rId);
            if (zipPath) {
              const att = await saveZipImage(zipPath, currentAlt || undefined);
              if (att) {
                const alt = (currentAlt || '文档图片').replace(/[[\]()\r\n]+/g, ' ').trim();
                pushUniqueImage(alt || '文档图片', att.url);
              }
            }
          }
          currentAlt = '';
          continue;
        }
        if (tag === 'v:imagedata') {
          const rId = getNodeAttr(node, 'r:id') || getNodeAttr(node, 'o:relid');
          if (rId) {
            const zipPath = relsMap.get(rId);
            if (zipPath) {
              const att = await saveZipImage(zipPath);
              if (att) {
                pushUniqueImage('文档图片', att.url);
              }
            }
          }
          continue;
        }

        await walk(getNodeChildren(node, tag));
      }
    };

    await walk(getNodeChildren(pNode, 'w:p'));
    return {
      headingLevel,
      isListItem,
      text: textParts.join('').replace(/[ \t]+\n/g, '\n').trim(),
      images
    };
  };

  const extractTable = async (tblNode: OrderedXmlNode): Promise<string> => {
    const rows: string[][] = [];
    const tableImages: Array<{ alt: string; url: string }> = [];
    const seenTableImgUrls = new Set<string>();

    const collectCellNodes = async (
      nodes: OrderedXmlNode[],
      cellTexts: string[]
    ): Promise<void> => {
      for (const n of nodes) {
        const t = getNodeTag(n);
        if (t === 'w:p') {
          const parsedP = await extractParagraph(n);
          if (parsedP.text) cellTexts.push(parsedP.text.replace(/\n+/g, ' '));
          for (const img of parsedP.images) {
            if (!seenTableImgUrls.has(img.url)) {
              seenTableImgUrls.add(img.url);
              tableImages.push(img);
            }
          }
        } else if (t === 'w:tbl') {
          const nested = await extractTable(n);
          if (nested) cellTexts.push(nested.replace(/\n+/g, ' '));
        } else if (t === 'w:sdt' || t === 'w:sdtContent') {
          await collectCellNodes(getNodeChildren(n, t), cellTexts);
        }
      }
    };

    for (const child of getNodeChildren(tblNode, 'w:tbl')) {
      if (getNodeTag(child) !== 'w:tr') continue;
      const cells: string[] = [];
      for (const tc of getNodeChildren(child, 'w:tr')) {
        if (getNodeTag(tc) !== 'w:tc') continue;
        const cellTexts: string[] = [];
        await collectCellNodes(getNodeChildren(tc, 'w:tc'), cellTexts);
        cells.push(cellTexts.join(' ').replace(/\|/g, '\\|').trim());
      }
      if (cells.length > 0) rows.push(cells);
    }

    // Filter out completely empty layout rows (e.g. side-by-side image grid tables in Word/Feishu exports)
    const nonEmptyRows = rows.filter(r => r.some(cell => cell.trim().length > 0));
    const blocks: string[] = [];

    if (nonEmptyRows.length === 1 && nonEmptyRows[0]!.filter(Boolean).length === 1) {
      // Single-cell callout / section banner table (common in Feishu/WPS `.docx` exports)
      const singleText = nonEmptyRows[0]!.find(Boolean)!.replace(/\\\|/g, '|').trim();
      if (singleText) blocks.push(singleText);
    } else if (nonEmptyRows.length > 0) {
      const colCount = Math.max(...nonEmptyRows.map(r => r.length));
      const padRow = (r: string[]) =>
        `| ${Array.from({ length: colCount }, (_, i) => r[i] ?? '').join(' | ')} |`;
      blocks.push(padRow(nonEmptyRows[0]!));
      blocks.push(`| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`);
      for (let i = 1; i < nonEmptyRows.length; i += 1) {
        blocks.push(padRow(nonEmptyRows[i]!));
      }
    }

    for (const img of tableImages) {
      blocks.push(`![${img.alt}](${img.url})`);
    }
    return blocks.join('\n\n').trim();
  };

  const parsedDoc = xmlOrderedParser.parse(docXmlBuf.toString('utf8')) as OrderedXmlNode[];
  let bodyChildren: OrderedXmlNode[] = [];
  for (const root of parsedDoc) {
    if (getNodeTag(root) === 'w:document') {
      for (const ch of getNodeChildren(root, 'w:document')) {
        if (getNodeTag(ch) === 'w:body') {
          bodyChildren = getNodeChildren(ch, 'w:body');
        }
      }
    }
  }

  const mdBlocks: string[] = [];
  const walkBodyBlocks = async (nodes: OrderedXmlNode[]): Promise<void> => {
    for (const block of nodes) {
      const tag = getNodeTag(block);
      if (tag === 'w:p') {
        const p = await extractParagraph(block);
        if (p.text) {
          if (p.headingLevel) {
            mdBlocks.push(`${'#'.repeat(p.headingLevel)} ${p.text}`);
          } else if (p.isListItem && !/^[-*•\d]/.test(p.text)) {
            mdBlocks.push(`- ${p.text}`);
          } else {
            mdBlocks.push(p.text);
          }
        }
        for (const img of p.images) {
          mdBlocks.push(`![${img.alt}](${img.url})`);
        }
      } else if (tag === 'w:tbl') {
        const tblMd = await extractTable(block);
        if (tblMd) mdBlocks.push(tblMd);
      } else if (tag === 'w:sdt' || tag === 'w:sdtContent') {
        await walkBodyBlocks(getNodeChildren(block, tag));
      }
    }
  };
  await walkBodyBlocks(bodyChildren);

  if (skippedVectorCount > 0) {
    warnings.push(`已跳过 ${skippedVectorCount} 张旧版矢量图（EMF/WMF/TIFF），其余常规图片已全部提取`);
  }
  if (skippedLimitCount > 0) {
    warnings.push(`文档图片超过单次上限（${MAX_EXTRACTED_IMAGES} 张），已保留前 ${MAX_EXTRACTED_IMAGES} 张`);
  }

  return {
    title: cleanDocTitleFromFilename(params.filename),
    format: 'docx',
    markdown: mdBlocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim(),
    attachments,
    imageCount: attachments.length,
    warnings
  };
}

/**
 * Replaces inline base64 data-URI images inside Markdown/HTML text with stored `/api/media/<id>` links.
 */
async function extractBase64ImagesFromMarkdown(
  rawMarkdown: string,
  mediaStore: MediaStore
): Promise<{
  markdown: string;
  attachments: MessageAttachment[];
  warnings: string[];
}> {
  const attachments: MessageAttachment[] = [];
  const warnings: string[] = [];
  const byHash = new Map<string, MessageAttachment>();

  const saveDataUri = async (dataUri: string, alt: string): Promise<MessageAttachment | null> => {
    const match = dataUri.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match?.[1] || !match[2]) return null;
    const mime = match[1].toLowerCase();
    const rawBuf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (rawBuf.length === 0) return null;

    const hash = createHash('sha256').update(rawBuf).digest('hex');
    const existing = byHash.get(hash);
    if (existing) return existing;

    if (attachments.length >= MAX_EXTRACTED_IMAGES) {
      return null;
    }

    const ext = mime.includes('png')
      ? '.png'
      : mime.includes('webp')
        ? '.webp'
        : mime.includes('gif')
          ? '.gif'
          : '.jpg';
    const cleanAlt = alt.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || `image_${attachments.length + 1}`;
    const entry = await mediaStore.saveBuffer({
      buffer: rawBuf,
      mediaType: mime,
      filename: `${cleanAlt}${ext}`
    });
    const att = mediaStore.toAttachment(entry);
    byHash.set(hash, att);
    attachments.push(att);
    return att;
  };

  // Match Markdown syntax `![alt](data:image/...)` and HTML `<img ... src="data:image/...">`
  const mdRegex = /!\[([^\]]*)\]\((data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+)\)/gi;
  let out = '';
  let lastIdx = 0;
  let truncatedCount = 0;

  for (const m of rawMarkdown.matchAll(mdRegex)) {
    const start = m.index ?? 0;
    out += rawMarkdown.slice(lastIdx, start);
    lastIdx = start + m[0].length;
    const alt = (m[1] ?? '').trim() || '文档图片';
    const att = await saveDataUri(m[2] ?? '', alt);
    if (att) {
      out += `![${alt}](${att.url})`;
    } else {
      truncatedCount += 1;
    }
  }
  out += rawMarkdown.slice(lastIdx);

  const htmlImgRegex = /<img\b[^>]*\bsrc=["'](data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+)["'][^>]*>/gi;
  let finalOut = '';
  lastIdx = 0;
  for (const m of out.matchAll(htmlImgRegex)) {
    const start = m.index ?? 0;
    finalOut += out.slice(lastIdx, start);
    lastIdx = start + m[0].length;
    const altMatch = m[0].match(/\balt=["']([^"']*)["']/i);
    const alt = (altMatch?.[1] ?? '').trim() || '文档图片';
    const att = await saveDataUri(m[1] ?? '', alt);
    if (att) {
      finalOut += `\n\n![${alt}](${att.url})\n\n`;
    } else {
      truncatedCount += 1;
    }
  }
  finalOut += out.slice(lastIdx);

  if (truncatedCount > 0) {
    warnings.push(`内嵌图片超出 ${MAX_EXTRACTED_IMAGES} 张上限，已提取前 ${MAX_EXTRACTED_IMAGES} 张`);
  }

  return {
    markdown: finalOut.replace(/\n{3,}/g, '\n\n').trim(),
    attachments,
    warnings
  };
}

function htmlToMarkdown(rawHtml: string): string {
  let s = rawHtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Preserve <img> tags as Markdown links (base64 extraction runs right after)
  s = s.replace(/<img\b([^>]*)>/gi, (_m, attrs: string) => {
    const src = attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1]?.trim();
    if (!src) return '';
    const alt = attrs.match(/\balt=["']([^"']*)["']/i)?.[1]?.trim() || '文档图片';
    return `\n\n![${alt}](${src})\n\n`;
  });

  s = s
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, '\n\n# $1\n\n')
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, '\n\n## $1\n\n')
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, '\n\n### $1\n\n')
    .replace(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi, '\n\n#### $1\n\n')
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|tr|blockquote)>/gi, '\n\n')
    .replace(/<\/(?:td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, '');

  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Parses a `.zip` bundle (such as Notion / Yuque / Feishu / Typora Markdown export with local images).
 */
async function parseMarkdownZipBuffer(params: {
  buffer: Buffer;
  filename: string;
  mediaStore: MediaStore;
}): Promise<ParsedDocumentFileResult> {
  const entries = extractZipEntries(params.buffer);
  const warnings: string[] = [];
  const attachments: MessageAttachment[] = [];

  // Prefer .md, then .html/.htm, then .txt
  const textCandidates = [...entries.keys()].filter(name =>
    /\.(?:md|markdown|html?|txt)$/i.test(name)
  );
  textCandidates.sort((a, b) => {
    const score = (n: string) =>
      /\.md$/i.test(n) ? 0 : /\.html?$/i.test(n) ? 1 : 2;
    return score(a) - score(b) || a.length - b.length;
  });

  const primaryPath = textCandidates[0];
  const imageByPath = new Map<string, string>();
  const imageByLowerPath = new Map<string, string>();
  const imageByBase = new Map<string, string>();

  for (const name of entries.keys()) {
    if (!inferImageMimeFromPath(name)) continue;
    imageByPath.set(name, name);
    imageByLowerPath.set(name.toLowerCase(), name);
    imageByBase.set(basename(name).toLowerCase(), name);
  }

  const savedByZipPath = new Map<string, MessageAttachment>();
  const saveZipImg = async (zipPath: string): Promise<MessageAttachment | null> => {
    const existing = savedByZipPath.get(zipPath);
    if (existing) return existing;
    if (attachments.length >= MAX_EXTRACTED_IMAGES) return null;
    const mime = inferImageMimeFromPath(zipPath);
    const buf = entries.get(zipPath);
    if (!mime || !buf || buf.length === 0) return null;
    const entry = await params.mediaStore.saveBuffer({
      buffer: buf,
      mediaType: mime,
      filename: basename(zipPath)
    });
    const att = params.mediaStore.toAttachment(entry);
    savedByZipPath.set(zipPath, att);
    attachments.push(att);
    return att;
  };

  if (!primaryPath) {
    // Image-only zip archive
    const mdLines: string[] = [];
    for (const imgPath of [...imageByPath.keys()].sort()) {
      const att = await saveZipImg(imgPath);
      if (att) mdLines.push(`![${basename(imgPath)}](${att.url})`);
    }
    if (mdLines.length === 0) {
      throw new Error('压缩包中未找到可识别的 Markdown/HTML/文本或图片文件');
    }
    return {
      title: cleanDocTitleFromFilename(params.filename),
      format: 'zip',
      markdown: mdLines.join('\n\n'),
      attachments,
      imageCount: attachments.length,
      warnings
    };
  }

  const baseDir = dirname(primaryPath) === '.' ? '' : dirname(primaryPath);
  let rawText = entries.get(primaryPath)!.toString('utf8').replace(/^\uFEFF/, '');
  if (/\.html?$/i.test(primaryPath)) {
    rawText = htmlToMarkdown(rawText);
  }

  // Rewrite relative image paths inside the markdown to stored `/api/media/<id>`
  const resolveImageRef = (rawTarget: string): string | null => {
    let target = rawTarget.trim();
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim();
    if (/^(?:https?:|data:|\/api\/media\/)/i.test(target)) return null;
    target = target.replace(/[?#].*$/, '');
    try {
      target = decodeURIComponent(target);
    } catch {
      // keep raw
    }
    const joined = normalizeZipPath(baseDir ? posix.join(baseDir, target) : target);
    return (
      imageByPath.get(joined) ??
      imageByLowerPath.get(joined.toLowerCase()) ??
      imageByLowerPath.get(normalizeZipPath(target).toLowerCase()) ??
      imageByBase.get(basename(target).toLowerCase()) ??
      null
    );
  };

  const imgRe = /!\[([^\]]*)\]\((<[^>]+>|[^)\s]+)\)/g;
  let rewritten = '';
  let lastIdx = 0;
  for (const m of rawText.matchAll(imgRe)) {
    const start = m.index ?? 0;
    rewritten += rawText.slice(lastIdx, start);
    lastIdx = start + m[0].length;
    const alt = (m[1] ?? '').trim() || '文档图片';
    const zipMatch = resolveImageRef(m[2] ?? '');
    if (zipMatch) {
      const att = await saveZipImg(zipMatch);
      if (att) {
        rewritten += `![${alt}](${att.url})`;
        continue;
      }
    }
    rewritten += m[0];
  }
  rewritten += rawText.slice(lastIdx);

  const base64Res = await extractBase64ImagesFromMarkdown(rewritten, params.mediaStore);
  attachments.push(...base64Res.attachments);
  warnings.push(...base64Res.warnings);

  return {
    title: cleanDocTitleFromFilename(primaryPath),
    format: 'zip',
    markdown: base64Res.markdown,
    attachments,
    imageCount: attachments.length,
    warnings
  };
}

/**
 * Parses a `.pdf` buffer using `poppler-utils` (`pdftotext`, `pdfimages`, `pdftoppm`),
 * extracting both text AND embedded images (or rendered page PNGs for scanned/image-only PDFs).
 */
async function parsePdfBuffer(params: {
  buffer: Buffer;
  filename: string;
  mediaStore: MediaStore;
}): Promise<ParsedDocumentFileResult> {
  const workDir = await mkdtemp(join(tmpdir(), 'companion-pdf-'));
  const warnings: string[] = [];
  const attachments: MessageAttachment[] = [];

  try {
    const pdfPath = join(workDir, 'input.pdf');
    await writeFile(pdfPath, params.buffer);

    let extractedText = '';
    let hasPoppler = true;
    try {
      const { stdout } = await execFileAsync('pdftotext', ['-enc', 'UTF-8', pdfPath, '-'], {
        maxBuffer: 25 * 1024 * 1024,
        timeout: 45_000
      });
      extractedText = stdout
        .replace(/\r\n?/g, '\n')
        .replace(/\f+/g, '\n\n---\n\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'ENOENT') {
        hasPoppler = false;
      } else {
        warnings.push('PDF 文本层提取受限，已尝试以图片方式解析页面内容');
      }
    }

    if (!hasPoppler) {
      throw new Error('服务器未安装 PDF 解析组件（poppler-utils），请先将 PDF 转为 .docx 或图片后导入');
    }

    // 1. Extract embedded raster images from PDF (deduped by content hash to avoid repeating logos)
    const imgPrefix = join(workDir, 'img');
    const seenHashes = new Set<string>();
    try {
      await execFileAsync('pdfimages', ['-png', pdfPath, imgPrefix], { timeout: 45_000 });
      const files = (await readdir(workDir))
        .filter(f => f.startsWith('img-') && /\.(?:png|jpe?g)$/i.test(f))
        .sort();

      for (const f of files) {
        if (attachments.length >= MAX_EXTRACTED_IMAGES) {
          warnings.push(`PDF 配图超过 ${MAX_EXTRACTED_IMAGES} 张，已保留前 ${MAX_EXTRACTED_IMAGES} 张`);
          break;
        }
        const buf = await readFile(join(workDir, f));
        if (buf.length < MIN_PDF_IMAGE_BYTES) continue; // skip tiny 1x1 masks / dividers
        const hash = createHash('sha256').update(buf).digest('hex');
        if (seenHashes.has(hash)) continue;
        seenHashes.add(hash);

        const mime = inferImageMimeFromPath(f) ?? 'image/png';
        const saved = await params.mediaStore.saveBuffer({
          buffer: buf,
          mediaType: mime,
          filename: `pdf_image_${attachments.length + 1}${extname(f).toLowerCase() || '.png'}`
        });
        attachments.push(params.mediaStore.toAttachment(saved));
      }
    } catch {
      // Non-fatal: fall through to page render fallback if needed
    }

    // 2. Scanned / image-heavy PDF fallback: render pages to PNG when text is sparse and no images extracted
    const nonSpaceTextLen = extractedText.replace(/[\s-]+/g, '').length;
    let usedPageRender = false;
    if (nonSpaceTextLen < 80 && attachments.length === 0) {
      const pagePrefix = join(workDir, 'page');
      try {
        await execFileAsync(
          'pdftoppm',
          ['-png', '-r', '140', '-f', '1', '-l', String(MAX_SCANNED_PDF_PAGES), pdfPath, pagePrefix],
          { timeout: 60_000 }
        );
        const pageFiles = (await readdir(workDir))
          .filter(f => f.startsWith('page-') && f.endsWith('.png'))
          .sort();
        for (const pf of pageFiles) {
          const buf = await readFile(join(workDir, pf));
          if (buf.length === 0) continue;
          const saved = await params.mediaStore.saveBuffer({
            buffer: buf,
            mediaType: 'image/png',
            filename: `pdf_${pf}`
          });
          attachments.push(params.mediaStore.toAttachment(saved));
          usedPageRender = true;
        }
        if (pageFiles.length >= MAX_SCANNED_PDF_PAGES) {
          warnings.push(`扫描版 PDF 已自动转图解析前 ${MAX_SCANNED_PDF_PAGES} 页`);
        }
      } catch {
        // Non-fatal
      }
    }

    const mdParts: string[] = [];
    if (extractedText) mdParts.push(extractedText);
    if (attachments.length > 0) {
      const labelPrefix = usedPageRender ? 'PDF页面' : 'PDF配图';
      mdParts.push(
        attachments.map((att, idx) => `![${labelPrefix}${idx + 1}](${att.url})`).join('\n\n')
      );
    }

    if (mdParts.length === 0) {
      throw new Error('未能从该 PDF 提取到文字或图片（请检查 PDF 是否加密或为空白文件）');
    }

    return {
      title: cleanDocTitleFromFilename(params.filename),
      format: 'pdf',
      markdown: mdParts.join('\n\n').trim(),
      attachments,
      imageCount: attachments.length,
      warnings
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Unified entry point for parsing uploaded Word (`.docx`), PDF (`.pdf`), Markdown+Images `.zip`,
 * Markdown/HTML/Text (with inline base64 image extraction), or standalone image files.
 */
export async function parseUploadedDocumentFile(params: {
  buffer: Buffer;
  filename: string;
  contentType?: string;
  mediaStore: MediaStore;
}): Promise<ParsedDocumentFileResult> {
  const { buffer, mediaStore } = params;
  const filename = (params.filename || '导入文档').trim();
  const contentType = (params.contentType || '').toLowerCase();

  if (!buffer || buffer.length === 0) {
    throw new Error('上传的文件为空');
  }
  if (buffer.length > MAX_DOCUMENT_UPLOAD_BYTES) {
    throw new Error(`单个文件请控制在 ${Math.round(MAX_DOCUMENT_UPLOAD_BYTES / (1024 * 1024))}MB 以内`);
  }

  const ext = extname(filename).toLowerCase();

  // Detect legacy binary Word `.doc` (OLE2 compound file signature D0 CF 11 E0)
  const isOleMagic =
    buffer.length >= 4 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0;
  if (ext === '.doc' || (isOleMagic && ext !== '.docx')) {
    throw new Error('暂不支持旧版 .doc 二进制格式，请在 Word 或 WPS 中「另存为 .docx」或导出为 PDF 后再导入');
  }

  // Direct raster image upload
  const imgMime =
    (contentType.startsWith('image/') ? contentType.split(';')[0]!.trim() : null) ??
    inferImageMimeFromPath(filename);
  if (imgMime) {
    const entry = await mediaStore.saveBuffer({
      buffer,
      mediaType: imgMime,
      filename
    });
    const att = mediaStore.toAttachment(entry);
    const alt = cleanDocTitleFromFilename(filename);
    return {
      title: alt,
      format: 'image',
      markdown: `![${alt}](${att.url})`,
      attachments: [att],
      imageCount: 1,
      warnings: []
    };
  }

  const isZipMagic = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  const isPdfMagic = buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === '%PDF';

  // Word .docx
  if (
    ext === '.docx' ||
    contentType.includes('wordprocessingml.document')
  ) {
    if (!isZipMagic) {
      throw new Error('该 .docx 文件格式异常，请确认未损坏或未加密');
    }
    return parseDocxBuffer({ buffer, filename, mediaStore });
  }

  // PDF .pdf
  if (ext === '.pdf' || contentType.includes('application/pdf') || isPdfMagic) {
    return parsePdfBuffer({ buffer, filename, mediaStore });
  }

  // Markdown + images ZIP bundle
  if (ext === '.zip' || contentType.includes('application/zip') || isZipMagic) {
    return parseMarkdownZipBuffer({ buffer, filename, mediaStore });
  }

  // HTML / Markdown / Plain text (including large files with inline base64 images)
  const rawText = buffer.toString('utf8').replace(/^\uFEFF/, '');
  const isHtml =
    ext === '.html' ||
    ext === '.htm' ||
    contentType.includes('text/html') ||
    /^\s*(?:<!doctype\s+html|<html\b)/i.test(rawText);

  const normalizedMd = isHtml ? htmlToMarkdown(rawText) : rawText.replace(/\r\n?/g, '\n');
  const extracted = await extractBase64ImagesFromMarkdown(normalizedMd, mediaStore);

  return {
    title: cleanDocTitleFromFilename(filename),
    format: isHtml ? 'html' : ext === '.md' || ext === '.markdown' ? 'markdown' : 'text',
    markdown: extracted.markdown,
    attachments: extracted.attachments,
    imageCount: extracted.attachments.length,
    warnings: extracted.warnings
  };
}
