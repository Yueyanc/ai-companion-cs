import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { streamText } from 'ai';
import type {
  CreateQaInput,
  MessageAttachment,
  QaEntry,
  QaRiskLevel,
  QaSourceEvidence
} from '@companion/protocol';
import type { LlmConfig } from '../ai/companion-agent.js';
import { describeMediaWithMultimodalLlm } from '../ai/multimodal-provider.js';
import { stripMarkdownToPlainText } from '../ai/wecom-plain-text.js';
import type { MediaStore } from '../services/media-store.js';
import type { FetchedFeishuChatMessage } from './feishu-sync-client.js';

export interface SourceChatMessage {
  messageId?: string;
  senderName?: string;
  sentAt?: string | null;
  content: string;
  chatId?: string;
  chatName?: string;
  attachments?: MessageAttachment[];
}

export interface ExtractedQaCandidate {
  question: string;
  altQuestions: string[];
  answer: string;
  scopeTag: string;
  riskLevel: QaRiskLevel;
  confidence: number;
  ttlHours: number | null;
  expiresAt: string | null;
  sourceOccurredAt: string | null;
  sourceEvidence: QaSourceEvidence[];
  sanitizationNotes: string;
  reason: string;
}

export interface CurationDecision {
  action: 'ignore' | 'add' | 'update' | 'supersede';
  targetQaId?: string;
  mergedQuestion?: string;
  mergedAltQuestions?: string[];
  mergedAnswer?: string;
  mergedScopeTag?: string;
  reason: string;
}

export interface DocConflictItem {
  qaId: string;
  reason: string;
}

export interface QaDistillerProgressEvent {
  level: 'debug' | 'info' | 'warn' | 'error';
  stage: string;
  message: string;
  detail?: string;
  batchIndex?: number;
  totalBatches?: number;
}

const HIGH_RISK_PATTERN =
  /(单价|价格|报价|佣金|分成|提现|结算|打款|回填|归因|扣量|漏单|封号|违规词|红线|退款|退费|\d+\s*(元|块|美金|\$|%|天结算))/i;
const MEDIUM_RISK_PATTERN = /(报备|开白|白名单|通道|暂停|维护|下线|上线|规则调整|最新通知)/i;
/**
 * Only explicitly short-lived / transient incidents or bounded notices get an automatic relative TTL.
 * Indefinite status changes ("即日起暂停推广，上线另行通知") must stay active until superseded.
 */
const TRANSIENT_NOTICE_PATTERN =
  /(今天|今日|今晚|明天|明日|临时|系统维护|升级维护|维护中|顺延|节假日|国庆|春节|本周|暂缓更新|暂时无法|延迟未到账|故障|抖动|预计.*(?:恢复|修复))/i;
const INDEFINITE_STATUS_PATTERN = /(另行通知|恢复.*通知|重新上线.*通知|长期有效|即日起.*(?:下线|停止|暂停))/i;

const CN_TZ_OFFSET_MS = 8 * 3_600_000;

function normalizeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s，。！？、,.!?;；:："'“”‘’()（）【】[\]]+/g, '')
    .trim();
}

export function formatBeijingDateTime(iso: string | Date | number): string {
  const ms = typeof iso === 'number' ? iso : iso instanceof Date ? iso.getTime() : Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso);
  const d = new Date(ms + CN_TZ_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function parseDateToIso(raw: unknown, endOfDayIfDateOnly = false): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const str = String(raw).trim();
  if (!str || /^null$/i.test(str)) return null;

  // Date-only: YYYY-MM-DD or YYYY/MM/DD
  const dateOnly = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = String(Number(dateOnly[2])).padStart(2, '0');
    const d = String(Number(dateOnly[3])).padStart(2, '0');
    const time = endOfDayIfDateOnly ? '23:59:59' : '00:00:00';
    const parsed = Date.parse(`${y}-${m}-${d}T${time}+08:00`);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }

  // Local datetime without timezone: YYYY-MM-DD HH:mm(:ss)?
  const localDt = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (localDt) {
    const y = Number(localDt[1]);
    const m = String(Number(localDt[2])).padStart(2, '0');
    const d = String(Number(localDt[3])).padStart(2, '0');
    const hh = String(Number(localDt[4])).padStart(2, '0');
    const mm = String(Number(localDt[5])).padStart(2, '0');
    const ss = String(Number(localDt[6] ?? '0')).padStart(2, '0');
    const parsed = Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }

  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function inferRiskLevel(text: string): QaRiskLevel {
  if (HIGH_RISK_PATTERN.test(text)) return 'high';
  if (MEDIUM_RISK_PATTERN.test(text)) return 'medium';
  return 'low';
}

function inferTtlHours(text: string): number | null {
  if (!TRANSIENT_NOTICE_PATTERN.test(text)) return null;
  if (INDEFINITE_STATUS_PATTERN.test(text) && !/(维护|暂缓|延迟|升级维护|故障|抖动)/.test(text)) {
    return null;
  }
  if (/(今天|今日|今晚|今天下午|今天晚上|当天|当日)/.test(text)) return 24;
  if (/(明天|明日|48小时)/.test(text)) return 48;
  if (/(本周|周末|顺延|节假日|72小时)/.test(text)) return 72;
  return 48;
}

/**
 * Deterministic safety net: extracts an explicit end date from Chinese transient notices such as
 * "9月15日至9月20日期间升级维护" or "9月15日当天数据暂缓更新", anchored to the message's year.
 */
function inferExplicitTransientEndIso(text: string, anchorMs: number): string | null {
  const looksTransient =
    /(维护|暂缓|延迟|升级|故障|抖动|暂时无法|临时调整|顺延|节假日|异常)/.test(text);
  if (!looksTransient) return null;

  const anchorDate = new Date(anchorMs + CN_TZ_OFFSET_MS);
  const anchorYear = anchorDate.getUTCFullYear();

  // Case 1: Explicit range e.g. "9月15日至9月20日" / "9月15日-20日" / "2026年9月15日到9月20日"
  const rangeMatch = text.match(
    /(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]?\s*(?:至|到|—|-|~)\s*(?:(\d{4})年)?(?:(\d{1,2})月)?(\d{1,2})[日号]?/
  );
  if (rangeMatch) {
    const startYear = rangeMatch[1] ? Number(rangeMatch[1]) : anchorYear;
    const startMonth = Number(rangeMatch[2]);
    const endMonth = rangeMatch[5] ? Number(rangeMatch[5]) : startMonth;
    const endDay = Number(rangeMatch[6]);
    const endYear = rangeMatch[4]
      ? Number(rangeMatch[4])
      : endMonth < startMonth
        ? startYear + 1
        : startYear;
    if (endMonth >= 1 && endMonth <= 12 && endDay >= 1 && endDay <= 31) {
      return parseDateToIso(`${endYear}-${endMonth}-${endDay}`, true);
    }
  }

  // Case 2: Explicit single-day delay/outage e.g. "9月15日当天的数据暂缓更新"
  const singleDayMatch = text.match(
    /(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]?(?:当天|当日|今日|今天|晚上|下午|上午)?[^。\n]{0,18}(?:暂缓|延迟|维护|故障|异常|顺延)/
  );
  if (singleDayMatch) {
    const y = singleDayMatch[1] ? Number(singleDayMatch[1]) : anchorYear;
    const m = Number(singleDayMatch[2]);
    const d = Number(singleDayMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      const endOfDay = parseDateToIso(`${y}-${m}-${d}`, true);
      if (endOfDay) {
        // Give 24h grace past the named incident date
        return new Date(Date.parse(endOfDay) + 24 * 3_600_000).toISOString();
      }
    }
  }

  return null;
}

/**
 * Anchors expiration strictly to the event's explicit `validUntil` date or the underlying
 * message's `sourceOccurredAt` timestamp — NEVER `Date.now() + ttlHours` for historical messages!
 */
