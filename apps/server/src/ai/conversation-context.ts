import type { ModelMessage } from 'ai';
import type { ConversationMessage } from '@companion/protocol';

/**
 * T3 Code / modern-agent-inspired layered context budgeting & heavy-payload pruning:
 * 1. Short-term hot window bounded by BOTH message count AND token budget
 * 2. Cross-turn pruning of old multimodal payloads and oversized historical texts
 * 3. In-turn `prepareStep` pruning of older reasoning blocks, heavy tool outputs,
 *    and earlier-turn inline media while preserving strict tool-call pairing
 * 4. Cursor-based rolling compaction batch selection
 */

export const MAX_HOT_WINDOW_MESSAGES = 30;
export const MIN_HOT_WINDOW_MESSAGES = 8;
export const MIN_CONTINUITY_AFTER_COMPACTION = 6;
export const MAX_HOT_WINDOW_TOKENS = 10_000;

export const FULL_MEDIA_MSG_LIMIT = 2;
export const FULL_MEDIA_RECENCY_WINDOW = 10;

export const FULL_TEXT_RECENT_MESSAGES = 6;
export const RECENT_MSG_MAX_CHARS = 6_000;
export const OLDER_MSG_MAX_CHARS = 900;

export const KEEP_RECENT_TOOL_MESSAGES = 2;
export const HEAVY_TOOL_RESULT_CHARS = 1_200;

export const COMPACTION_KEEP_RECENT = 12;
export const COMPACTION_TRIGGER_DELTA = 14;
export const COMPACTION_TRIGGER_TOKENS = 8_000;
export const MANUAL_COMPACTION_KEEP_RECENT = 6;

const VIDEO_SENTINEL_RE = /^__COMPANION_VIDEO_PART__:.+__$/;

/**
 * Fast bilingual (CJK + Latin/JSON) token estimator.
 * Chinese/CJK characters average ~0.75 tokens; ASCII/Latin averages ~0.28 tokens.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1;
    }
  }
  const otherCount = text.length - cjkCount;
  return Math.max(1, Math.ceil(cjkCount * 0.75 + otherCount * 0.28));
}

export function estimateConversationMessageTokens(
  msg: Pick<ConversationMessage, 'content' | 'attachments'>,
  includeFullMedia: boolean
): number {
  let tokens = 8 + estimateTextTokens(msg.content);
  for (const att of msg.attachments ?? []) {
    if (includeFullMedia) {
      tokens += att.kind === 'video' ? 800 : 280;
    } else {
      tokens += 24;
    }
  }
  return tokens;
}

export interface HotWindowSelection {
  messages: ConversationMessage[];
  /** Indices inside `messages` whose customer media attachments should be passed in full */
  keepFullMediaIndices: Set<number>;
  estimatedTokens: number;
  truncatedByBudget: boolean;
}

