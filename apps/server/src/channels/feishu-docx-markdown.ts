/**
 * Converts Feishu Docx OpenAPI block trees (`docx/v1/documents/:id/blocks`) into
 * rich, Feishu-faithful Markdown with inline formatting, headings, nested lists,
 * callouts, quotes, code fences, GFM tables, clickable doc links, and proxied media embeds.
 */

export interface FeishuTextElementStyle {
  bold?: boolean;
  italic?: boolean;
  strikethrough?: boolean;
  underline?: boolean;
  inline_code?: boolean;
  link?: { url?: string };
}

export interface FeishuTextElement {
  text_run?: {
    content?: string;
    text_element_style?: FeishuTextElementStyle;
  };
  mention_user?: {
    user_id?: string;
    name?: string;
  };
  mention_doc?: {
    token?: string;
    obj_type?: number;
    url?: string;
    title?: string;
  };
  equation?: {
    content?: string;
  };
  reminder?: {
    expire_time?: string;
  };
  file?: {
    file_token?: string;
  };
}

export interface FeishuTextPayload {
  elements?: FeishuTextElement[];
  style?: {
    align?: number;
    done?: boolean;
    folded?: boolean;
    language?: number;
    sequence?: string;
  };
}

export interface FeishuDocxBlock {
  block_id?: string;
  parent_id?: string;
  block_type?: number;
  children?: string[];
  page?: FeishuTextPayload;
  text?: FeishuTextPayload;
  heading1?: FeishuTextPayload;
  heading2?: FeishuTextPayload;
  heading3?: FeishuTextPayload;
  heading4?: FeishuTextPayload;
  heading5?: FeishuTextPayload;
  heading6?: FeishuTextPayload;
  heading7?: FeishuTextPayload;
  heading8?: FeishuTextPayload;
  heading9?: FeishuTextPayload;
  bullet?: FeishuTextPayload;
  ordered?: FeishuTextPayload;
  code?: FeishuTextPayload;
  quote?: FeishuTextPayload;
  todo?: FeishuTextPayload;
  callout?: {
    emoji_id?: string;
    background_color?: number;
    border_color?: number;
  };
  image?: {
    token?: string;
    width?: number;
    height?: number;
    align?: number;
  };
  file?: {
    token?: string;
    name?: string;
    view_type?: number;
  };
  table?: {
    cells?: string[];
    property?: {
      row_size?: number;
      column_size?: number;
      header_row?: boolean;
    };
  };
  board?: {
    token?: string;
  };
  bitable?: {
    token?: string;
  };
  sheet?: {
    token?: string;
  };
  mindnote?: {
    token?: string;
  };
  iframe?: {
    component?: {
      url?: string;
    };
  };
}

const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|mkv|avi)(?:$|\?)/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg)(?:$|\?)/i;

// Common Feishu Docx CodeBlock language enum values
const FEISHU_CODE_LANGUAGES: Record<number, string> = {
  1: '',
  7: 'bash',
  8: 'csharp',
  9: 'cpp',
  10: 'c',
  12: 'css',
  18: 'dockerfile',
  22: 'go',
  24: 'html',
  27: 'java',
  28: 'json',
  30: 'javascript',
  32: 'kotlin',
  39: 'markdown',
  43: 'php',
  49: 'python',
  52: 'ruby',
  53: 'rust',
  56: 'sql',
  59: 'scss',
  60: 'shell',
  61: 'swift',
  63: 'typescript',
  66: 'xml',
  67: 'yaml'
};

const FEISHU_CALLOUT_EMOJI_MAP: Record<string, string> = {
  bulb: '💡',
  pushpin: '📌',
  warning: '⚠️',
  fire: '🔥',
  sparkles: '✨',
  mega: '📣',
  bell: '🔔',
  memo: '📝',
  star: '⭐',
  check: '✅',
  white_check_mark: '✅',
  x: '❌',
  question: '❓',
  exclamation: '❗',
  point_right: '👉',
  rocket: '🚀',
  gift: '🎁',
  moneybag: '💰',
  book: '📖',
  books: '📚',
  eyes: '👀',
  tada: '🎉'
};

function safeDecodeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?%3a/i.test(trimmed)) {
    try {
      return decodeURIComponent(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function escapeLinkLabel(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\r?\n+/g, ' ')
    .trim();
}

function formatMdLink(label: string, url: string): string {
  const cleanUrl = safeDecodeUrl(url).replace(/\s+/g, '%20');
  if (!cleanUrl) return label;
  const safeLabel = escapeLinkLabel(label) || cleanUrl;
  return /[()\s]/.test(cleanUrl) ? `[${safeLabel}](<${cleanUrl}>)` : `[${safeLabel}](${cleanUrl})`;
}

/**
 * Wraps text with Markdown emphasis delimiters while keeping leading/trailing spaces outside
 * so CommonMark / GFM parsers always recognize bold/italic spans accurately.
 */
function wrapEmphasis(text: string, marker: string): string {
  if (!text.trim()) return text;
  const leading = text.match(/^\s*/)?.[0] ?? '';
  const trailing = text.match(/\s*$/)?.[0] ?? '';
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;
  return `${leading}${marker}${core}${marker}${trailing}`;
}

function styleKey(style?: FeishuTextElementStyle): string {
  if (!style) return '';
  return [
    style.bold ? 'b' : '',
    style.italic ? 'i' : '',
    style.strikethrough ? 's' : '',
    style.inline_code ? 'c' : '',
    style.link?.url ? `l:${safeDecodeUrl(style.link.url)}` : ''
  ].join('|');
}

function formatTextRun(content: string, style?: FeishuTextElementStyle): string {
  if (!content) return '';
  let out = content;

  if (style?.inline_code) {
    const safe = out.replace(/`/g, "'");
    out = `\`${safe}\``;
  } else {
    if (style?.bold && style?.italic) {
      out = wrapEmphasis(out, '***');
    } else if (style?.bold) {
      out = wrapEmphasis(out, '**');
    } else if (style?.italic) {
      out = wrapEmphasis(out, '*');
    }
    if (style?.strikethrough) {
      out = wrapEmphasis(out, '~~');
    }
  }

  const linkUrl = style?.link?.url ? safeDecodeUrl(style.link.url) : '';
  if (linkUrl && /^(?:https?:\/\/|mailto:)/i.test(linkUrl)) {
    const leading = out.match(/^\s*/)?.[0] ?? '';
    const trailing = out.match(/\s*$/)?.[0] ?? '';
    const core = out.slice(leading.length, out.length - trailing.length);
    if (core) {
      out = `${leading}${formatMdLink(core, linkUrl)}${trailing}`;
    }
  }

  return out;
}

export function renderFeishuElements(elements?: FeishuTextElement[]): string {
  if (!elements || elements.length === 0) return '';

  // Merge adjacent text_run segments sharing identical inline styles to prevent `**foo****bar**` artifacts
  const merged: FeishuTextElement[] = [];
  for (const el of elements) {
    const prev = merged[merged.length - 1];
    if (
      prev?.text_run &&
      el.text_run &&
      styleKey(prev.text_run.text_element_style) === styleKey(el.text_run.text_element_style)
    ) {
      merged[merged.length - 1] = {
        text_run: {
          content: `${prev.text_run.content ?? ''}${el.text_run.content ?? ''}`,
          text_element_style: prev.text_run.text_element_style
        }
      };
      continue;
    }
    merged.push(el);
  }

  const parts: string[] = [];
  for (const el of merged) {
    if (el.text_run) {
      parts.push(formatTextRun(el.text_run.content ?? '', el.text_run.text_element_style));
      continue;
    }
    if (el.mention_doc) {
      const label = (el.mention_doc.title || '飞书文档').trim();
      const url = el.mention_doc.url ? safeDecodeUrl(el.mention_doc.url) : '';
      if (url) {
        parts.push(formatMdLink(`📄 ${label}`, url));
      } else if (el.mention_doc.token) {
        parts.push(formatMdLink(`📄 ${label}`, `https://feishu.cn/docx/${el.mention_doc.token}`));
      } else {
        parts.push(`📄 ${label}`);
      }
      continue;
    }
    if (el.mention_user) {
      const name = (el.mention_user.name || '成员').trim();
      parts.push(`@${name}`);
      continue;
    }
    if (el.equation?.content) {
      parts.push(`\`${el.equation.content.trim()}\``);
      continue;
    }
  }

  return parts.join('');
}

function getHeadingPayload(block: FeishuDocxBlock): { level: number; payload?: FeishuTextPayload } | null {
  const type = block.block_type ?? 0;
  if (type < 3 || type > 11) return null;
  const level = Math.min(6, type - 2);
  const key = `heading${type - 2}` as keyof FeishuDocxBlock;
  return { level, payload: block[key] as FeishuTextPayload | undefined };
}

function resolveCalloutEmoji(emojiId?: string): string {
  if (!emojiId) return '💡';
  const clean = emojiId.trim().toLowerCase();
  if (FEISHU_CALLOUT_EMOJI_MAP[clean]) return FEISHU_CALLOUT_EMOJI_MAP[clean]!;
  // If already a literal unicode emoji (non-ASCII), keep it directly
  if (/[^\x20-\x7e]/.test(emojiId)) return emojiId.trim();
  return '📌';
}

function indentBlockLines(markdown: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return markdown
    .split('\n')
    .map(line => (line.trim().length > 0 ? `${pad}${line}` : ''))
    .join('\n');
}

function prefixBlockquote(markdown: string): string {
  return markdown
    .split('\n')
    .map(line => (line.trim().length > 0 ? `> ${line}` : '>'))
    .join('\n');
}

function normalizeTableCellMarkdown(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('<br/>')
    .replace(/\|/g, '\\|');
}

/**
 * Converts a flat array of Feishu Docx blocks (returned by `docx.documentBlock.list`)
 * into clean, well-structured Markdown suitable for both AI RAG chunking and rich Web preview.
 */
export function convertFeishuBlocksToMarkdown(blocks: FeishuDocxBlock[]): string {
  if (!blocks || blocks.length === 0) return '';

  const byId = new Map<string, FeishuDocxBlock>();
  for (const b of blocks) {
    if (b.block_id) byId.set(b.block_id, b);
  }

  const visited = new Set<string>();

  const renderChildList = (childIds: string[] | undefined, listDepth = 0): string => {
    if (!childIds || childIds.length === 0) return '';

    const segments: Array<{ kind: 'list' | 'block'; text: string }> = [];
    let orderedCounter = 0;

    for (const childId of childIds) {
      const child = byId.get(childId);
      if (!child || visited.has(childId)) continue;

      if (child.block_type === 13) {
        orderedCounter += 1;
      } else {
        orderedCounter = 0;
      }

      const rendered = renderBlock(child, listDepth, orderedCounter);
      if (!rendered.trim()) continue;

      const isList =
        child.block_type === 12 || child.block_type === 13 || child.block_type === 17;
      segments.push({ kind: isList ? 'list' : 'block', text: rendered });
    }

    if (segments.length === 0) return '';

    let out = segments[0]!.text;
    for (let i = 1; i < segments.length; i += 1) {
      const prev = segments[i - 1]!;
      const cur = segments[i]!;
      const sep = prev.kind === 'list' && cur.kind === 'list' ? '\n' : '\n\n';
      out += `${sep}${cur.text}`;
    }
    return out;
  };

  const renderBlock = (block: FeishuDocxBlock, listDepth: number, orderedIndex: number): string => {
    if (block.block_id) visited.add(block.block_id);
    const type = block.block_type ?? 0;

    // 1: Page root
    if (type === 1) {
      return renderChildList(block.children, 0);
    }

    // 2: Text paragraph
    if (type === 2) {
      const text = renderFeishuElements(block.text?.elements).trim();
      const sub = renderChildList(block.children, listDepth);
      if (!text && !sub) return '';
      if (text && sub) return `${text}\n\n${sub}`;
      return text || sub;
    }

    // 3..11: Headings 1..9
    const heading = getHeadingPayload(block);
    if (heading) {
      const text = renderFeishuElements(heading.payload?.elements).trim();
      const sub = renderChildList(block.children, 0);
      const hashes = '#'.repeat(heading.level);
      const line = text ? `${hashes} ${text}` : '';
      if (line && sub) return `${line}\n\n${sub}`;
      return line || sub;
    }

    // 12: Bullet list item
    if (type === 12) {
      const pad = '  '.repeat(listDepth);
      const text = renderFeishuElements(block.bullet?.elements).trim();
      const sub = renderChildList(block.children, listDepth + 1);
      const itemLine = text ? `${pad}- ${text}` : '';
      if (itemLine && sub) return `${itemLine}\n${sub}`;
      return itemLine || sub;
    }

    // 13: Ordered list item
    if (type === 13) {
      const pad = '  '.repeat(listDepth);
      const seqNum = Number.parseInt(block.ordered?.style?.sequence ?? '', 10);
      const num = Number.isFinite(seqNum) && seqNum > 0 ? seqNum : Math.max(1, orderedIndex);
      const text = renderFeishuElements(block.ordered?.elements).trim();
      const sub = renderChildList(block.children, listDepth + 1);
      const itemLine = text ? `${pad}${num}. ${text}` : '';
      if (itemLine && sub) return `${itemLine}\n${sub}`;
      return itemLine || sub;
    }

    // 14: Code block
    if (type === 14) {
      const lang = FEISHU_CODE_LANGUAGES[block.code?.style?.language ?? 1] ?? '';
      const rawCode = (block.code?.elements ?? [])
        .map(el => el.text_run?.content ?? '')
        .join('');
      const fence = rawCode.includes('```') ? '~~~~' : '```';
      return `${fence}${lang}\n${rawCode}\n${fence}`;
    }

    // 15: Single quote block
    if (type === 15) {
      const text = renderFeishuElements(block.quote?.elements).trim();
      const sub = renderChildList(block.children, 0);
      const combined = [text, sub].filter(Boolean).join('\n\n');
      return combined ? prefixBlockquote(combined) : '';
    }

    // 17: Todo checkbox item
    if (type === 17) {
      const pad = '  '.repeat(listDepth);
      const done = Boolean(block.todo?.style?.done);
      const text = renderFeishuElements(block.todo?.elements).trim();
      const sub = renderChildList(block.children, listDepth + 1);
      const itemLine = `${pad}- [${done ? 'x' : ' '}] ${text}`;
      return sub ? `${itemLine}\n${sub}` : itemLine;
    }

    // 18: Bitable
    if (type === 18) {
      const tok = block.bitable?.token?.split('_')[0]?.trim();
      return tok
        ? `> [🗂️ 飞书多维表格](https://feishu.cn/base/${encodeURIComponent(tok)})`
        : '> 🗂️ 飞书多维表格（请在飞书原文档查看）';
    }

    // 19: Callout box
    if (type === 19) {
      const emoji = resolveCalloutEmoji(block.callout?.emoji_id);
      const inner = renderChildList(block.children, 0).trim();
      if (!inner) return '';
      const lines = inner.split('\n');
      const first = `> ${emoji} ${lines[0]}`;
      const rest = lines.slice(1).map(l => (l.trim() ? `> ${l}` : '>'));
      return [first, ...rest].join('\n');
    }

    // 22: Divider
    if (type === 22) {
      return '---';
    }

    // 23: File / Video attachment
    if (type === 23) {
      const token = block.file?.token?.trim();
      const name = (block.file?.name || '附件').trim();
      if (!token) return `> 📎 ${name}`;
      const proxyUrl = `/api/media/feishu/doc/${encodeURIComponent(token)}`;
      if (VIDEO_EXT_RE.test(name)) {
        return `![${escapeLinkLabel(name)}](${proxyUrl}#video)`;
      }
      if (IMAGE_EXT_RE.test(name)) {
        return `![${escapeLinkLabel(name)}](${proxyUrl})`;
      }
      return `> ${formatMdLink(`📎 ${name}`, proxyUrl)}`;
    }

    // 24: Grid & 25: Grid Column -> flatten columns cleanly in order
    if (type === 24 || type === 25) {
      return renderChildList(block.children, 0);
    }

    // 27: Image block
    if (type === 27) {
      const token = block.image?.token?.trim();
      if (!token) return '';
      return `![文档图片](/api/media/feishu/doc/${encodeURIComponent(token)})`;
    }

    // 30: Sheet embed
    if (type === 30) {
      const tok = block.sheet?.token?.split('_')[0]?.trim();
      return tok
        ? `> [📊 飞书电子表格](https://feishu.cn/sheets/${encodeURIComponent(tok)})`
        : '> 📊 飞书电子表格（请在飞书原文档查看）';
    }

    // 31: Table (rows × cols of TableCell block IDs)
    if (type === 31) {
      const cells = block.table?.cells ?? [];
      const rowSize = Number(block.table?.property?.row_size ?? 0);
      const colSize = Number(block.table?.property?.column_size ?? 0);
      if (cells.length === 0 || colSize <= 0) {
        return renderChildList(block.children, 0);
      }
      const rows: string[][] = [];
      const totalRows = rowSize > 0 ? rowSize : Math.ceil(cells.length / colSize);
      for (let r = 0; r < totalRows; r += 1) {
        const rowVals: string[] = [];
        for (let c = 0; c < colSize; c += 1) {
          const cellId = cells[r * colSize + c];
          const cellBlock = cellId ? byId.get(cellId) : undefined;
          if (cellBlock?.block_id) visited.add(cellBlock.block_id);
          const cellMd = cellBlock ? renderChildList(cellBlock.children, 0) : '';
          rowVals.push(normalizeTableCellMarkdown(cellMd));
        }
        rows.push(rowVals);
      }
      if (rows.length === 0) return '';
      const formatRow = (vals: string[]) => `| ${vals.join(' | ')} |`;
      const sep = `| ${Array.from({ length: colSize }, () => '---').join(' | ')} |`;
      return [formatRow(rows[0]!), sep, ...rows.slice(1).map(formatRow)].join('\n');
    }

    // 32: Standalone table cell fallback
    if (type === 32) {
      return renderChildList(block.children, 0);
    }

    // 34: Quote container
    if (type === 34) {
      const inner = renderChildList(block.children, 0).trim();
      return inner ? prefixBlockquote(inner) : '';
    }

    // 43: Whiteboard
    if (type === 43) {
      const token = block.board?.token?.trim();
      return token
        ? `![飞书画板](/api/media/feishu/whiteboard/${encodeURIComponent(token)})`
        : '> 🧩 飞书画板（请在飞书原文档查看）';
    }

    // Iframe embed
    if (block.iframe?.component?.url) {
      const url = safeDecodeUrl(block.iframe.component.url);
      if (url) return `> ${formatMdLink('🔗 嵌入内容', url)}`;
    }

    // Generic container fallback (e.g. synced block, toggle, view): render children if any
    if (block.children?.length) {
      const inner = renderChildList(block.children, listDepth);
      return listDepth > 0 && inner ? indentBlockLines(inner, 0) : inner;
    }

    return '';
  };

  // Prefer starting from the page root block (block_type === 1)
  const pageRoot = blocks.find(b => b.block_type === 1);
  if (pageRoot) {
    return renderBlock(pageRoot, 0, 0).replace(/\n{3,}/g, '\n\n').trim();
  }

  // Fallback if caller passed flat non-root blocks without a page wrapper
  const rootIds = blocks
    .filter(b => b.block_id && (!b.parent_id || !byId.has(b.parent_id)))
    .map(b => b.block_id!);
  return renderChildList(rootIds, 0).replace(/\n{3,}/g, '\n\n').trim();
}