export function computeAnchoredExpiresAt(params: {
  validUntil?: string | null;
  ttlHours?: number | null;
  sourceOccurredAt?: string | null;
  combinedText: string;
  nowMs?: number;
}): string | null {
  const nowMs = params.nowMs ?? Date.now();
  const explicitValidUntil = parseDateToIso(params.validUntil, true);
  if (explicitValidUntil) return explicitValidUntil;

  const anchorMs =
    params.sourceOccurredAt && Number.isFinite(Date.parse(params.sourceOccurredAt))
      ? Date.parse(params.sourceOccurredAt)
      : nowMs;

  const inferredRangeEnd = inferExplicitTransientEndIso(params.combinedText, anchorMs);
  if (inferredRangeEnd) return inferredRangeEnd;

  if (params.ttlHours && Number.isFinite(params.ttlHours) && params.ttlHours > 0) {
    return new Date(anchorMs + params.ttlHours * 3_600_000).toISOString();
  }

  return null;
}

export function isTimestampExpired(iso: string | null | undefined, nowMs = Date.now()): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && ts <= nowMs;
}

function sanitizeOfflinePii(raw: string): { cleaned: string; notes: string[] } {
  const notes: string[] = [];
  let cleaned = stripMarkdownToPlainText(raw);
  if (/1[3-9]\d{9}/.test(cleaned)) {
    cleaned = cleaned.replace(/1[3-9]\d{9}/g, '[已脱敏手机号]');
    notes.push('已移除手机号');
  }
  if (/\b(vx|微信号?|wx)[:：]?\s*[a-zA-Z0-9_-]{5,24}/gi.test(cleaned)) {
    cleaned = cleaned.replace(/\b(vx|微信号?|wx)[:：]?\s*[a-zA-Z0-9_-]{5,24}/gi, '[已脱敏联系方式]');
    notes.push('已移除微信号');
  }
  return { cleaned: cleaned.trim(), notes };
}

function clampConfidence(val: unknown, fallback = 0.85): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Number(Math.min(1, Math.max(0, num)).toFixed(2));
}

function parseRiskLevel(val: unknown, fallbackText: string): QaRiskLevel {
  if (val === 'high' || val === 'medium' || val === 'low') return val;
  return inferRiskLevel(fallbackText);
}

function parseTtlHours(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(Math.round(num), 24 * 60);
}

function extractJsonBlock<T>(text: string, expected: 'array' | 'object'): T | null {
  const pattern = expected === 'array' ? /\[[\s\S]*\]/ : /\{[\s\S]*\}/;
  const match = text.match(pattern);
  if (!match?.[0]) return null;
  try {
    return JSON.parse(match[0]) as T;
  } catch {
    return null;
  }
}

/**
 * Parses a raw pasted chat transcript into structured `SourceChatMessage` records,
 * extracting any embedded timestamps (`[2026-09-15 10:12]`, `2026-09-15 10:12`, etc.)
 * and speaker names so pasted logs get the same temporal & provenance guarantees as Feishu chats.
 */
export function parseTranscriptToMessages(transcript: string): SourceChatMessage[] {
  const lines = transcript
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  const out: SourceChatMessage[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    let rest = lines[i]!;
    let sentAt: string | null = null;
    let senderName = '';

    // Leading bracketed timestamp: [2026-09-15 10:12] or [2026-09-15T10:12:00Z]
    const bracketTs = rest.match(/^\[([^\]]{8,32})\]\s*(.*)$/);
    if (bracketTs?.[1]) {
      const parsed = parseDateToIso(bracketTs[1], false);
      if (parsed) {
        sentAt = parsed;
        rest = bracketTs[2]?.trim() ?? '';
      }
    }

    // Leading bare timestamp: 2026-09-15 10:12 ...
    if (!sentAt) {
      const bareTs = rest.match(/^(\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?)\s+(.*)$/);
      if (bareTs?.[1]) {
        const parsed = parseDateToIso(bareTs[1], false);
        if (parsed) {
          sentAt = parsed;
          rest = bareTs[2]?.trim() ?? '';
        }
      }
    }

    // Optional sender prefix: "运营A: ..." or "张三：" (skip Q:/A:/问:/答:/通知: markers)
    const senderMatch = rest.match(/^([^:：\s]{1,20})[:：]\s*(.+)$/);
    if (
      senderMatch?.[1] &&
      senderMatch[2] &&
      !/^(?:Q|A|问|答|问题|回复|回答|通知|公告|重要通知|最新规则|更新|注意|学员问|运营答|人工运营答)$/i.test(
        senderMatch[1]
      )
    ) {
      senderName = senderMatch[1].trim();
      rest = senderMatch[2].trim();
    }

    if (!rest) continue;
    out.push({
      messageId: `line_${i + 1}`,
      senderName,
      sentAt,
      content: rest
    });
  }

  return out;
}

function buildTextBigrams(text: string): Set<string> {
  const clean = normalizeText(text);
  const grams = new Set<string>();
  for (let i = 0; i < clean.length - 1; i += 1) {
    grams.add(clean.slice(i, i + 2));
  }
  const words = text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
  for (const w of words) grams.add(w);
  return grams;
}

function toEvidenceItem(msg: SourceChatMessage): QaSourceEvidence {
  const chatId = msg.chatId?.trim() || undefined;
  const chatName = msg.chatName?.trim() || undefined;
  return {
    messageId: (msg.messageId ?? '').trim(),
    senderName: (msg.senderName ?? '').trim(),
    sentAt: msg.sentAt ? parseDateToIso(msg.sentAt, false) ?? msg.sentAt : null,
    content: msg.content.trim().slice(0, 1200),
    ...(chatId ? { chatId } : {}),
    ...(chatName ? { chatName } : {}),
    attachments: (msg.attachments ?? []).slice(0, 4)
  };
}

function resolveCandidateEvidence(
  messages: SourceChatMessage[],
  rawEvidenceIds: unknown,
  candidateText: string
): QaSourceEvidence[] {
  if (messages.length === 0) return [];

  const pickedIndices: number[] = [];
  const seen = new Set<number>();

  if (Array.isArray(rawEvidenceIds)) {
    for (const rawId of rawEvidenceIds) {
      const str = String(rawId ?? '').trim();
      const idxMatch = str.match(/^M?(\d+)$/i);
      if (idxMatch?.[1]) {
        const idx = Number(idxMatch[1]) - 1;
        if (idx >= 0 && idx < messages.length && !seen.has(idx)) {
          seen.add(idx);
          pickedIndices.push(idx);
        }
        continue;
      }
      const byMsgId = messages.findIndex(m => m.messageId && m.messageId === str);
      if (byMsgId >= 0 && !seen.has(byMsgId)) {
        seen.add(byMsgId);
        pickedIndices.push(byMsgId);
      }
    }
  }

  // Fallback: match the highest-overlap source messages deterministically if LLM omitted evidenceIds
  if (pickedIndices.length === 0) {
    const targetGrams = buildTextBigrams(candidateText);
    const scored = messages
      .map((msg, idx) => {
        const msgGrams = buildTextBigrams(msg.content);
        let overlap = 0;
        for (const g of msgGrams) {
          if (targetGrams.has(g)) overlap += 1;
        }
        const denom = Math.max(1, Math.min(targetGrams.size, msgGrams.size));
        return { idx, score: overlap / denom, overlap };
      })
      .filter(s => s.overlap >= 2)
      .sort((a, b) => b.score - a.score || b.overlap - a.overlap)
      .slice(0, 3);
    for (const s of scored) {
      pickedIndices.push(s.idx);
    }
  }

  pickedIndices.sort((a, b) => a - b);
  return pickedIndices.slice(0, 6).map(idx => toEvidenceItem(messages[idx]!));
}

function pickLatestIso(dates: Array<string | null | undefined>): string | null {
  let bestMs = -Infinity;
  let bestIso: string | null = null;
  for (const raw of dates) {
    if (!raw) continue;
    const iso = parseDateToIso(raw, false);
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = iso;
    }
  }
  return bestIso;
}

const TRANSIENT_LLM_ERROR_RE =
  /NATIVE_STREAM_RESET|Gateway recovery is exhausted|Generation ended without output|stream reset|empty response|Cannot connect to API|other side closed|socket disconnected|TLS connection|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|ENOTFOUND|EAI_AGAIN|UND_ERR_|terminated|socket hang up|fetch failed|overloaded|temporarily unavailable|bad gateway|gateway timeout|rate limit|too many requests/i;