export function selectHotWindowMessages(
  recentMessages: ConversationMessage[],
  options?: {
    summarizedUpToMessageId?: string | null;
    maxMessages?: number;
    minMessages?: number;
    maxTokens?: number;
    fullMediaMsgLimit?: number;
    fullMediaRecencyWindow?: number;
  }
): HotWindowSelection {
  const maxMessages = options?.maxMessages ?? MAX_HOT_WINDOW_MESSAGES;
  const minMessages = options?.minMessages ?? MIN_HOT_WINDOW_MESSAGES;
  const maxTokens = options?.maxTokens ?? MAX_HOT_WINDOW_TOKENS;
  const fullMediaLimit = options?.fullMediaMsgLimit ?? FULL_MEDIA_MSG_LIMIT;
  const fullMediaRecencyWindow = options?.fullMediaRecencyWindow ?? FULL_MEDIA_RECENCY_WINDOW;

  const dialog = recentMessages.filter(
    m => m.role === 'customer' || m.role === 'assistant' || m.role === 'human_agent'
  );
  if (dialog.length === 0) {
    return {
      messages: [],
      keepFullMediaIndices: new Set(),
      estimatedTokens: 0,
      truncatedByBudget: false
    };
  }

  // Respect rolling-summary cursor when present so already-summarized early turns aren't duplicated,
  // while guaranteeing a short continuity floor right after compaction.
  let candidates = dialog;
  const cursorId = options?.summarizedUpToMessageId ?? null;
  if (cursorId) {
    const cursorIdx = dialog.findIndex(m => m.id === cursorId);
    if (cursorIdx >= 0) {
      const afterCursor = dialog.slice(cursorIdx + 1);
      candidates =
        afterCursor.length >= MIN_CONTINUITY_AFTER_COMPACTION
          ? afterCursor
          : dialog.slice(-Math.min(dialog.length, MIN_CONTINUITY_AFTER_COMPACTION));
    }
  }

  // First cap by maxMessages
  let truncatedByBudget = false;
  if (candidates.length > maxMessages) {
    candidates = candidates.slice(-maxMessages);
    truncatedByBudget = true;
  }

  // Pre-compute which candidate indices are eligible for full media payloads
  const recencyCutoffIdx = Math.max(0, candidates.length - fullMediaRecencyWindow);
  const eligibleMediaIndices: number[] = [];
  for (let i = recencyCutoffIdx; i < candidates.length; i += 1) {
    const m = candidates[i]!;
    if (m.role === 'customer' && m.attachments.length > 0) {
      eligibleMediaIndices.push(i);
    }
  }
  const candidateFullMediaSet = new Set(eligibleMediaIndices.slice(-fullMediaLimit));

  // Walk backward accumulating messages within token budget (respecting minMessages floor)
  const chosen: ConversationMessage[] = [];
  const chosenOriginalIndices: number[] = [];
  let totalTokens = 0;

  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const m = candidates[i]!;
    const idxFromEnd = candidates.length - 1 - i;
    const effectiveContent = pruneHistoricalText(m.content, idxFromEnd);
    const keepMedia = candidateFullMediaSet.has(i);
    const cost = estimateConversationMessageTokens(
      { content: effectiveContent, attachments: m.attachments },
      keepMedia
    );

    if (chosen.length >= minMessages && totalTokens + cost > maxTokens) {
      truncatedByBudget = true;
      break;
    }
    chosen.push(m);
    chosenOriginalIndices.push(i);
    totalTokens += cost;
  }

  chosen.reverse();
  chosenOriginalIndices.reverse();

  const keepFullMediaIndices = new Set<number>();
  for (let outIdx = 0; outIdx < chosenOriginalIndices.length; outIdx += 1) {
    if (candidateFullMediaSet.has(chosenOriginalIndices[outIdx]!)) {
      keepFullMediaIndices.add(outIdx);
    }
  }

  return {
    messages: chosen,
    keepFullMediaIndices,
    estimatedTokens: totalTokens,
    truncatedByBudget
  };
}

/**
 * Head+tail pruning for oversized historical text messages beyond the most recent turns.
 */
export function pruneHistoricalText(content: string, idxFromEnd: number): string {
  if (!content) return '';
  if (idxFromEnd < FULL_TEXT_RECENT_MESSAGES) {
    if (content.length <= RECENT_MSG_MAX_CHARS) return content;
    const omitted = content.length - RECENT_MSG_MAX_CHARS;
    return `${content.slice(0, RECENT_MSG_MAX_CHARS)}\n…[消息过长，尾部截断 ${omitted} 字]`;
  }

  if (content.length <= OLDER_MSG_MAX_CHARS) return content;
  const headChars = 560;
  const tailChars = 220;
  const omitted = content.length - headChars - tailChars;
  return `${content.slice(0, headChars).trimEnd()}\n…[已折叠早期长文 ${omitted} 字，如需核对原话可调用 search_conversation_history]…\n${content.slice(-tailChars).trimStart()}`;
}

function safeJsonSize(val: unknown): number {
  if (typeof val === 'string') return val.length;
  try {
    return JSON.stringify(val).length;
  } catch {
    return 0;
  }
}

