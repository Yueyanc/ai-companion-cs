import type { UIMessageChunk } from 'ai';

const CODE_FENCE_RE = /^[ \t]{0,3}```/;
const HR_RE =
  /^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const TABLE_SEP_RE =
  /^[ \t]*\|?(?:[ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*:?-{2,}:?[ \t]*\|?[ \t]*$/;
const TABLE_ROW_RE = /^[ \t]*\|.+\|[ \t]*$/;
const INLINE_TRIGGER_RE = /[*_`~[\]!|]/;

/**
 * Strips inline Markdown syntax into clean WeCom plain text while preserving URLs,
 * hashtags (#CapCut), math/dimensions (1080*1920), masked phone numbers (138****1234),
 * and snake_case identifiers.
 */
export function stripMarkdownInline(input: string, prevChar = ''): string {
  if (!input) return '';
  let s = prevChar + input;

  // Markdown images: ![alt](url) -> alt or url
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, url: string) =>
    alt.trim() || url.trim()
  );

  // Markdown links: [label](url) -> label url (or url if identical)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label: string, url: string) => {
    const cleanLabel = label.trim();
    const cleanUrl = url.trim();
    return cleanLabel === cleanUrl ? cleanUrl : `${cleanLabel} ${cleanUrl}`;
  });

  // Inline code: `code` -> code
  s = s.replace(/`([^`\n]+)`/g, '$1');

  // Bold + italic: ***text*** -> text
  s = s.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '$1');

  // Bold: **text** -> text
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '$1');

  // Underscore bold: __text__ -> text (skip inside URLs / identifiers)
  s = s.replace(/(?<![0-9a-zA-Z_/:])__([^_\n]+?)__(?![0-9a-zA-Z_])/g, '$1');

  // Strikethrough: ~~text~~ -> text
  s = s.replace(/~~([^~\n]+?)~~/g, '$1');

  // Italic: *text* -> text (skip math/dimensions like 1080*1920 or spaced "a * b")
  s = s.replace(
    /(?<![0-9a-zA-Z*])\*([^*\n\s](?:[^*\n]*?[^*\n\s])?)\*(?![0-9a-zA-Z*])/g,
    '$1'
  );

  return prevChar ? s.slice(prevChar.length) : s;
}

/**
 * Strips block + inline Markdown from a single non-code-fence line.
 * Returns `null` when the entire line is pure Markdown chrome (HR / table divider).
 */
export function stripMarkdownLine(line: string): string | null {
  if (CODE_FENCE_RE.test(line)) return null;
  if (HR_RE.test(line)) return null;
  if (TABLE_SEP_RE.test(line)) return null;

  let s = line;

  // Strip blockquote markers (> )
  s = s.replace(/^(?:[ \t]*>[ \t]?)+/, '');

  // Strip heading markers (# Title) ONLY when followed by whitespace so #CapCut hashtags survive
  s = s.replace(/^[ \t]{0,3}#{1,6}[ \t]+/, '').replace(/[ \t]+#+[ \t]*$/, '');

  // Strip unordered bullet markers (- / * / + / • followed by space) and checkbox prefixes
  s = s.replace(/^[ \t]*[-*+•][ \t]+/, '');
  s = s.replace(/^\[[ xX]\][ \t]+/, '');

  // Flatten Markdown table rows: | A | B | -> A，B
  if (TABLE_ROW_RE.test(s)) {
    const cells = s
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map(cell => stripMarkdownInline(cell.trim()))
      .filter(Boolean);
    return cells.join('，');
  }

  return stripMarkdownInline(s).replace(/[ \t]+$/g, '');
}

/**
 * Converts any accidental LLM Markdown output into clean Enterprise WeChat plain text.
 */
export function stripMarkdownToPlainText(input: string): string {
  const normalized = input.replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');
  const outLines: string[] = [];
  let inCodeFence = false;

  for (const rawLine of rawLines) {
    if (CODE_FENCE_RE.test(rawLine)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) {
      outLines.push(rawLine.replace(/[ \t]+$/g, ''));
      continue;
    }
    const cleaned = stripMarkdownLine(rawLine);
    if (cleaned !== null) {
      outLines.push(cleaned);
    }
  }

  return outLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isPotentialLineStartPrefix(buf: string): boolean {
  // Leading spaces/tabs
  if (/^[ \t]+$/.test(buf)) return true;
  // Potential heading (#..###### without trailing space yet)
  if (/^[ \t]{0,3}#{1,6}$/.test(buf)) return true;
  // Potential code fence (` or ``)
  if (/^[ \t]{0,3}`{1,2}$/.test(buf)) return true;
  // Potential blockquote (>)
  if (/^[ \t]*>$/.test(buf)) return true;
  // Potential HR / bullet (-, --, *, **, _, __, +, • with optional spaces)
  if (/^[ \t]{0,3}(?:[-*_][ \t]*){1,2}$/.test(buf)) return true;
  if (/^[ \t]*[+•]$/.test(buf)) return true;
  return false;
}

/**
 * Creates a streaming `TransformStream` for AI SDK `UIMessageChunk` that strips
 * accidental Markdown from `text-delta` chunks while preserving instant token-by-token
 * streaming for clean plain text and leaving reasoning/tool chunks untouched.
 */
export function createPlainTextUIMessageTransform(): TransformStream<
  UIMessageChunk,
  UIMessageChunk
> {
  let activeTextId: string | null = null;
  let pending = '';
  let atLineStart = true;
  let inCodeFence = false;
  let holdingRestOfLine = false;
  let emittedOnCurrentLine = false;
  let lastEmittedChar = '';
  let hasEmittedAny = false;
  let consecutiveNewlines = 0;

  const resetTextState = () => {
    pending = '';
    atLineStart = true;
    inCodeFence = false;
    holdingRestOfLine = false;
    emittedOnCurrentLine = false;
    lastEmittedChar = '';
    hasEmittedAny = false;
    consecutiveNewlines = 0;
  };

  const emitRaw = (
    controller: TransformStreamDefaultController<UIMessageChunk>,
    id: string,
    delta: string
  ) => {
    if (!delta) return;
    if (delta === '\n') {
      if (!hasEmittedAny || consecutiveNewlines >= 2) return;
      consecutiveNewlines += 1;
      lastEmittedChar = '\n';
      controller.enqueue({ type: 'text-delta', id, delta });
      return;
    }
    const chars = Array.from(delta);
    lastEmittedChar = chars[chars.length - 1] ?? lastEmittedChar;
    hasEmittedAny = true;
    consecutiveNewlines = 0;
    emittedOnCurrentLine = true;
    controller.enqueue({ type: 'text-delta', id, delta });
  };

  const flushLine = (
    controller: TransformStreamDefaultController<UIMessageChunk>,
    id: string,
    hasTrailingNewline: boolean
  ) => {
    const line = pending;
    pending = '';
    const wasEmitted = emittedOnCurrentLine;
    atLineStart = true;
    holdingRestOfLine = false;

    if (!wasEmitted && CODE_FENCE_RE.test(line)) {
      inCodeFence = !inCodeFence;
      emittedOnCurrentLine = false;
      return;
    }

    if (inCodeFence) {
      const cleaned = line.replace(/[ \t]+$/g, '');
      if (cleaned) emitRaw(controller, id, cleaned);
      if (hasTrailingNewline) emitRaw(controller, id, '\n');
      emittedOnCurrentLine = false;
      return;
    }

    if (wasEmitted) {
      const cleaned = stripMarkdownInline(line, lastEmittedChar).replace(/[ \t]+$/g, '');
      if (cleaned) emitRaw(controller, id, cleaned);
      if (hasTrailingNewline) emitRaw(controller, id, '\n');
      emittedOnCurrentLine = false;
      return;
    }

    const cleaned = stripMarkdownLine(line);
    if (cleaned === null) {
      emittedOnCurrentLine = false;
      return;
    }
    if (cleaned) {
      emitRaw(controller, id, cleaned);
    }
    if (hasTrailingNewline) {
      emitRaw(controller, id, '\n');
    }
    emittedOnCurrentLine = false;
  };

  const processPartialPending = (
    controller: TransformStreamDefaultController<UIMessageChunk>,
    id: string
  ) => {
    if (!pending || holdingRestOfLine) return;

    if (inCodeFence) {
      if (atLineStart) {
        if (/^[ \t]{0,3}`{1,2}$/.test(pending)) return;
        if (CODE_FENCE_RE.test(pending)) {
          holdingRestOfLine = true;
          return;
        }
        atLineStart = false;
      }
      emitRaw(controller, id, pending);
      pending = '';
      return;
    }

    while (atLineStart && pending) {
      if (isPotentialLineStartPrefix(pending)) return;

      if (CODE_FENCE_RE.test(pending)) {
        holdingRestOfLine = true;
        return;
      }

      // Hold potential HR or table row until line end
      if (
        /^[ \t]{0,3}(?:-[ \t]*){3,}/.test(pending) ||
        /^[ \t]{0,3}(?:\*[ \t]*){3,}/.test(pending) ||
        /^[ \t]{0,3}(?:_[ \t]*){3,}/.test(pending) ||
        /^[ \t]*\|/.test(pending)
      ) {
        holdingRestOfLine = true;
        return;
      }

      // Blockquote prefix (> )
      const quoteMatch = pending.match(/^[ \t]*>[ \t]?/);
      if (quoteMatch) {
        pending = pending.slice(quoteMatch[0].length);
        continue;
      }

      // Heading prefix (# Title)
      const headingMatch = pending.match(/^[ \t]{0,3}#{1,6}[ \t]+/);
      if (headingMatch) {
        pending = pending.slice(headingMatch[0].length);
        atLineStart = false;
        break;
      }

      // Unordered bullet prefix (- item, * item, + item, • item)
      const bulletMatch = pending.match(/^[ \t]*[-*+•][ \t]+/);
      if (bulletMatch) {
        pending = pending.slice(bulletMatch[0].length);
        atLineStart = false;
        break;
      }

      // Not any block-level markdown prefix
      atLineStart = false;
      break;
    }

    if (atLineStart || holdingRestOfLine || !pending) return;

    const triggerIdx = pending.search(INLINE_TRIGGER_RE);
    if (triggerIdx === -1) {
      emitRaw(controller, id, pending);
      pending = '';
      return;
    }

    // Flush everything safely before the trigger (keeping 1 char before trigger for lookbehind safety)
    const safePrefixLen = Math.max(0, triggerIdx - 1);
    if (safePrefixLen > 0) {
      emitRaw(controller, id, pending.slice(0, safePrefixLen));
      pending = pending.slice(safePrefixLen);
    }
    holdingRestOfLine = true;
  };

  return new TransformStream<UIMessageChunk, UIMessageChunk>({
    transform(chunk, controller) {
      if (chunk.type === 'text-start') {
        activeTextId = chunk.id;
        resetTextState();
        controller.enqueue(chunk);
        return;
      }

      if (chunk.type === 'text-delta' && activeTextId === chunk.id) {
        const normalized = chunk.delta.replace(/\r\n?/g, '\n');
        const parts = normalized.split('\n');
        for (let i = 0; i < parts.length; i += 1) {
          pending += parts[i]!;
          if (i < parts.length - 1) {
            flushLine(controller, chunk.id, true);
          } else {
            processPartialPending(controller, chunk.id);
          }
        }
        return;
      }

      if (chunk.type === 'text-end' && activeTextId === chunk.id) {
        if (pending) {
          flushLine(controller, chunk.id, false);
        }
        activeTextId = null;
        resetTextState();
        controller.enqueue(chunk);
        return;
      }

      controller.enqueue(chunk);
    }
  });
}