const NON_SPLITTABLE_UPSTREAM_OUTAGE_RE =
  /No available accounts|no available channel|insufficient[_\s-]*quota|quota exceeded|invalid[_\s-]*api[_\s-]*key|account.*exhausted|model[_\s-]*not[_\s-]*found/i;

function extractUpstreamErrorDetail(err: unknown): {
  status?: number;
  upstreamMessage: string;
  rawMessage: string;
} {
  if (!err || typeof err !== 'object') {
    const s = String(err ?? '');
    return { upstreamMessage: s, rawMessage: s };
  }
  const rec = err as {
    statusCode?: number;
    status?: number;
    message?: string;
    responseBody?: string;
    data?: { error?: { message?: string } };
    cause?: unknown;
  };
  const status = typeof rec.statusCode === 'number' ? rec.statusCode : rec.status;
  const rawMessage = err instanceof Error ? err.message : String(rec.message ?? '');
  let upstreamMessage = rec.data?.error?.message?.trim() ?? '';

  if (!upstreamMessage && typeof rec.responseBody === 'string' && rec.responseBody.trim()) {
    try {
      const parsed = JSON.parse(rec.responseBody) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof parsed.error === 'string') {
        upstreamMessage = parsed.error.trim();
      } else if (parsed.error && typeof parsed.error.message === 'string') {
        upstreamMessage = parsed.error.message.trim();
      } else if (typeof parsed.message === 'string') {
        upstreamMessage = parsed.message.trim();
      }
    } catch {
      upstreamMessage = rec.responseBody.trim().slice(0, 180);
    }
  }

  if (!upstreamMessage && rec.cause && rec.cause !== err) {
    const inner = extractUpstreamErrorDetail(rec.cause);
    return {
      status: status ?? inner.status,
      upstreamMessage: inner.upstreamMessage,
      rawMessage: rawMessage || inner.rawMessage
    };
  }

  return { status, upstreamMessage, rawMessage };
}

/**
 * Detects upstream pool/account/quota/auth outages where splitting a batch into smaller halves
 * cannot help and would only spam the gateway with doomed retries.
 */
export function isNonSplittableUpstreamOutage(err: unknown): boolean {
  const { status, upstreamMessage, rawMessage } = extractUpstreamErrorDetail(err);
  if (status === 401 || status === 402 || status === 403 || status === 404) return true;
  const combined = `${upstreamMessage}\n${rawMessage}`;
  return NON_SPLITTABLE_UPSTREAM_OUTAGE_RE.test(combined);
}

/**
 * Formats an upstream LLM / gateway error into a concise, actionable Chinese error message
 * WITHOUT leaking the serialized prompt or request payload.
 */
export function formatLlmUpstreamError(err: unknown): string {
  const { status, upstreamMessage, rawMessage } = extractUpstreamErrorDetail(err);
  const detail = (upstreamMessage || rawMessage || '未知错误')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);

  if (/No available accounts|no available channel/i.test(`${upstreamMessage}\n${rawMessage}`)) {
    return `上游大模型网关暂无可用账号（HTTP ${status ?? 503}：No available accounts），请稍后重试或在「系统设置 → 大模型」切换可用渠道/模型`;
  }
  if (status === 401 || status === 403 || /invalid[_\s-]*api[_\s-]*key/i.test(detail)) {
    return `大模型 API Key 无效或无权限（HTTP ${status ?? 401}），请检查「系统设置 → 大模型」配置`;
  }
  if (status === 402 || /insufficient[_\s-]*quota|quota exceeded/i.test(detail)) {
    return `大模型账号额度不足（HTTP ${status ?? 402}），请充值或切换其他模型渠道`;
  }
  if (status === 429 || /rate limit|too many requests/i.test(detail)) {
    return `上游大模型触发限流（HTTP 429），请等待几秒后重试`;
  }
  if (/socket disconnected|TLS connection/i.test(`${upstreamMessage}\n${rawMessage}`)) {
    return `与大模型网关建立 TLS 连接时网络瞬断（${detail}），通常为代理抖动或连接重置，已自动支持重试`;
  }
  if (/other side closed|UND_ERR_SOCKET/i.test(`${upstreamMessage}\n${rawMessage}`)) {
    return `大模型网关提前断开了连接（${detail}），常见于反代读超时或上游瞬断`;
  }
  if (typeof status === 'number' && status >= 500) {
    return `上游大模型网关异常（HTTP ${status}：${detail}），请稍后重试或切换模型渠道`;
  }
  return detail || 'AI 消化失败，请稍后重试';
}

/**
 * Detects transient upstream LLM / proxy gateway failures (including HTTP/2 stream resets
 * that some gateways wrap inside HTTP 400 responses, which the AI SDK won't retry on its own).
 */
export function isTransientLlmGatewayError(err: unknown): boolean {
  if (!err) return false;
  const rec = err as {
    statusCode?: number;
    status?: number;
    message?: string;
    responseBody?: string;
    cause?: unknown;
  };
  const status = rec.statusCode ?? rec.status;
  if (
    status === 408 ||
    status === 429 ||
    (typeof status === 'number' && status >= 500 && status <= 599)
  ) {
    return true;
  }
  const combinedText = [
    err instanceof Error ? err.message : String(err),
    typeof rec.responseBody === 'string' ? rec.responseBody : ''
  ].join('\n');
  if (TRANSIENT_LLM_ERROR_RE.test(combinedText)) return true;
  if (rec.cause && rec.cause !== err) {
    return isTransientLlmGatewayError(rec.cause);
  }
  return false;
}

/**
 * Splits a long document / FAQ message sequence into sequential LLM-friendly batches,
 * preferring clean break points right before section headings or Q:/问: lines so Q&A pairs
 * are never split across batch boundaries.
 */