function foldHeavyToolJson(
  toolName: string,
  value: Record<string, unknown>,
  originalChars: number
): Record<string, unknown> {
  if (toolName === 'read_full_doc') {
    const md = typeof value.contentMarkdown === 'string' ? value.contentMarkdown : '';
    const mediaRefs = Array.isArray(value.mediaRefs) ? value.mediaRefs : [];
    return {
      docId: value.docId ?? null,
      title: value.title ?? '',
      scopeTag: value.scopeTag ?? '',
      tags: Array.isArray(value.tags) ? value.tags : [],
      pruned: true,
      originalChars,
      mediaRefCount: mediaRefs.length,
      preview: md.slice(0, 320),
      note: `早期步骤已通读《${String(value.title ?? '')}》（原文约 ${md.length} 字，已折叠以节省上下文；如需复核细节可再次调用 read_full_doc）`
    };
  }

  if (toolName === 'search_docs' && Array.isArray(value.hits)) {
    return {
      pruned: true,
      originalChars,
      hitCount: value.hits.length,
      hits: value.hits.slice(0, 5).map(raw => {
        const h = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const content = typeof h.content === 'string' ? h.content : '';
        return {
          docId: h.docId ?? null,
          docTitle: h.docTitle ?? '',
          headingPath: h.headingPath ?? '',
          score: h.score ?? null,
          mediaRefCount: Array.isArray(h.mediaRefs) ? h.mediaRefs.length : 0,
          snippet: content.slice(0, 120)
        };
      }),
      note: '早期步骤的文档检索正文已折叠，保留文档 ID 与标题摘要'
    };
  }

  if (toolName === 'search_qa' && Array.isArray(value.hits)) {
    return {
      pruned: true,
      originalChars,
      hitCount: value.hits.length,
      hits: value.hits.slice(0, 4).map(raw => {
        const h = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const answer = typeof h.answer === 'string' ? h.answer : '';
        return {
          id: h.id ?? null,
          question: h.question ?? '',
          score: h.score ?? null,
          answerPreview: answer.slice(0, 140)
        };
      }),
      note: '早期步骤的 Q&A 检索全文已折叠，保留命中的问答概要'
    };
  }

  if (toolName === 'inspect_doc_media') {
    const visualContent = typeof value.visualContent === 'string' ? value.visualContent : '';
    return {
      pruned: true,
      originalChars,
      inspectedCount: value.inspectedCount ?? 0,
      items: Array.isArray(value.items) ? value.items : [],
      visualContentPreview: visualContent.slice(0, 380),
      note: `早期步骤的文档看图识别结果已折叠（原长 ${visualContent.length} 字）`
    };
  }

  if (toolName === 'verify_project_status' && Array.isArray(value.results)) {
    return {
      pruned: true,
      originalChars,
      checkedAtBeijing: value.checkedAtBeijing ?? '',
      results: value.results.map(raw => {
        const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        return {
          projectName: r.projectName ?? '',
          statusHint: r.statusHint ?? '',
          summary: r.summary ?? ''
        };
      }),
      note: '早期步骤的项目状态核验明细已折叠，保留每个项目的核心核验结论'
    };
  }

  if (toolName === 'search_conversation_history' && Array.isArray(value.hits)) {
    return {
      pruned: true,
      originalChars,
      totalMatched: value.totalMatched ?? value.hits.length,
      hits: value.hits.slice(0, 6).map(raw => {
        const h = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const content = typeof h.content === 'string' ? h.content : '';
        return {
          role: h.role ?? '',
          createdAt: h.createdAt ?? '',
          preview: content.slice(0, 120)
        };
      }),
      note: '早期步骤的历史消息检索正文已折叠，保留摘要'
    };
  }

  const rawText = JSON.stringify(value);
  return {
    pruned: true,
    originalChars,
    preview: rawText.slice(0, 360),
    note: `早期步骤工具 ${toolName} 返回体过大（约 ${originalChars} 字），已折叠以节省上下文`
  };
}

