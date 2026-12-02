import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString('zh-CN', {
    year: sameYear ? undefined : 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
}

export function extractFeishuOrigin(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (/(?:^|\.)(?:feishu\.cn|larkoffice\.com|larksuite\.com)$/i.test(parsed.hostname)) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

export function extractFeishuDocToken(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!/(?:^|\.)(?:feishu\.cn|larkoffice\.com|larksuite\.com)$/i.test(parsed.hostname)) {
      return null;
    }
    const m = parsed.pathname.match(/^\/(?:wiki|docx|docs?)\/([A-Za-z0-9_-]+)/i);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : m;
    })
    .replace(/&amp;/gi, '&');
}

function parseTagAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (const match of attrStr.matchAll(re)) {
    const key = match[1]!.toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeHtmlEntities(rawVal).trim();
  }
  return attrs;
}

const HTML_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>]*)?\/?>/g;

function stripTags(input: string): string {
  return decodeHtmlEntities(input.replace(HTML_TAG_RE, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function feishuPathForFileType(fileType?: string): string {
  switch ((fileType ?? '').toLowerCase()) {
    case 'wiki':
      return 'wiki';
    case 'docx':
      return 'docx';
    case 'doc':
      return 'docs';
    case 'sheet':
    case 'sheets':
      return 'sheets';
    case 'bitable':
    case 'base':
      return 'base';
    case 'mindnote':
    case 'mindnotes':
      return 'mindnotes';
    case 'slides':
    case 'slide':
      return 'slides';
    case 'file':
      return 'file';
    default:
      return 'docx';
  }
}

function feishuIconForFileType(fileType?: string): string {
  switch ((fileType ?? '').toLowerCase()) {
    case 'sheet':
    case 'sheets':
      return '📊';
    case 'bitable':
    case 'base':
      return '🗂️';
    case 'mindnote':
    case 'mindnotes':
      return '🧠';
    case 'slides':
    case 'slide':
      return '📑';
    case 'file':
      return '📎';
    default:
      return '📄';
  }
}

function buildFeishuResourceUrl(attrs: Record<string, string>, baseOrigin: string): string | null {
  const direct = attrs.href || attrs.url || attrs.src;
  if (direct && /^(?:https?:\/\/|mailto:)/i.test(direct)) {
    return direct;
  }
  const token =
    attrs['doc-id'] ||
    attrs.token ||
    attrs['node-token'] ||
    attrs['obj-token'] ||
    attrs['src-token'];
  if (!token) return null;

  const fileType = attrs['file-type'] || attrs.type;
  const pathSeg = feishuPathForFileType(fileType);
  let url = `${baseOrigin.replace(/\/+$/, '')}/${pathSeg}/${encodeURIComponent(token)}`;
  if (attrs['sheet-id']) {
    url += `?sheet=${encodeURIComponent(attrs['sheet-id'])}`;
  } else if (attrs['table-id']) {
    url += `?table=${encodeURIComponent(attrs['table-id'])}`;
  }
  return url;
}

function escapeMdLinkText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatMdLink(label: string, url: string): string {
  const cleanUrl = url
    .trim()
    .replace(/\s+/g, '%20')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E');
  if (!cleanUrl) return label;
  const safeLabel = escapeMdLinkText(label) || cleanUrl;
  return /[()\s]/.test(cleanUrl) ? `[${safeLabel}](<${cleanUrl}>)` : `[${safeLabel}](${cleanUrl})`;
}

function linkifyBareUrls(text: string): string {
  // Preserve inline code, existing Markdown links, and angle-bracket autolinks.
  const tokenRe =
    /(`[^`\n]+`|\[(?:\\.|[^\]\n])*\]\((?:<[^>\n]+>|[^)\s\n]+)\)|<https?:\/\/[^>\s\n]+>)/g;
  const parts = text.split(tokenRe);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(
        /(https?:\/\/[^\s<>"'`\u3000-\u303F\uFF00-\uFFEF]+)/g,
        rawUrl => {
          let url = rawUrl;
          let trailing = '';
          while (url.length > 0) {
            const last = url[url.length - 1]!;
            if (/[.,;:!?'"\]}]/.test(last)) {
              trailing = last + trailing;
              url = url.slice(0, -1);
              continue;
            }
            if (last === ')') {
              const opens = (url.match(/\(/g) ?? []).length;
              const closes = (url.match(/\)/g) ?? []).length;
              if (closes > opens) {
                trailing = last + trailing;
                url = url.slice(0, -1);
                continue;
              }
            }
            break;
          }
          if (!/^https?:\/\/.+/i.test(url)) return rawUrl;
          return `${formatMdLink(url, url)}${trailing}`;
        }
      );
    })
    .join('');
}