export function splitMessagesIntoDocumentBatches(
  messages: SourceChatMessage[],
  maxMsgsPerBatch = 28,
  maxCharsPerBatch = 3500,
  maxBatches = 20
): SourceChatMessage[][] {
  const batches: SourceChatMessage[][] = [];
  const isBoundaryLine = (text: string) =>
    /^(?:#{1,4}\s|[一二三四五六七八九十]+[、.．]|Q[:：]|问[:：]|问题[:：])/i.test(text.trim());

  let start = 0;
  while (start < messages.length && batches.length < maxBatches) {
    let end = start;
    let chars = 0;
    let lastBoundary = -1;

    while (end < messages.length) {
      const len = (messages[end]?.content.length ?? 0) + 32;
      if (end > start && (end - start >= maxMsgsPerBatch || chars + len > maxCharsPerBatch)) {
        break;
      }
      if (end > start + 8 && isBoundaryLine(messages[end]?.content ?? '')) {
        lastBoundary = end;
      }
      chars += len;
      end += 1;
    }

    if (end < messages.length && lastBoundary > start + 8) {
      end = lastBoundary;
    }
    if (end <= start) {
      end = Math.min(messages.length, start + 1);
    }

    batches.push(messages.slice(start, end));
    start = end;
  }

  return batches;
}

export const qaDistillerRuntime = {
  retryDelaysMs: [2500, 5500] as readonly number[],
  async generateText(params: {
    model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
    prompt: string;
    temperature: number;
    abortSignal?: AbortSignal;
  }): Promise<string> {
    // Use streaming under the hood so reverse proxies (OpenResty/Nginx/Cloudflare) receive
    // continuous chunks during long reasoning turns instead of closing idle sockets at 180s.
    const stream = streamText({
      model: params.model,
      prompt: params.prompt,
      temperature: params.temperature,
      maxRetries: 0,
      abortSignal: params.abortSignal
    });
    let text = '';
    for await (const delta of stream.textStream) {
      text += delta;
    }
    return text;
  }
};

/**
 * Autonomous AI Knowledge Curator for 「绘唐 · 漫像工坊」.
 * Extracts time-aware, provenance-linked, sanitized plain-text Q&As from internal Feishu chats,
 * pasted WeChat/WeCom transcripts, and human-agent replies; then semantically deduplicates,
 * merges, or supersedes existing entries while honoring chronological order.
 */
export class QaDistiller {
  constructor(private readonly llmCfg: LlmConfig) {}

  getLlmConfig(): LlmConfig {
    return this.llmCfg;
  }

  isLlmConfigured(): boolean {
    return Boolean(this.llmCfg.apiKey.trim() && this.llmCfg.baseUrl.trim());
  }

  async analyzeMediaForChatMessage(
    mediaStore: MediaStore,
    attachments: MessageAttachment[],
    contextText?: string,
    abortSignal?: AbortSignal
  ): Promise<string> {
    if (!this.isLlmConfigured() || attachments.length === 0) return '';
    return describeMediaWithMultimodalLlm({
      llmCfg: this.llmCfg,
      mediaStore,
      attachments,
      contextText,
      abortSignal
    });
  }

  private getModel() {
    const provider = createOpenAICompatible({
      name: 'qa-autopilot-curator',
      baseURL: this.llmCfg.baseUrl,
      apiKey: this.llmCfg.apiKey
    });
    return provider(this.llmCfg.model);
  }

  private async callLlmWithRetry(
    prompt: string,
    temperature: number,
    onProgress?: (ev: QaDistillerProgressEvent) => void,
    stage = 'extract',
    abortSignal?: AbortSignal
  ): Promise<string> {
    const delays = qaDistillerRuntime.retryDelaysMs;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      if (abortSignal?.aborted) {
        throw new Error('任务已被用户中止');
      }
      const startedAt = Date.now();
      try {
        const text = await qaDistillerRuntime.generateText({
          model: this.getModel(),
          prompt,
          temperature,
          abortSignal
        });
        if (!text.trim() && attempt < delays.length) {
          throw new Error('Generation ended without output (empty response)');
        }
        onProgress?.({
          level: 'debug',
          stage,
          message: `大模型响应完成（${((Date.now() - startedAt) / 1000).toFixed(1)}s，输出 ${text.length} 字）`,
          detail: `model=${this.llmCfg.model} · prompt=${prompt.length}字 · attempt=${attempt + 1}`
        });
        return text;
      } catch (err) {
        lastErr = err;
        if (abortSignal?.aborted) throw err;
        const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
        const formattedErr = formatLlmUpstreamError(err);
        const nonSplittable = isNonSplittableUpstreamOutage(err);
        // For upstream account-pool exhaustion (e.g. 503 No available accounts), retry at most once
        // in case a slot frees up momentarily, instead of hammering the relay.
        const maxRetryAttempts = nonSplittable ? Math.min(1, delays.length) : delays.length;
        const canRetry = attempt < maxRetryAttempts && isTransientLlmGatewayError(err);
        if (!canRetry) {
          onProgress?.({
            level: 'error',
            stage,
            message: `大模型调用失败（耗时 ${elapsed}s）：${formattedErr}`,
            detail: `model=${this.llmCfg.model} · attempt=${attempt + 1}/${maxRetryAttempts + 1} · prompt=${prompt.length}字`
          });
          throw err;
        }
        const waitMs = delays[attempt] ?? 2500;
        console.warn(
          `[QaDistiller] transient LLM gateway error on attempt ${attempt + 1}, retrying in ${waitMs}ms: ${formattedErr}`
        );
        onProgress?.({
          level: 'warn',
          stage,
          message: `第 ${attempt + 1} 次调用失败（耗时 ${elapsed}s），${(waitMs / 1000).toFixed(1)}s 后自动重试`,
          detail: `${formattedErr} (model=${this.llmCfg.model})`
        });
        if (waitMs > 0) {
          await new Promise(resolve => setTimeout(resolve, waitMs));
        }
      }
    }
    throw lastErr;
  }

  /**
   * Formats chat messages with explicit `[M#]` evidence indices and Beijing-local timestamps.
   */
  formatFeishuMessages(messages: SourceChatMessage[], maxCount = 120): string {
    return messages
      .slice(-Math.max(1, maxCount))
      .map((m, idx) => {
        const tsLabel = m.sentAt ? formatBeijingDateTime(m.sentAt) : '时间未知';
        const sender = m.senderName?.trim() || '内部成员';
        return `[M${idx + 1}] (${tsLabel}) ${sender}: ${m.content}`;
      })
      .join('\n');
  }

  /**
   * Backward-compatible wrapper kept for any caller expecting raw draft candidates.
   */
  async distillChatToDraftQas(params: {
    messages: FetchedFeishuChatMessage[];
    scopeTag: string;
    sourceLabel: string;
    sourceRef: string;
  }): Promise<CreateQaInput[]> {
    if (params.messages.length === 0) return [];
    const candidates = await this.extractCandidatesFromTranscript({
      transcript: this.formatFeishuMessages(params.messages),
      messages: params.messages,
      defaultScopeTag: params.scopeTag,
      availableTags: [],
      sourceLabel: params.sourceLabel
    });
    return candidates.map(c => ({
      question: c.question,
      altQuestions: c.altQuestions,
      answer: c.answer,
      scopeTag: c.scopeTag,
      status: 'draft',
      sourceFeishuRef: params.sourceRef,
      sourceLabel: params.sourceLabel,
      sanitizationNotes: c.sanitizationNotes,
      riskLevel: c.riskLevel,
      confidence: c.confidence,
      autoManaged: true,
      expiresAt: c.expiresAt,
      sourceOccurredAt: c.sourceOccurredAt,
      sourceEvidence: c.sourceEvidence,
      curatedReason: c.reason
    }));
  }

  /**
   * Splits a long document / FAQ message sequence into sequential LLM-friendly batches,
   * preferring clean break points right before section headings or Q:/问: lines so Q&A pairs
   * are never split across batch boundaries.
   */
  private splitMessagesForDocumentBatching(
    messages: SourceChatMessage[],
    maxMsgsPerBatch = 28,
    maxCharsPerBatch = 3500,
    maxBatches = 20
  ): SourceChatMessage[][] {
    return splitMessagesIntoDocumentBatches(messages, maxMsgsPerBatch, maxCharsPerBatch, maxBatches);
  }

  /**
   * Stage 1: Extracts reusable, time-aware, provenance-linked, sanitized Q&A candidates
   * from any chat transcript (Feishu internal group, pasted WeChat/WeCom logs, rich Word/PDF docs, or ops notices).
   */
  async extractCandidatesFromTranscript(params: {
    transcript?: string;
    messages?: SourceChatMessage[];
    defaultScopeTag?: string;
    availableTags?: string[];
    sourceLabel?: string;
    maxCandidates?: number;
    processAllMessages?: boolean;
    onProgress?: (ev: QaDistillerProgressEvent) => void;
    shouldAbort?: () => boolean;
    abortSignal?: AbortSignal;
    now?: Date;
    _splitDepth?: number;
  }): Promise<ExtractedQaCandidate[]> {
    const nowMs = params.now ? params.now.getTime() : Date.now();
    const rawMessages: SourceChatMessage[] =
      params.messages && params.messages.length > 0
        ? params.messages
        : parseTranscriptToMessages(params.transcript ?? '');

    // For full-document ingestion (`processAllMessages: true`), process the entire document
    // sequentially in clean Q&A-boundary batches instead of silently dropping earlier sections!
    const totalChars = rawMessages.reduce((acc, m) => acc + m.content.length, 0);
    if (
      params.processAllMessages &&
      this.isLlmConfigured() &&
      (rawMessages.length > 30 || totalChars > 3800)
    ) {
      const batches = this.splitMessagesForDocumentBatching(rawMessages);
      if (batches.length > 1) {
        params.onProgress?.({
          level: 'info',
          stage: 'extract',
          message: `文档较长（${rawMessages.length} 行 / ${totalChars} 字），已自动切分为 ${batches.length} 个批次顺序提炼`,
          totalBatches: batches.length,
          batchIndex: 0
        });
        const merged: ExtractedQaCandidate[] = [];
        const seenQuestions = new Set<string>();
        const totalCap = Math.min(Math.max((params.maxCandidates ?? 12) * batches.length, 24), 60);
        let firstErr: unknown = null;
        let succeededBatches = 0;

        for (let bIdx = 0; bIdx < batches.length; bIdx += 1) {
          if (params.shouldAbort?.()) {
            params.onProgress?.({
              level: 'warn',
              stage: 'extract',
              message: `任务已中止，停止剩余批次（已完成 ${bIdx}/${batches.length} 批）`,
              batchIndex: bIdx,
              totalBatches: batches.length
            });
            break;
          }
          const batch = batches[bIdx]!;
          const batchChars = batch.reduce((acc, m) => acc + m.content.length, 0);
          const previewTitle = batch[0]?.content.trim() ?? '';
          params.onProgress?.({
            level: 'info',
            stage: 'extract',
            message: `正在提炼第 ${bIdx + 1}/${batches.length} 批（${batch.length} 行 · ${batchChars} 字）`,
            detail: previewTitle ? `起始内容：「${previewTitle}」 · 模型=${this.llmCfg.model}` : undefined,
            batchIndex: bIdx,
            totalBatches: batches.length
          });
          const batchStart = Date.now();
          try {
            const batchOut = await this.extractCandidatesFromTranscript({
              ...params,
              messages: batch,
              transcript: undefined,
              processAllMessages: false,
              maxCandidates: Math.min(Math.max(params.maxCandidates ?? 12, 1), 15),
              _splitDepth: 0
            });
            succeededBatches += 1;
            let addedInBatch = 0;
            for (const item of batchOut) {
              const key = item.question.replace(/\s+/g, '').toLowerCase();
              if (seenQuestions.has(key)) continue;
              seenQuestions.add(key);
              merged.push(item);
              addedInBatch += 1;
              if (merged.length >= totalCap) break;
            }
            params.onProgress?.({
              level: 'info',
              stage: 'extract',
              message: `第 ${bIdx + 1}/${batches.length} 批完成（${((Date.now() - batchStart) / 1000).toFixed(1)}s），提炼出 ${addedInBatch} 条候选 Q&A（累计 ${merged.length} 条）`,
              detail:
                batchOut.length > 0
                  ? batchOut
                      .slice(0, 4)
                      .map(c => `• ${c.question}`)
                      .join('\n')
                  : '本批次未发现可复用通用问答',
              batchIndex: bIdx + 1,
              totalBatches: batches.length
            });
            if (merged.length >= totalCap) return merged;
          } catch (err) {
            if (!firstErr) firstErr = err;
            const errMsg = formatLlmUpstreamError(err);
            console.warn(
              `[QaDistiller] document batch ${bIdx + 1}/${batches.length} failed: ${errMsg}`
            );
            params.onProgress?.({
              level: 'error',
              stage: 'extract',
              message: `第 ${bIdx + 1}/${batches.length} 批提炼失败：${errMsg}`,
              batchIndex: bIdx + 1,
              totalBatches: batches.length
            });
            if (isNonSplittableUpstreamOutage(err)) {
              // Stop immediately on upstream account/quota outage rather than hammering remaining batches
              params.onProgress?.({
                level: 'warn',
                stage: 'extract',
                message: '上游账号池或额度不可用，已停止后续批次，保留此前已提炼的候选条目'
              });
              break;
            }
          }
        }

        if (succeededBatches === 0 && firstErr) {
          throw firstErr;
        }
        return merged;
      }
    }

    const structuredMessages: SourceChatMessage[] = params.processAllMessages
      ? rawMessages
      : rawMessages.slice(-120);

    const numberedTranscript =
      structuredMessages.length > 0
        ? this.formatFeishuMessages(structuredMessages, structuredMessages.length)
        : (params.transcript ?? '').trim();

    if (numberedTranscript.length < 6) return [];
    const defaultTag = params.defaultScopeTag?.trim() || '通用';
    const maxCandidates = Math.min(Math.max(params.maxCandidates ?? 8, 1), 15);

    if (!this.isLlmConfigured()) {
      return this.extractCandidatesOffline({
        messages: structuredMessages,
        rawTranscript: params.transcript ?? numberedTranscript,
        defaultTag,
        maxCandidates: params.processAllMessages ? Math.max(maxCandidates, 60) : maxCandidates,
        nowMs
      });
    }

    const nowLabel = formatBeijingDateTime(nowMs);
    const tagHint =
      params.availableTags && params.availableTags.length > 0
        ? `优先从以下已有标签中选择最匹配的一个作为 scopeTag（如都不匹配可填具体项目名或「通用」）：${params.availableTags.slice(0, 30).join('、')}`
        : `scopeTag 填写最匹配的项目或赛道名（如 CapCut、Dreamina、番茄小说、网盘拉新、报备开白、回填结算、TikTok、抖音、小红书，不确定填「${defaultTag}」）`;

    const prompt = [
      '你是「绘唐 · 漫像工坊」（C 端拉新陪跑平台）的 AI 自治知识管家。',
      `当前系统时间：${nowLabel}（北京时间）`,
      '请阅读下方带编号 [M1]、[M2]... 和原始发送时间的群聊记录，提炼出**截至当前系统时间依然有效、值得放进对外学员问答库**的通用 Q&A。',
      '',
      '【时间与时效严格规则（最高优先级！）】',
      `1. 必须核对每条消息的原始时间与当前系统时间（${nowLabel}）：`,
      '   - 坚决丢弃【已结束的历史临时故障/维护/短期延迟】：例如 9 月 15 日发出的“今天数据暂缓更新”、“9月15日至9月20日提现维护”、“今晚通道升级”等，截至当前早已结束，严禁输出！',
      '   - 准确区分【限时通知】与【长期/持续状态】：',
      '     a) 若属于尚未结束的临时维护/限期活动/短期通知：必须填写具体截止日期 validUntil（如 "2026-12-05T23:59:59+08:00"）或相对该消息发送时间的 ttlHours；若截止时间已早于当前系统时间，直接丢弃不要输出！',
      '     b) 若属于长期规则变化或“即日起暂停/下线直至另行通知”（没有明确恢复日期）：属于持续生效状态，validUntil 和 ttlHours 都必须填 null（不要乱标 7 天过期！）。',
      `   - 时态必须与当前系统时间（${nowLabel}）一致：如果 10 月的消息写“预计10月31日下线”，到了 12 月应表述为“已于2026年10月31日下线，数据结算至10月31日”，切勿照抄“预计”。`,
      '2. 必须精准标注原始出处 evidenceIds：每条 Q&A 必须给出支撑该结论的原始消息编号数组（例如 ["M3","M4"]，严格从上方 [M#] 编号中选择 1~6 条）。',
      '',
      '【严格过滤与脱敏规则】',
      '3. 坚决丢弃：纯闲聊、寒暄、抱怨吐槽、没有结论的猜测、只针对某一个人的订单号/个案排查。',
      '4. 彻底脱敏：删掉具体学员昵称/姓名、手机号、微信号、UID、后台内部账号密码、内部成本/抽成机密。',
      '5. 纯文本人话：answer 面向企业微信 C 端小白学员，讲清实操步骤与口径，自然口语化、无客服套话，严禁使用 **、#、`、- 等任何 Markdown 格式。',
      '6. 风险分级 riskLevel：',
      '   - "high"：涉及具体单价金额、结算周期、提现/回填归因硬规则、封号/违规红线变化；',
      '   - "medium"：涉及报备/开白流程变化、项目通道暂停/恢复、新项目规则；',
      '   - "low"：常规实操技巧、工具报错排查、起号剪辑避坑、FAQ 话术。',
      `7. ${tagHint}`,
      '8. confidence（0~1）：信息越明确、结论越确定分数越高；含糊或未经确认的内容给低于 0.65 或直接不输出。',
      '',
      '只输出纯 JSON 数组（不要输出 Markdown 代码块或任何多余文字），格式：',
      '[{"question":"标准问题","altQuestions":["口语问法1","口语问法2"],"answer":"清晰的纯文本人话答复","scopeTag":"标签","riskLevel":"low|medium|high","confidence":0.92,"validUntil":null,"ttlHours":null,"evidenceIds":["M1","M2"],"sanitizationNotes":"已脱敏/清洗说明","reason":"一句话提炼理由"}]',
      '如果没有任何截至当前依然有效的通用知识，严格返回 []。',
      '',
      `来源：${params.sourceLabel ?? '聊天记录'}`,
      '原始编号消息：',
      numberedTranscript.slice(-16_000)
    ].join('\n');

    let responseText: string;
    try {
      responseText = await this.callLlmWithRetry(
        prompt,
        0.15,
        params.onProgress,
        'extract',
        params.abortSignal
      );
    } catch (err) {
      const splitDepth = params._splitDepth ?? 0;
      if (
        isTransientLlmGatewayError(err) &&
        !isNonSplittableUpstreamOutage(err) &&
        !params.shouldAbort?.() &&
        structuredMessages.length >= 16 &&
        splitDepth < 2
      ) {
        const mid = Math.ceil(structuredMessages.length / 2);
        const overlap = Math.min(2, mid);
        const leftMsgs = structuredMessages.slice(0, mid);
        const rightMsgs = structuredMessages.slice(Math.max(0, mid - overlap));
        console.warn(
          `[QaDistiller] splitting failed batch (${structuredMessages.length} msgs -> ${leftMsgs.length} + ${rightMsgs.length}) after transient gateway error`
        );
        params.onProgress?.({
          level: 'warn',
          stage: 'extract',
          message: `单批调用超时/断连，自动拆分为两小批重试（${leftMsgs.length} 行 + ${rightMsgs.length} 行）`
        });
        const left = await this.extractCandidatesFromTranscript({
          ...params,
          messages: leftMsgs,
          transcript: undefined,
          _splitDepth: splitDepth + 1
        });
        const right = await this.extractCandidatesFromTranscript({
          ...params,
          messages: rightMsgs,
          transcript: undefined,
          _splitDepth: splitDepth + 1
        });
        const seenQuestions = new Set<string>();
        const merged: ExtractedQaCandidate[] = [];
        for (const item of [...left, ...right]) {
          const key = item.question.replace(/\s+/g, '').toLowerCase();
          if (seenQuestions.has(key)) continue;
          seenQuestions.add(key);
          merged.push(item);
          if (merged.length >= maxCandidates) break;
        }
        return merged;
      }
      throw err;
    }

    const parsed = extractJsonBlock<Array<Record<string, unknown>>>(responseText, 'array');
    if (!Array.isArray(parsed)) return [];

    const batchLatestSentAt = pickLatestIso(structuredMessages.map(m => m.sentAt));
    const out: ExtractedQaCandidate[] = [];
    for (const item of parsed) {
      const question = stripMarkdownToPlainText(String(item.question ?? '')).slice(0, 480);
      const answer = stripMarkdownToPlainText(String(item.answer ?? '')).slice(0, 5000);
      if (!question || answer.length < 4) continue;
      const altQuestions = Array.isArray(item.altQuestions)
        ? item.altQuestions
            .map(s => stripMarkdownToPlainText(String(s ?? '')).slice(0, 260))
            .filter(Boolean)
            .slice(0, 6)
        : [];
      const scopeTag = String(item.scopeTag ?? '').trim().slice(0, 64) || defaultTag;
      const combined = `${question}\n${answer}`;
      const sourceEvidence = resolveCandidateEvidence(
        structuredMessages,
        item.evidenceIds,
        combined
      );
      const sourceOccurredAt =
        pickLatestIso(sourceEvidence.map(e => e.sentAt)) ??
        parseDateToIso(item.occurredAt, false) ??
        batchLatestSentAt;
      const ttlHours = parseTtlHours(item.ttlHours);
      const expiresAt = computeAnchoredExpiresAt({
        validUntil: typeof item.validUntil === 'string' ? item.validUntil : null,
        ttlHours,
        sourceOccurredAt,
        combinedText: `${combined}\n${sourceEvidence.map(e => e.content).join('\n')}`,
        nowMs
      });

      // Hard server-side temporal guard: never emit already-expired historical transient notices
      if (isTimestampExpired(expiresAt, nowMs)) {
        continue;
      }

      out.push({
        question,
        altQuestions,
        answer,
        scopeTag,
        riskLevel: parseRiskLevel(item.riskLevel, combined),
        confidence: clampConfidence(item.confidence, 0.85),
        ttlHours,
        expiresAt,
        sourceOccurredAt,
        sourceEvidence,
        sanitizationNotes: String(item.sanitizationNotes ?? 'AI 已自动完成隐私脱敏与纯文本整理').slice(
          0,
          480
        ),
        reason: String(item.reason ?? '从最新群聊/通知中自动提炼').slice(0, 480)
      });
      if (out.length >= maxCandidates) break;
    }
    return out;
  }

  /**
   * Stage 1b: Extracts a single reusable Q&A candidate when a real human agent answers a student
   * (either in the admin console takeover or directly in WeCom KF `origin === 5`).
   */
  async extractCandidateFromHumanReply(params: {
    customerQuestion: string;
    humanReply: string;
    conversationSnippet?: string;
    sourceMessages?: SourceChatMessage[];
    defaultScopeTag?: string;
    availableTags?: string[];
  }): Promise<ExtractedQaCandidate | null> {
    const q = params.customerQuestion.trim();
    const a = params.humanReply.trim();
    if (a.length < 8) return null;

    // Quick pre-filter: skip pure acknowledgements / single-order lookups
    if (
      /^(好的|收到|稍等|我看下|马上查|不客气|没事|嗯嗯|ok|好的呢)[！!。.~～]*$/i.test(a)
    ) {
      return null;
    }

    const nowIso = new Date().toISOString();
    const fallbackMessages: SourceChatMessage[] = [
      ...(q ? [{ messageId: 'customer_q', senderName: '学员', sentAt: nowIso, content: q }] : []),
      { messageId: 'human_a', senderName: '人工运营', sentAt: nowIso, content: a }
    ];
    const messages =
      params.sourceMessages && params.sourceMessages.length > 0
        ? params.sourceMessages
        : fallbackMessages;

    const transcript = [
      params.conversationSnippet ? `【上下文】\n${params.conversationSnippet}` : '',
      `学员问：${q || '（结合上文提问）'}`,
      `人工运营答：${a}`
    ]
      .filter(Boolean)
      .join('\n');

    const candidates = await this.extractCandidatesFromTranscript({
      transcript,
      messages,
      defaultScopeTag: params.defaultScopeTag ?? '通用',
      availableTags: params.availableTags,
      sourceLabel: '人工回复自动偷师',
      maxCandidates: 1
    });
    return candidates[0] ?? null;
  }

  /**
   * Stage 2: Compares one new candidate against top-5 existing similar Q&As in the DB
   * and autonomously decides `ignore` | `add` | `update` | `supersede`, strictly respecting
   * the underlying chronological timestamps (`sourceOccurredAt`).
   */
  async decideCurationAction(params: {
    candidate: ExtractedQaCandidate;
    existingSimilar: Array<{ entry: QaEntry; score: number }>;
  }): Promise<CurationDecision> {
    const { candidate, existingSimilar } = params;
    if (existingSimilar.length === 0) {
      return {
        action: 'add',
        reason: candidate.reason || '库内无相似条目，AI 自动新增上架'
      };
    }

    if (!this.isLlmConfigured()) {
      return this.decideCurationOffline(candidate, existingSimilar);
    }

    // Fast-path: if NO existing Q&A has meaningful semantic or lexical overlap with this candidate,
    // skip the extra LLM judge round-trip so large FAQ imports run 2-3x faster without sacrificing accuracy.
    const candGrams = buildTextBigrams(candidate.question);
    let maxScore = 0;
    let maxLexOverlap = 0;
    for (const hit of existingSimilar) {
      if (hit.score > maxScore) maxScore = hit.score;
      const existingGrams = buildTextBigrams(
        `${hit.entry.question} ${hit.entry.altQuestions.join(' ')}`
      );
      if (candGrams.size > 0 && existingGrams.size > 0) {
        let overlap = 0;
        for (const g of candGrams) {
          if (existingGrams.has(g)) overlap += 1;
        }
        const ratio = overlap / Math.min(candGrams.size, existingGrams.size);
        if (ratio > maxLexOverlap) maxLexOverlap = ratio;
      }
    }
    if (maxScore < 0.62 && maxLexOverlap < 0.25) {
      return {
        action: 'add',
        reason: candidate.reason || `库内无高相似条目（最高相似度 ${maxScore.toFixed(2)}），快速自动新增`
      };
    }

    const existingBlock = existingSimilar
      .map((hit, i) => {
        const entryTime = hit.entry.sourceOccurredAt
          ? formatBeijingDateTime(hit.entry.sourceOccurredAt)
          : `${formatBeijingDateTime(hit.entry.updatedAt)}（入库时间）`;
        return (
          `[${i + 1}] id=${hit.entry.id} | status=${hit.entry.status} | 信息时间=${entryTime} | 相似度=${hit.score} | 标签=${hit.entry.scopeTag}\n` +
          `  原问题：${hit.entry.question}\n` +
          `  相似问：${hit.entry.altQuestions.join(' / ') || '无'}\n` +
          `  原答复：${hit.entry.answer}`
        );
      })
      .join('\n\n');

    const candidateTime = candidate.sourceOccurredAt
      ? formatBeijingDateTime(candidate.sourceOccurredAt)
      : '未知';
    const candidateExpiry = candidate.expiresAt
      ? `有效期至 ${formatBeijingDateTime(candidate.expiresAt)}`
      : '长期生效';

    const prompt = [
      '你是「绘唐 · 漫像工坊」AI 知识库的自动去重与冲突裁决引擎。',
      `当前系统时间：${formatBeijingDateTime(Date.now())}（北京时间）`,
      '下面有一条【新提炼的 Q&A 候选】以及库内最相似的【已有 Q&A 条目】。请结合双方的「信息时间」决定唯一一个最优动作：',
      '',
      '【时间先后裁决铁律】',
      '- 以【信息时间】更新的为准：新时间的恢复/调整通知可以 supersede 旧时间的规则；',
      '- 若新候选的【信息时间】早于库内已有条目的【信息时间】，绝不能用旧历史去 supersede 覆盖更新的规则（应选 ignore）！',
      '',
      '可选 action：',
      '1. "ignore"：库内已有条目已经完整覆盖了同样信息（或库内条目时间更新、口径更准确），无需任何改动，避免重复。',
      '2. "update"：和某条已有条目问的是同一个主题，但新信息补充了细节/话术更全；把新旧内容**合并整理**到该 targetQaId 上（保留老条目的有效信息 + 融入新细节，纯文本无 Markdown）。',
      '3. "supersede"：新信息时间不早于旧条目，且与某条已有条目存在**规则/单价/状态冲突或明确更新**（例如单价调整、暂停后恢复上线、旧入口停用、报备条件变化），归档旧条目 targetQaId 并用新条目无缝顶替！',
      '4. "add"：虽然沾点边，但解决的是一个独立的新问题/新项目，应该新增一条独立 Q&A。',
      '',
      '只输出纯 JSON 对象（严禁 Markdown 代码块）：',
      '{"action":"ignore|add|update|supersede","targetQaId":"若为update或supersede必须填已有条目的精确id，否则null","mergedQuestion":"仅update时填写","mergedAltQuestions":["仅update时填写"],"mergedAnswer":"仅update时填写纯文本合并后答复","mergedScopeTag":"仅update时填写","reason":"20-60字以内的清晰中文说明，告诉运营为什么这么处理"}',
      '',
      '【新提炼的 Q&A 候选】',
      `信息时间：${candidateTime} | 标签：${candidate.scopeTag} | 风险：${candidate.riskLevel} | 时效：${candidateExpiry}`,
      `问题：${candidate.question}`,
      `相似问：${candidate.altQuestions.join(' / ') || '无'}`,
      `答复：${candidate.answer}`,
      '',
      '【库内已有最相似的 Q&A】',
      existingBlock
    ].join('\n');

    const responseText = await this.callLlmWithRetry(prompt, 0.1);

    const parsed = extractJsonBlock<Record<string, unknown>>(responseText, 'object');
    const validIds = new Set(existingSimilar.map(e => e.entry.id));

    if (!parsed) {
      return this.decideCurationOffline(candidate, existingSimilar);
    }

    const actionRaw = String(parsed.action ?? 'add');
    const targetQaId =
      typeof parsed.targetQaId === 'string' && validIds.has(parsed.targetQaId)
        ? parsed.targetQaId
        : undefined;
    const reason =
      String(parsed.reason ?? '').trim().slice(0, 400) ||
      candidate.reason ||
      'AI 自动比对后完成入库决策';

    if (actionRaw === 'ignore') {
      return { action: 'ignore', targetQaId, reason };
    }
    if (actionRaw === 'update' && targetQaId) {
      const target = existingSimilar.find(e => e.entry.id === targetQaId)!.entry;
      return {
        action: 'update',
        targetQaId,
        mergedQuestion:
          stripMarkdownToPlainText(String(parsed.mergedQuestion ?? '')).slice(0, 480) ||
          target.question,
        mergedAltQuestions: Array.isArray(parsed.mergedAltQuestions)
          ? [...new Set(parsed.mergedAltQuestions.map(s => String(s).trim()).filter(Boolean))].slice(
              0,
              8
            )
          : [...new Set([...target.altQuestions, ...candidate.altQuestions])].slice(0, 8),
        mergedAnswer:
          stripMarkdownToPlainText(String(parsed.mergedAnswer ?? '')).slice(0, 5000) ||
          candidate.answer,
        mergedScopeTag: String(parsed.mergedScopeTag ?? '').trim() || target.scopeTag,
        reason
      };
    }
    if (actionRaw === 'supersede' && targetQaId) {
      return { action: 'supersede', targetQaId, reason };
    }
    return { action: 'add', reason };
  }

  /**
   * Stage 3 (Self-Healing): When an official Feishu doc is updated, checks whether any closely
   * related active Q&A directly contradicts the updated doc so stale Q&As are auto-archived.
   */
  async detectDocConflicts(params: {
    docTitle: string;
    docContent: string;
    relatedQas: QaEntry[];
  }): Promise<DocConflictItem[]> {
    if (!this.isLlmConfigured() || params.relatedQas.length === 0) return [];

    const qaBlock = params.relatedQas
      .map(
        (qa, i) =>
          `[${i + 1}] id=${qa.id} | 信息时间=${(qa.sourceOccurredAt ?? qa.updatedAt).slice(0, 10)}\n问题：${qa.question}\n答复：${qa.answer}`
      )
      .join('\n\n');

    const prompt = [
      '你是「绘唐 · 漫像工坊」知识库冲突检测助手。',
      '下方是一篇刚刚同步更新的【官方飞书文档】，以及库内与之相关的【现存生效 Q&A】。',
      '请严格判断：有哪些 Q&A 与最新官方文档存在**明确的事实矛盾或已过时规则**（例如单价数值不同、流程已废止、口径直接冲突）？',
      '注意：如果 Q&A 只是对文档的补充细节（不矛盾），千万不要标记冲突！',
      '只输出纯 JSON 数组：[{"qaId":"冲突条目id","reason":"一句话说明哪里与最新文档矛盾"}]，无冲突返回 []。',
      '',
      `【最新官方文档：${params.docTitle}】`,
      params.docContent.slice(0, 8000),
      '',
      '【相关现存 Q&A】',
      qaBlock
    ].join('\n');

    const responseText = await this.callLlmWithRetry(prompt, 0.1);

    const parsed = extractJsonBlock<Array<Record<string, unknown>>>(responseText, 'array');
    if (!Array.isArray(parsed)) return [];
    const validIds = new Set(params.relatedQas.map(q => q.id));

    return parsed
      .filter(item => typeof item.qaId === 'string' && validIds.has(item.qaId))
      .map(item => ({
        qaId: String(item.qaId),
        reason: String(item.reason ?? `与最新文档《${params.docTitle}》口径冲突`).slice(0, 300)
      }));
  }

  // ==================== DETERMINISTIC OFFLINE FALLBACKS ====================

  private extractCandidatesOffline(params: {
    messages: SourceChatMessage[];
    rawTranscript: string;
    defaultTag: string;
    maxCandidates: number;
    nowMs: number;
  }): ExtractedQaCandidate[] {
    const { messages, defaultTag, maxCandidates, nowMs } = params;
    const out: ExtractedQaCandidate[] = [];

    const pushCandidate = (draft: {
      question: string;
      altQuestions: string[];
      answer: string;
      evidenceMsgs: SourceChatMessage[];
      sanitizationNotes: string;
      reason: string;
    }) => {
      const combined = `${draft.question}\n${draft.answer}`;
      const evidence = draft.evidenceMsgs.map(toEvidenceItem);
      const sourceOccurredAt = pickLatestIso(evidence.map(e => e.sentAt));
      const ttlHours = inferTtlHours(combined);
      const expiresAt = computeAnchoredExpiresAt({
        validUntil: null,
        ttlHours,
        sourceOccurredAt,
        combinedText: `${combined}\n${evidence.map(e => e.content).join('\n')}`,
        nowMs
      });

      // Drop already-expired historical transient notices immediately!
      if (isTimestampExpired(expiresAt, nowMs)) return;

      out.push({
        question: draft.question.slice(0, 480),
        altQuestions: draft.altQuestions,
        answer: draft.answer.slice(0, 5000),
        scopeTag: defaultTag,
        riskLevel: inferRiskLevel(combined),
        confidence: 0.85,
        ttlHours,
        expiresAt,
        sourceOccurredAt,
        sourceEvidence: evidence,
        sanitizationNotes: draft.sanitizationNotes,
        reason: draft.reason
      });
    };

    for (let i = 0; i < messages.length && out.length < maxCandidates; i += 1) {
      const cur = messages[i]!;
      const line = cur.content.trim();

      // Format 1: Explicit Q:/A: or 问:/答: pairs
      const qMatch = line.match(/^(?:Q|问|学员问?|问题)[:：]\s*(.+)$/i);
      if (qMatch?.[1] && i + 1 < messages.length) {
        const nextMsg = messages[i + 1]!;
        const aMatch = nextMsg.content
          .trim()
          .match(/^(?:A|答|运营答?|人工运营答?|回复|回答)[:：]\s*(.+)$/i);
        if (aMatch?.[1]) {
          const { cleaned: cleanQ } = sanitizeOfflinePii(qMatch[1]);
          const { cleaned: cleanA, notes } = sanitizeOfflinePii(aMatch[1]);
          if (cleanQ && cleanA.length >= 6) {
            pushCandidate({
              question: cleanQ,
              altQuestions: [],
              answer: cleanA,
              evidenceMsgs: [cur, nextMsg],
              sanitizationNotes: notes.length > 0 ? notes.join('，') : '离线规则自动清洗为纯文本',
              reason: '从问答记录中自动提炼'
            });
            i += 1;
            continue;
          }
        }
      }

      // Format 2: Chat line containing a question followed by an informative reply
      if (/[?？怎么办如何多久为啥多少]/.test(line) && i + 1 < messages.length) {
        const nextMsg = messages[i + 1]!;
        const nextStripped = nextMsg.content.trim();
        if (nextStripped.length >= 10 && !/^(好的|收到|谢谢|嗯嗯|哈哈)/.test(nextStripped)) {
          const { cleaned: cleanQ } = sanitizeOfflinePii(line);
          const { cleaned: cleanA, notes } = sanitizeOfflinePii(nextStripped);
          pushCandidate({
            question: cleanQ,
            altQuestions: [],
            answer: cleanA,
            evidenceMsgs: [cur, nextMsg],
            sanitizationNotes: notes.length > 0 ? notes.join('，') : '离线规则自动清洗为纯文本',
            reason: '从群聊问答对中自动提炼'
          });
          i += 1;
          continue;
        }
      }

      // Format 3: Announcement line (e.g. "通知：..." / "公告：..." / "最新公告：..." / "注意：...")
      const noticeMatch = line.match(
        /^(?:通知|公告|最新公告|重要通知|最新通知|最新规则|更新|注意)[:：]\s*(.+)$/
      );
      if (noticeMatch?.[1] && noticeMatch[1].length >= 10) {
        const { cleaned: cleanBody, notes } = sanitizeOfflinePii(noticeMatch[1]);
        const titleTopic = cleanBody.split(/[，,。；;！!]/)[0]?.slice(0, 42) || '最新运营通知';
        pushCandidate({
          question: `关于「${titleTopic}」最新规则是什么？`,
          altQuestions: [titleTopic],
          answer: cleanBody,
          evidenceMsgs: [cur],
          sanitizationNotes: notes.length > 0 ? notes.join('，') : '离线规则自动清洗公告内容',
          reason: '从最新运营公告中自动提炼'
        });
      }
    }

    return out;
  }

  private decideCurationOffline(
    candidate: ExtractedQaCandidate,
    existingSimilar: Array<{ entry: QaEntry; score: number }>
  ): CurationDecision {
    const top = existingSimilar[0];
    if (!top) {
      return { action: 'add', reason: candidate.reason || '无相似历史条目，自动新增' };
    }

    const candQ = normalizeText(candidate.question);
    const topQ = normalizeText(top.entry.question);
    const candA = normalizeText(candidate.answer);
    const topA = normalizeText(top.entry.answer);

    const exactOrNearQ =
      candQ === topQ ||
      (candQ.length >= 6 && topQ.length >= 6 && (candQ.includes(topQ) || topQ.includes(candQ)));

    if (exactOrNearQ || top.score >= 0.88) {
      // Chronological guard: older historical message must never overwrite a newer rule
      const candMs = candidate.sourceOccurredAt ? Date.parse(candidate.sourceOccurredAt) : NaN;
      const topMs = top.entry.sourceOccurredAt ? Date.parse(top.entry.sourceOccurredAt) : NaN;
      if (Number.isFinite(candMs) && Number.isFinite(topMs) && candMs < topMs) {
        return {
          action: 'ignore',
          targetQaId: top.entry.id,
          reason: '该消息时间早于库内已有最新规则，已自动保留较新口径'
        };
      }

      if (candA === topA || (topA.length >= 10 && topA.includes(candA))) {
        return {
          action: 'ignore',
          targetQaId: top.entry.id,
          reason: '与库内已有 Q&A 语义及内容重复，已自动去重跳过'
        };
      }

      // If numbers/prices/rule-change keywords differ -> supersede old rule!
      const candNums = (candidate.answer.match(/\d+(?:\.\d+)?/g) ?? []).join(',');
      const topNums = (top.entry.answer.match(/\d+(?:\.\d+)?/g) ?? []).join(',');
      if (candNums !== topNums || candidate.riskLevel === 'high') {
        return {
          action: 'supersede',
          targetQaId: top.entry.id,
          reason: '检测到口径/数值变更，已自动归档旧规则并以新内容顶替'
        };
      }

      // Otherwise enrich/merge into existing entry
      return {
        action: 'update',
        targetQaId: top.entry.id,
        mergedQuestion: top.entry.question,
        mergedAltQuestions: [
          ...new Set([...top.entry.altQuestions, candidate.question, ...candidate.altQuestions])
        ]
          .filter(q => q !== top.entry.question)
          .slice(0, 8),
        mergedAnswer:
          candidate.answer.length > top.entry.answer.length
            ? candidate.answer
            : `${top.entry.answer}\n补充说明：${candidate.answer}`,
        mergedScopeTag: top.entry.scopeTag,
        reason: '同主题新增实操细节，已自动合并补充至原 Q&A'
      };
    }

    return { action: 'add', reason: candidate.reason || '独立新问题，已自动新增上架' };
  }
}
