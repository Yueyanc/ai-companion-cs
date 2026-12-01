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

/**
 * Normalizes Feishu DocxXML/Markdown hybrid artifacts so react-markdown renders
 * clean Notion/Feishu-like readable prose (converts <callout>, strips <title>/<figure>/<whiteboard>).
 */
export function cleanFeishuMarkdown(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/^\s*<title>[\s\S]*?<\/title>\s*/i, '')
    .replace(/<callout(?:\s+emoji="([^"]*)")?[^>]*>([\s\S]*?)<\/callout>/gi, (_m, emoji, inner) => {
      const prefix = emoji ? `${emoji} ` : '📌 ';
      const text = String(inner)
        .replace(/<\/?(?:p|div|h[1-6]|b|strong|span)[^>]*>/gi, ' ')
        .replace(/\s+\n/g, '\n')
        .trim();
      if (!text) return '';
      return `\n> ${prefix}${text.replace(/\n+/g, '\n> ')}\n`;
    })
    .replace(/<cite[^>]*title="([^"]+)"[^>]*><\/cite>/gi, '`📄 $1`')
    .replace(/<figure[^>]*><source[^>]*name="([^"]+)"[^>]*\/?><\/figure>/gi, '> 🎬 附件/视频：$1\n')
    .replace(/<whiteboard[^>]*><\/whiteboard>/gi, '> 🧩 飞书画板（请在飞书原文档查看）\n')
    .replace(/<readonly-block[^>]*href="([^"]+)"[^>]*>[\s\S]*?<\/readonly-block>/gi, '[打开飞书嵌入内容]($1)')
    .replace(/<button[^>]*src="([^"]+)"[^>]*>([\s\S]*?)<\/button>/gi, '[$2]($1)')
    .replace(/<table[\s\S]*?<\/table>/gi, match => {
      // Convert simple HTML tables from Feishu export into plain readable lines if non-GFM
      const rows = [...match.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
      if (rows.length === 0) return '';
      const parsed = rows.map(r =>
        [...r[1]!.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c =>
          c[1]!
            .replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
            .replace(/<[^>]+>/g, ' ')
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
    })
    .replace(/<\/?(?:blockquote|p|b|strong|span|div|h[1-6])[^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