export interface CleanFeishuMarkdownOptions {
  /** Feishu tenant origin for resolving token-only <cite doc-id="..."> links, e.g. https://xxx.feishu.cn */
  baseOrigin?: string;
  /** Optional fallback when a <cite title="..."> tag has no doc-id/token/href attribute */
  resolveTitleToUrl?: (title: string) => string | null;
}

/**
 * Normalizes Feishu DocxXML/Markdown hybrid artifacts so react-markdown renders
 * clean Notion/Feishu-like readable prose with clickable links for <cite>, <a>,
 * <bookmark>, <mention-doc>, <callout>, <button>, <readonly-block>, and bare URLs.
 */
export function cleanFeishuMarkdown(raw: string, options?: CleanFeishuMarkdownOptions): string {
  if (!raw) return '';
  const baseOrigin = options?.baseOrigin?.replace(/\/+$/, '') || 'https://feishu.cn';

  // Protect fenced code blocks from HTML/XML normalization
  const codeBlocks: string[] = [];
  let text = raw.replace(/```[\s\S]*?```/g, match => {
    const idx = codeBlocks.push(match) - 1;
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  // 1. Strip document <title>
  text = text.replace(/^\s*<title>[\s\S]*?<\/title>\s*/i, '');

  // 2. Convert ALL inline HTML <a ...>...</a> FIRST (including <a type="url-preview"> & inside <cite type="citation"> / <callout> / <table>)
  text = text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_m, attrStr: string, inner: string) => {
    const attrs = parseTagAttrs(attrStr);
    const href = attrs.href || attrs.url || '';
    const label = stripTags(inner) || attrs.title || attrs.name || href;
    if (href && /^(?:https?:\/\/|mailto:|\/)/i.test(href)) {
      return formatMdLink(label, href);
    }
    return label;
  });

  // 3. Convert <cite ...>...</cite> and <mention-doc ...>...</mention-doc> (and self-closing) into clickable links
  text = text.replace(
    /<(?:cite|mention-doc)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:cite|mention-doc)>)/gi,
    (_m, attrStr: string, inner = '') => {
      const attrs = parseTagAttrs(attrStr);
      const citeType = (attrs.type ?? '').toLowerCase();
      if (citeType === 'citation') {
        // Contains already-converted Markdown links from Step 2
        return inner.replace(HTML_TAG_RE, ' ').replace(/\s+/g, ' ').trim();
      }
      const innerText = stripTags(inner);
      if (citeType === 'user') {
        const name = attrs.title || attrs.name || innerText || '成员';
        return `@${name}`;
      }
      const label = attrs.title || attrs.name || innerText;
      const url =
        buildFeishuResourceUrl(attrs, baseOrigin) ||
        (label ? options?.resolveTitleToUrl?.(label) ?? null : null);
      const icon = feishuIconForFileType(attrs['file-type'] || attrs.type);
      if (url) {
        return formatMdLink(`${icon} ${label || '飞书文档'}`, url);
      }
      return label ? `${icon} ${label}` : '';
    }
  );

  // 4. Convert <bookmark>, <link>, <readonly-block>, and <button> tags into clickable Markdown links
  text = text.replace(
    /<bookmark\b([^>]*?)(?:\/>|>([\s\S]*?)<\/bookmark>)/gi,
    (_m, attrStr: string, inner = '') => {
      const attrs = parseTagAttrs(attrStr);
      const url = buildFeishuResourceUrl(attrs, baseOrigin);
      const label = attrs.name || attrs.title || stripTags(inner) || url || '';
      return url ? `\n> ${formatMdLink(`🔖 ${label}`, url)}\n` : label;
    }
  );

  text = text.replace(
    /<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi,
    (_m, attrStr: string, inner = '') => {
      const attrs = parseTagAttrs(attrStr);
      const url = buildFeishuResourceUrl(attrs, baseOrigin);
      const label = stripTags(inner) || attrs.title || attrs.name || url || '';
      return url ? formatMdLink(label, url) : label;
    }
  );

  text = text.replace(
    /<readonly-block\b([^>]*?)(?:\/>|>([\s\S]*?)<\/readonly-block>)/gi,
    (_m, attrStr: string, inner = '') => {
      const attrs = parseTagAttrs(attrStr);
      const url = buildFeishuResourceUrl(attrs, baseOrigin);
      const label = attrs.title || stripTags(inner) || '打开飞书嵌入内容';
      return url ? formatMdLink(label, url) : label;
    }
  );

  text = text.replace(
    /<button\b([^>]*)>([\s\S]*?)<\/button>/gi,
    (_m, attrStr: string, inner: string) => {
      const attrs = parseTagAttrs(attrStr);
      const url = buildFeishuResourceUrl(attrs, baseOrigin);
      const label = stripTags(inner) || attrs.title || url || '';
      return url ? formatMdLink(label, url) : label;
    }
  );

  // 4b. Convert <checkbox done="true|false"> into GFM task list items
  text = text.replace(
    /<checkbox\b([^>]*)>([\s\S]*?)<\/checkbox>/gi,
    (_m, attrStr: string, inner: string) => {
      const attrs = parseTagAttrs(attrStr);
      const done = attrs.done === 'true';
      const content = inner.replace(HTML_TAG_RE, '').trim();
      return `\n- [${done ? 'x' : ' '}] ${content}\n`;
    }
  );

  // 5. Embedded Feishu structured blocks (<sheet>, <bitable>, <mindnote>, <synced_reference>)
  text = text.replace(
    /<(sheet|bitable|mindnote|synced_reference)\b([^>]*?)(?:\/>|>[\s\S]*?<\/\1>)/gi,
    (_m, tag: string, attrStr: string) => {
      const attrs = parseTagAttrs(attrStr);
      const lowerTag = tag.toLowerCase();
      const url = buildFeishuResourceUrl(
        {
          ...attrs,
          'file-type': attrs['file-type'] || (lowerTag === 'synced_reference' ? 'docx' : lowerTag)
        },
        baseOrigin
      );
      const icon = feishuIconForFileType(lowerTag);
      const fallbackTitle =
        lowerTag === 'sheet'
          ? '飞书电子表格'
          : lowerTag === 'bitable'
            ? '飞书多维表格'
            : lowerTag === 'mindnote'
              ? '飞书思维笔记'
              : '引用文档块';
      const label = attrs.title || attrs.name || fallbackTitle;
      return url ? `\n> ${formatMdLink(`${icon} ${label}`, url)}\n` : `\n> ${icon} ${label}\n`;
    }
  );

  // 6. Media & whiteboard embeds -> render inline via our authenticated Feishu media proxy
  const SAFE_FEISHU_TOKEN = /^[a-zA-Z0-9_-]{6,128}$/;
  const VIDEO_NAME_RE = /\.(mp4|mov|webm|m4v|mkv|avi)(?:$|\?)/i;
  const IMAGE_NAME_RE = /\.(png|jpe?g|webp|gif|bmp|svg)(?:$|\?)/i;

  text = text
    // 6a. <img src="TOKEN|https://..." alt="..." />
    .replace(/<img\b([^>]*?)\/?>/gi, (_m, attrStr: string) => {
      const attrs = parseTagAttrs(attrStr);
      const src = (attrs.src || attrs.token || attrs['file-token'] || '').trim();
      const alt = escapeMdLinkText(attrs.alt || attrs.title || attrs.caption || '文档图片');
      if (!src) return '';
      if (/^https?:\/\//i.test(src)) {
        return `\n![${alt}](${src})\n`;
      }
      if (SAFE_FEISHU_TOKEN.test(src)) {
        return `\n![${alt}](/api/media/feishu/doc/${encodeURIComponent(src)})\n`;
      }
      return '';
    })
    // 6b. <figure><source token="TOKEN" name="demo.mp4" /></figure>
    .replace(/<figure[^>]*><source([^>]*)\/?>(?:<\/source>)?<\/figure>/gi, (_m, attrStr: string) => {
      const attrs = parseTagAttrs(attrStr);
      const name = attrs.name || attrs.title || '附件/视频';
      const token = (attrs.token || attrs['file-token'] || attrs.id || '').trim();
      const url = (attrs.url || attrs.href || attrs.src || '').trim();
      if (token && SAFE_FEISHU_TOKEN.test(token)) {
        const proxyUrl = `/api/media/feishu/doc/${encodeURIComponent(token)}`;
        if (VIDEO_NAME_RE.test(name) || attrs.type === 'video') {
          return `\n![${escapeMdLinkText(name)}](${proxyUrl}#video)\n`;
        }
        if (IMAGE_NAME_RE.test(name) || attrs.type === 'image') {
          return `\n![${escapeMdLinkText(name)}](${proxyUrl})\n`;
        }
        return `\n> ${formatMdLink(`📎 ${name}`, proxyUrl)}\n`;
      }
      if (url && /^https?:\/\//i.test(url)) {
        if (VIDEO_NAME_RE.test(name) || VIDEO_NAME_RE.test(url)) {
          return `\n![${escapeMdLinkText(name)}](${url}#video)\n`;
        }
        return `\n> ${formatMdLink(`🎬 ${name}`, url)}\n`;
      }
      return `\n> 🎬 附件/视频：${name}\n`;
    })
    // 6c. <whiteboard token="TOKEN" />
    .replace(/<whiteboard\b([^>]*?)(?:\/>|>[\s\S]*?<\/whiteboard>)/gi, (_m, attrStr: string) => {
      const attrs = parseTagAttrs(attrStr);
      const token = (attrs.token || attrs['whiteboard-id'] || attrs.src || attrs.id || '').trim();
      if (token && SAFE_FEISHU_TOKEN.test(token)) {
        return `\n![飞书画板](/api/media/feishu/whiteboard/${encodeURIComponent(token)})\n`;
      }
      const url = buildFeishuResourceUrl({ ...attrs, 'file-type': 'file' }, baseOrigin);
      return url
        ? `\n> ${formatMdLink('🧩 飞书画板（点击在飞书查看）', url)}\n`
        : '\n> 🧩 飞书画板（请在飞书原文档查看）\n';
    })
    // 6d. Markdown image syntax pointing to Feishu file token URL: ![alt](https://feishu.cn/file/TOKEN)
    .replace(
      /!\[([^\]]*)\]\(https?:\/\/(?:[a-zA-Z0-9-]+\.)?(?:feishu\.cn|larkoffice\.com)\/file\/([a-zA-Z0-9_-]{6,128})(?:\?[^)]*)?\)/gi,
      (_m, alt: string, token: string) => {
        const cleanAlt = escapeMdLinkText(alt || '文档图片');
        const suffix = VIDEO_NAME_RE.test(alt) ? '#video' : '';
        return `![${cleanAlt}](/api/media/feishu/doc/${encodeURIComponent(token)}${suffix})`;
      }
    )
    // 6e. Feishu docs +fetch markdown exports embedded images/videos as [图片展示...](https://feishu.cn/file/TOKEN) or [demo.mp4](https://feishu.cn/file/TOKEN)
    .replace(
      /(?<!!)\[([^\]]+)\]\(https?:\/\/(?:[a-zA-Z0-9-]+\.)?(?:feishu\.cn|larkoffice\.com)\/file\/([a-zA-Z0-9_-]{6,128})(?:\?[^)]*)?\)/gi,
      (full, label: string, token: string) => {
        const trimmed = label.trim();
        if (VIDEO_NAME_RE.test(trimmed)) {
          return `\n![${escapeMdLinkText(trimmed)}](/api/media/feishu/doc/${encodeURIComponent(token)}#video)\n`;
        }
        if (
          IMAGE_NAME_RE.test(trimmed) ||
          /^(?:图片|截图|示意图|配图|流程图|海报|二维码|image|img)/i.test(trimmed)
        ) {
          return `\n![${escapeMdLinkText(trimmed)}](/api/media/feishu/doc/${encodeURIComponent(token)})\n`;
        }
        return full;
      }
    );

  // 7. Convert <callout> blocks while preserving inner line breaks and already-converted Markdown links
  text = text.replace(
    /<callout\b([^>]*)>([\s\S]*?)<\/callout>/gi,
    (_m, attrStr: string, inner: string) => {
      const attrs = parseTagAttrs(attrStr);
      const prefix = attrs.emoji ? `${attrs.emoji} ` : '📌 ';
      const cleaned = inner
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|h[1-6]|li)>/gi, '\n')
        .replace(/<\/?(?:p|div|h[1-6]|b|strong|em|i|u|s|span|font|ul|ol|li)[^>]*>/gi, '')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);
      if (cleaned.length === 0) return '';
      const first = `> ${prefix}${cleaned[0]}`;
      const rest = cleaned.slice(1).map(line => `> ${line}`);
      return `\n${[first, ...rest].join('  \n')}\n`;
    }
  );

  // 8. Convert HTML tables into GFM tables (inline links inside cells are already Markdown links)
  text = text.replace(/<table[\s\S]*?<\/table>/gi, match => {
    const rows = [...match.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
    if (rows.length === 0) return '';
    const parsed = rows.map(r =>
      [...r[1]!.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c =>
        c[1]!
          .replace(/<br\s*\/?>/gi, ' ')
          .replace(HTML_TAG_RE, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      )
    );
    const colCount = Math.max(...parsed.map(r => r.length), 1);
    const header = parsed[0] ?? [];
    const pad = (cells: string[]) =>
      `| ${Array.from({ length: colCount }, (_, i) => (cells[i] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`;
    const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
    return `\n${pad(header)}\n${sep}\n${parsed.slice(1).map(pad).join('\n')}\n`;
  });

  // 9. Clean remaining layout / inline HTML wrapper tags while preserving paragraph breaks
  text = text
    .replace(/<br\s*\/?>/gi, '  \n')
    .replace(/<\/(?:p|div|h[1-6]|li|section|details|summary)>/gi, '\n')
    .replace(
      /<\/?(?:blockquote|p|b|strong|em|i|u|s|span|div|font|h[1-6]|grid|column|toggle|summary|details|section|ul|ol|li)[^>]*>/gi,
      ''
    );

  // 10. Decode remaining HTML entities in prose (e.g. &amp; -> &)
  text = decodeHtmlEntities(text);

  // 11. Make bare URLs clickable even after Chinese punctuation (e.g. 地址：https://...)
  text = linkifyBareUrls(text);

  // 12. Restore protected fenced code blocks
  text = text.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, idx) => codeBlocks[Number(idx)] ?? '');

  return text.replace(/\n{3,}/g, '\n\n').trim();
}