/**
 * T3 Code / Claude Code-style in-turn heavy payload pruner designed for Vercel AI SDK `prepareStep`.
 *
 * Keeps:
 * - Strict tool_call / tool_result ID pairing intact (never breaks OpenAI/Anthropic schemas)
 * - The latest `keepRecentToolMessages` (default 2) tool messages untouched
 * - The latest user message (current turn) completely untouched (including its images/videos)
 *
 * Prunes:
 * - Older assistant `reasoning` / `reasoning-file` blocks before the latest message
 * - Older heavy `tool-result` outputs (> 1200 chars) folded in-place into tool-aware stubs
 * - Earlier-turn inline multimodal parts (images / video sentinels) when `stepNumber >= 2`
 */
export function pruneStepMessages(
  messages: ModelMessage[],
  options?: {
    stepNumber?: number;
    keepRecentToolMessages?: number;
    heavyToolResultChars?: number;
  }
): ModelMessage[] {
  if (messages.length === 0) return messages;

  const stepNumber = options?.stepNumber ?? 0;
  const keepRecentTools = options?.keepRecentToolMessages ?? KEEP_RECENT_TOOL_MESSAGES;
  const heavyThreshold = options?.heavyToolResultChars ?? HEAVY_TOOL_RESULT_CHARS;

  const toolMsgIndices: number[] = [];
  let lastUserIdx = -1;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]!;
    if (m.role === 'tool') toolMsgIndices.push(i);
    if (m.role === 'user') lastUserIdx = i;
  }
  const keepToolSet = new Set(toolMsgIndices.slice(-keepRecentTools));

  return messages.map((msg, idx) => {
    // 1. Strip reasoning parts from earlier assistant steps (not the newest message)
    if (
      msg.role === 'assistant' &&
      idx < messages.length - 1 &&
      Array.isArray(msg.content)
    ) {
      const hasReasoning = msg.content.some(
        p => p.type === 'reasoning' || (p as { type?: string }).type === 'reasoning-file'
      );
      if (hasReasoning) {
        const nextParts = msg.content.filter(
          p => p.type !== 'reasoning' && (p as { type?: string }).type !== 'reasoning-file'
        );
        if (nextParts.length > 0) {
          return { ...msg, content: nextParts } as ModelMessage;
        }
      }
      return msg;
    }

    // 2. Fold heavy older tool-result outputs in-place while keeping toolCallId / toolName intact
    if (msg.role === 'tool' && !keepToolSet.has(idx) && Array.isArray(msg.content)) {
      let changed = false;
      const nextParts = msg.content.map(part => {
        if (part.type !== 'tool-result') return part;
        const output = part.output;
        if (!output) return part;

        if (output.type === 'json') {
          const size = safeJsonSize(output.value);
          if (size <= heavyThreshold) return part;
          changed = true;
          const folded =
            output.value && typeof output.value === 'object' && !Array.isArray(output.value)
              ? foldHeavyToolJson(part.toolName, output.value as Record<string, unknown>, size)
              : {
                  pruned: true,
                  originalChars: size,
                  preview: JSON.stringify(output.value).slice(0, 360),
                  note: `早期步骤工具 ${part.toolName} 返回体已折叠`
                };
          return {
            ...part,
            output: {
              ...output,
              value: folded as typeof output.value
            }
          };
        }

        if (output.type === 'text') {
          if (output.value.length <= heavyThreshold) return part;
          changed = true;
          return {
            ...part,
            output: {
              ...output,
              value: `${output.value.slice(0, 380)}\n…[已折叠早期工具 ${part.toolName} 输出，原长 ${output.value.length} 字]…`
            }
          };
        }

        return part;
      });

      return changed ? ({ ...msg, content: nextParts } as ModelMessage) : msg;
    }

    // 3. On deep tool loops (step >= 2), fold inline images/videos in EARLIER-turn user messages
    //    (never touch the latest user message so current-turn visual diagnosis stays intact)
    if (
      stepNumber >= 2 &&
      msg.role === 'user' &&
      idx < lastUserIdx &&
      Array.isArray(msg.content)
    ) {
      let hasHeavyMedia = false;
      const nextParts = msg.content.map(part => {
        if (part.type === 'image' || part.type === 'file') {
          hasHeavyMedia = true;
          return {
            type: 'text' as const,
            text: '[前序轮次图片/文件附件已折叠以节省多步推理上下文]'
          };
        }
        if (part.type === 'text' && VIDEO_SENTINEL_RE.test(part.text.trim())) {
          hasHeavyMedia = true;
          return {
            type: 'text' as const,
            text: '[前序轮次视频附件已折叠以节省多步推理上下文]'
          };
        }
        return part;
      });
      return hasHeavyMedia ? ({ ...msg, content: nextParts } as ModelMessage) : msg;
    }

    return msg;
  });
}

export interface CompactionBatchPlan {
  shouldCompact: boolean;
  reason: 'auto_message_threshold' | 'auto_token_threshold' | 'manual_force' | 'not_needed';
  toCompact: ConversationMessage[];
  keptRecentCount: number;
  uncompactedCount: number;
  uncompactedTokens: number;
  nextCursorMessageId: string | null;
}

/**
 * Decides whether a conversation should run rolling compaction and slices the exact
 * chronological batch to fold into `rollingSummary` while leaving the newest turns verbatim.
 */
export function selectCompactionBatch(
  chronologicalMessages: ConversationMessage[],
  summarizedUpToMessageId: string | null,
  options?: {
    force?: boolean;
    keepRecent?: number;
    triggerDelta?: number;
    triggerTokens?: number;
  }
): CompactionBatchPlan {
  const force = Boolean(options?.force);
  const keepRecent =
    options?.keepRecent ?? (force ? MANUAL_COMPACTION_KEEP_RECENT : COMPACTION_KEEP_RECENT);
  const triggerDelta = options?.triggerDelta ?? COMPACTION_TRIGGER_DELTA;
  const triggerTokens = options?.triggerTokens ?? COMPACTION_TRIGGER_TOKENS;

  const dialog = chronologicalMessages.filter(
    m => m.role === 'customer' || m.role === 'assistant' || m.role === 'human_agent'
  );

  let uncompacted = dialog;
  if (summarizedUpToMessageId) {
    const cursorIdx = dialog.findIndex(m => m.id === summarizedUpToMessageId);
    if (cursorIdx >= 0) {
      uncompacted = dialog.slice(cursorIdx + 1);
    }
  }

  let uncompactedTokens = 0;
  for (const m of uncompacted) {
    uncompactedTokens += estimateConversationMessageTokens(m, false);
  }

  if (force) {
    if (uncompacted.length < keepRecent + 2) {
      return {
        shouldCompact: false,
        reason: 'not_needed',
        toCompact: [],
        keptRecentCount: uncompacted.length,
        uncompactedCount: uncompacted.length,
        uncompactedTokens,
        nextCursorMessageId: summarizedUpToMessageId
      };
    }
    const toCompact = uncompacted.slice(0, uncompacted.length - keepRecent);
    return {
      shouldCompact: true,
      reason: 'manual_force',
      toCompact,
      keptRecentCount: keepRecent,
      uncompactedCount: uncompacted.length,
      uncompactedTokens,
      nextCursorMessageId: toCompact[toCompact.length - 1]?.id ?? summarizedUpToMessageId
    };
  }

  const hitsMessageThreshold = uncompacted.length >= keepRecent + triggerDelta;
  const hitsTokenThreshold =
    uncompacted.length >= keepRecent + 4 && uncompactedTokens >= triggerTokens;

  if (!hitsMessageThreshold && !hitsTokenThreshold) {
    return {
      shouldCompact: false,
      reason: 'not_needed',
      toCompact: [],
      keptRecentCount: uncompacted.length,
      uncompactedCount: uncompacted.length,
      uncompactedTokens,
      nextCursorMessageId: summarizedUpToMessageId
    };
  }

  const toCompact = uncompacted.slice(0, uncompacted.length - keepRecent);
  return {
    shouldCompact: true,
    reason: hitsMessageThreshold ? 'auto_message_threshold' : 'auto_token_threshold',
    toCompact,
    keptRecentCount: keepRecent,
    uncompactedCount: uncompacted.length,
    uncompactedTokens,
    nextCursorMessageId: toCompact[toCompact.length - 1]?.id ?? summarizedUpToMessageId
  };
}
