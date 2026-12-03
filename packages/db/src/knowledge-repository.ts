import { randomUUID } from 'node:crypto';
import type {
  BatchUpdateDocsInput,
  CreateKnowledgeFolderInput,
  CreateKnowledgeSourceInput,
  CreateKnowledgeTagInput,
  CreateQaInput,
  KnowledgeChunkHit,
  KnowledgeDoc,
  KnowledgeDocOrigin,
  KnowledgeFolder,
  KnowledgeSource,
  KnowledgeSourceType,
  KnowledgeTag,
  KnowledgeTagColor,
  QaCurationAction,
  QaCurationEvent,
  QaCurationSourceKind,
  QaEntry,
  QaHit,
  QaRiskLevel,
  QaSnapshot,
  QaSourceEvidence,
  QaStatus,
  UpdateKnowledgeFolderInput,
  UpdateKnowledgeSourceInput,
  UpdateKnowledgeTagInput,
  UpdateQaInput
} from '@companion/protocol';
import { formatVectorLiteral, type CompanionDatabase } from './client.js';

const TAG_PALETTE: readonly KnowledgeTagColor[] = [
  'indigo',
  'emerald',
  'amber',
  'sky',
  'violet',
  'rose',
  'slate'
];

export interface PresetFolderSpec {
  name: string;
  sortOrder: number;
  children?: string[];
}

export const PRESET_FOLDER_TREE: readonly PresetFolderSpec[] = [
  {
    name: '未分类',
    sortOrder: 0
  },
  {
    name: '01-平台新手入门（绘唐/漫像工坊）',
    sortOrder: 10
  },
  {
    name: '02-海外AI与剪辑拉新项目',
    sortOrder: 20,
    children: ['CapCut', 'Dreamina（即梦）', 'Dola（豆包海外）', 'Macaron（马卡龙AI）', '其他AI工具（小云雀等）']
  },
  {
    name: '03-小说短剧漫剧拉新项目',
    sortOrder: 30,
    children: ['国内短剧漫剧与小说', '海外短剧与小说出海']
  },
  {
    name: '04-网盘与浏览器拉新项目',
    sortOrder: 40
  },
  {
    name: '05-平台起号养号与合规引流',
    sortOrder: 50,
    children: ['抖音 / 小红书', '海外社媒（TK/YouTube/INS/FB）', 'B站 / 公众号 / 闲鱼']
  },
  {
    name: '06-报备回填与结算FAQ',
    sortOrder: 60
  }
];

export const PRESET_TAGS: ReadonlyArray<{ name: string; color: KnowledgeTagColor }> = [
  // 业务与项目类型
  { name: '通用', color: 'emerald' },
  { name: '新手必读', color: 'emerald' },
  { name: '报备开白', color: 'emerald' },
  { name: '起号养号', color: 'emerald' },
  { name: '内容创作', color: 'emerald' },
  { name: '回填结算', color: 'emerald' },
  // 项目赛道
  { name: 'AI工具拉新', color: 'indigo' },
  { name: '小说推文', color: 'indigo' },
  { name: '短剧漫剧', color: 'indigo' },
  { name: '网盘拉新', color: 'indigo' },
  { name: '海外出海', color: 'indigo' },
  { name: '国内拉新', color: 'indigo' },
  // 推广平台
  { name: 'TikTok', color: 'sky' },
  { name: '抖音', color: 'sky' },
  { name: '小红书', color: 'sky' },
  { name: 'B站', color: 'sky' },
  { name: '公众号', color: 'sky' },
  { name: '闲鱼', color: 'sky' },
  { name: 'YouTube/FB/INS', color: 'sky' },
  // 内容形式与红线
  { name: '项目教程', color: 'violet' },
  { name: '爆款案例', color: 'violet' },
  { name: 'FAQ答疑', color: 'violet' },
  { name: '合规引流', color: 'amber' },
  { name: '违规词红线', color: 'rose' }
];

interface FolderRow {
  id: string;
  name: string;
  parent_id: string | null;
  source_ref: string | null;
  sort_order: number;
  doc_count?: string | number;
  created_at: string | Date;
  updated_at: string | Date;
}

interface TagRow {
  id: string;
  name: string;
  color: KnowledgeTagColor;
  created_at: string | Date;
  updated_at: string | Date;
}

interface SourceRow {
  id: string;
  name: string;
  source_type: KnowledgeSourceType;
  external_ref: string;
  scope_tag: string;
  folder_id: string | null;
  tags_json: string;
  enabled: boolean;
  sync_cursor: string | null;
  last_synced_at: string | Date | null;
  last_error: string;
  doc_count?: string | number;
  created_at: string | Date;
  updated_at: string | Date;
}

interface DocRow {
  id: string;
  source_id: string | null;
  folder_id: string | null;
  doc_token: string;
  doc_type: string;
  origin?: KnowledgeDocOrigin;
  manually_modified?: boolean;
  auto_classified_at?: string | Date | null;
  classification_reason?: string;
  title: string;
  url: string;
  scope_tag: string;
  tags_json: string;
  archived: boolean;
  revision_id: string | null;
  remote_updated_at: string | Date | null;
  content_markdown: string;
  summary: string;
  chunk_count: number;
  synced_at: string | Date;
  updated_at: string | Date;
}

interface QaRow {
  id: string;
  question: string;
  alt_questions_json: string;
  answer: string;
  scope_tag: string;
  status: QaStatus;
  source_feishu_ref: string | null;
  source_label: string;
  sanitization_notes: string;
  risk_level: QaRiskLevel;
  confidence: number;
  auto_managed: boolean;
  expires_at: string | Date | null;
  supersedes_qa_id: string | null;
  curated_reason: string;
  source_occurred_at: string | Date | null;
  source_evidence_json: string;
  created_at: string | Date;
  updated_at: string | Date;
}

interface QaCurationEventRow {
  id: string;
  action: QaCurationAction;
  source_kind: QaCurationSourceKind;
  source_label: string;
  qa_id: string | null;
  previous_qa_id: string | null;
  risk_level: QaRiskLevel;
  summary: string;
  reason: string;
  before_snapshot_json: string | null;
  after_snapshot_json: string | null;
  notified_feishu: boolean;
  rolled_back_at: string | Date | null;
  created_at: string | Date;
}

function parseQaSnapshot(raw: string | null | undefined): QaSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as QaSnapshot;
    if (!parsed || typeof parsed !== 'object' || !parsed.id) return null;
    return {
      ...parsed,
      sourceOccurredAt: parsed.sourceOccurredAt ?? null,
      sourceEvidence: Array.isArray(parsed.sourceEvidence) ? parsed.sourceEvidence : []
    };
  } catch {
    return null;
  }
}

function parseSourceEvidence(raw: string | null | undefined): QaSourceEvidence[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: QaSourceEvidence[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const content = String(obj.content ?? '').trim();
      const rawAtts = Array.isArray(obj.attachments) ? obj.attachments : [];
      const attachments = rawAtts
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .map(a => ({
          kind: (a.kind === 'video' ? 'video' : 'image') as 'image' | 'video',
          url: String(a.url ?? '').trim(),
          mediaType: String(a.mediaType ?? (a.kind === 'video' ? 'video/mp4' : 'image/jpeg')),
          filename: String(a.filename ?? 'attachment'),
          posterUrl: typeof a.posterUrl === 'string' ? a.posterUrl : undefined,
          durationSec: typeof a.durationSec === 'number' ? a.durationSec : undefined,
          sizeBytes: typeof a.sizeBytes === 'number' ? a.sizeBytes : undefined
        }))
        .filter(a => a.url.length > 0);
      if (!content && attachments.length === 0) continue;
      const chatId =
        typeof obj.chatId === 'string' && obj.chatId.trim() ? obj.chatId.trim() : undefined;
      const chatName =
        typeof obj.chatName === 'string' && obj.chatName.trim() ? obj.chatName.trim() : undefined;
      out.push({
        messageId: String(obj.messageId ?? '').trim(),
        senderName: String(obj.senderName ?? '').trim(),
        sentAt: typeof obj.sentAt === 'string' && obj.sentAt.trim() ? obj.sentAt.trim() : null,
        content,
        ...(chatId ? { chatId } : {}),
        ...(chatName ? { chatName } : {}),
        attachments
      });
    }
    return out;
  } catch {
    return [];
  }
}

export interface ChunkSpec {
  headingPath: string;
  content: string;
}

function toIso(val: string | Date | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toIsoOrNull(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  return toIso(val);
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(v => String(v).trim()).filter(Boolean))];
  } catch {
    return [];
  }
}

function normalizeTagList(tags?: string[]): string[] {
  if (!tags) return [];
  return [...new Set(tags.map(t => t.trim()).filter(Boolean))].slice(0, 20);
}

function pickPaletteColor(name: string): KnowledgeTagColor {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return TAG_PALETTE[hash % TAG_PALETTE.length]!;
}

const EXPLICIT_FAQ_Q_RE = /^(?:Q\s*\d+|问\s*\d*)\s*[:：.、)）\s]+\S/i;
const EXPLICIT_FAQ_A_RE = /^(?:A\s*\d*|答)\s*[:：]/i;
const NUMBERED_FAQ_RE =
  /^(\d{1,2})\s*(?:[.、)）]\s*\S|(?=[\u4e00-\u9fff]{2,}.*[?？]$))/u;
const FAQ_HEADING_HINT_RE = /faq|常见问题|答疑|问答|q&a|o&a/i;

function stripOuterMarkdownEmphasis(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:\*\*|__)+/, '')
    .replace(/(?:\*\*|__)+$/, '')
    .trim();
}

function buildFaqItemTitle(openingLine: string): string {
  const plain = stripOuterMarkdownEmphasis(openingLine).replace(/\s+/g, ' ').trim();
  // If a single line contains both question and inline answer ("1.邀请码是多少？ HT0000"), keep the question part for breadcrumb
  const inlineQ = plain.match(/^(.{2,70}?[?？])\s+\S/);
  const candidate = inlineQ?.[1] ?? plain;
  return candidate.length > 60 ? `${candidate.slice(0, 60).trim()}…` : candidate;
}

/**
 * Splits flat FAQ / Q&A sections (either `Q1：... / A：...` or numbered flat FAQ lists like `1.xxx?`)
 * into individual question-answer items so each FAQ gets its own undiluted embedding and a question
 * is never separated from its answer across chunk boundaries.
 *
 * Intentionally avoids splitting normal numbered SOP step lists (which lack question markers).
 */
function splitFaqSectionIntoItems(
  sectionHeadingPath: string,
  body: string
): Array<{ headingPath: string; body: string }> | null {
  const lines = body.split('\n');
  const nonEmptyPlains = lines
    .map(l => stripOuterMarkdownEmphasis(l))
    .filter(Boolean);
  if (nonEmptyPlains.length < 4) return null;

  const explicitQCount = nonEmptyPlains.filter(
    p => EXPLICIT_FAQ_Q_RE.test(p) && !EXPLICIT_FAQ_A_RE.test(p)
  ).length;

  type DraftItem = {
    headingPath: string;
    lines: string[];
    hasAnswer: boolean;
  };

  const items: DraftItem[] = [];
  const preamble: string[] = [];
  let current: DraftItem | null = null;

  const pushCurrent = () => {
    if (!current) return;
    const text = current.lines.join('\n').trim();
    if (text) {
      items.push({ ...current, lines: [text] });
    }
    current = null;
  };

  if (explicitQCount >= 2) {
    // Explicit Q1:/问: mode — never split on numbered sub-steps inside A: answers
    for (const line of lines) {
      const plain = stripOuterMarkdownEmphasis(line);
      if (!plain) {
        if (current) current.lines.push('');
        continue;
      }
      if (EXPLICIT_FAQ_Q_RE.test(plain) && !EXPLICIT_FAQ_A_RE.test(plain)) {
        pushCurrent();
        const title = buildFaqItemTitle(plain);
        current = {
          headingPath: `${sectionHeadingPath} > ${title}`,
          lines: [line],
          hasAnswer: /[?？]\s*\S{2,}/.test(plain) && !/[?？]$/.test(plain)
        };
      } else if (current) {
        current.lines.push(line);
        current.hasAnswer = true;
      } else {
        preamble.push(line);
      }
    }
    pushCurrent();
  } else {
    // Flat / numbered FAQ mode: require real question lines so normal numbered step lists stay intact
    const questionMarkLines = nonEmptyPlains.filter(
      p => /[?？]$/.test(p) && p.length <= 90 && !EXPLICIT_FAQ_A_RE.test(p)
    ).length;
    const numberedLines = nonEmptyPlains.filter(p => NUMBERED_FAQ_RE.test(p)).length;
    const hasFaqHint = FAQ_HEADING_HINT_RE.test(sectionHeadingPath);

    const looksLikeFlatFaq =
      questionMarkLines >= 2 &&
      (hasFaqHint || numberedLines >= 2) &&
      questionMarkLines + numberedLines >= 3;
    if (!looksLikeFlatFaq) return null;

    let lastNum = 0;
    let prevEndedWithColon = false;

    for (const line of lines) {
      const plain = stripOuterMarkdownEmphasis(line);
      if (!plain) {
        if (current) current.lines.push('');
        continue;
      }

      const isQuestionLine =
        /[?？]$/.test(plain) && plain.length <= 90 && !EXPLICIT_FAQ_A_RE.test(plain);
      const hasInlineAnswer = /[?？]\s*\S{2,}/.test(plain) && !/[?？]$/.test(plain);
      const numMatch = plain.match(NUMBERED_FAQ_RE);
      const numVal = numMatch?.[1] ? Number(numMatch[1]) : null;
      const isNewNumberedHeader =
        numVal !== null &&
        !prevEndedWithColon &&
        (isQuestionLine ||
          hasInlineAnswer ||
          (plain.length <= 60 && (numVal > lastNum || lastNum === 0)));

      if (!current) {
        if (isQuestionLine || hasInlineAnswer || numVal !== null) {
          const title = buildFaqItemTitle(plain);
          current = {
            headingPath: `${sectionHeadingPath} > ${title}`,
            lines: [line],
            hasAnswer: hasInlineAnswer
          };
          if (numVal !== null) lastNum = numVal;
        } else {
          preamble.push(line);
        }
      } else if (!current.hasAnswer) {
        // Current question has no answer yet: attach non-question lines (including mis-numbered
        // answers like "项目收益什么时候结算?\n\n6.不同的项目结算周期不同...") as its answer.
        if (isQuestionLine && !isNewNumberedHeader) {
          // Two consecutive questions without answer — keep together only if short, else treat as answer
          current.lines.push(line);
          current.hasAnswer = true;
        } else {
          current.lines.push(line);
          current.hasAnswer = true;
          if (numVal !== null && numVal > lastNum) lastNum = numVal;
        }
      } else if (isQuestionLine || isNewNumberedHeader) {
        pushCurrent();
        const title = buildFaqItemTitle(plain);
        current = {
          headingPath: `${sectionHeadingPath} > ${title}`,
          lines: [line],
          hasAnswer: hasInlineAnswer
        };
        if (numVal !== null) lastNum = numVal;
      } else {
        current.lines.push(line);
      }

      prevEndedWithColon = /[:：]$/.test(plain);
    }
    pushCurrent();
  }

  if (items.length < 2) return null;

  const out: Array<{ headingPath: string; body: string }> = [];
  const preambleText = preamble.join('\n').trim();
  if (preambleText.length >= 12) {
    out.push({ headingPath: sectionHeadingPath, body: preambleText });
  }
  for (const item of items) {
    out.push({ headingPath: item.headingPath, body: item.lines.join('\n').trim() });
  }
  return out;
}

export function chunkMarkdownWithBreadcrumbs(
  docTitle: string,
  markdown: string,
  maxChunkChars = 750
): ChunkSpec[] {
  const normalized = markdown.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const headingStack: Array<{ level: number; text: string }> = [];
  const sections: Array<{ headingPath: string; lines: string[] }> = [];
  let currentPath = docTitle;
  let currentLines: string[] = [];

  for (const line of normalized.split('\n')) {
    const match = line.match(/^(#{1,4})\s+(.+)$/);
    if (match?.[1] && match[2]) {
      if (currentLines.some(l => l.trim().length > 0)) {
        sections.push({ headingPath: currentPath, lines: currentLines });
        currentLines = [];
      }
      const level = match[1].length;
      const text = match[2].trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text });
      currentPath = [docTitle, ...headingStack.map(h => h.text)].join(' > ');
      continue;
    }
    currentLines.push(line);
  }
  if (currentLines.some(l => l.trim().length > 0)) {
    sections.push({ headingPath: currentPath, lines: currentLines });
  }

  const expandedSections: Array<{ headingPath: string; body: string }> = [];
  for (const section of sections) {
    const body = section.lines.join('\n').trim();
    if (!body) continue;
    const faqItems = splitFaqSectionIntoItems(section.headingPath, body);
    if (faqItems) {
      expandedSections.push(...faqItems);
    } else {
      expandedSections.push({ headingPath: section.headingPath, body });
    }
  }

  const chunks: ChunkSpec[] = [];
  for (const section of expandedSections) {
    const body = section.body;
    if (!body) continue;

    if (body.length <= maxChunkChars) {
      chunks.push({
        headingPath: section.headingPath,
        content: `[${section.headingPath}]\n${body}`
      });
      continue;
    }

    const paragraphs = body.split(/\n{2,}/);
    let buffer = '';
    for (const para of paragraphs) {
      const trimmed = para.trim();
      if (!trimmed) continue;
      if (buffer.length + trimmed.length + 2 <= maxChunkChars) {
        buffer = buffer ? `${buffer}\n\n${trimmed}` : trimmed;
      } else {
        if (buffer) {
          chunks.push({
            headingPath: section.headingPath,
            content: `[${section.headingPath}]\n${buffer}`
          });
          buffer = '';
        }
        if (trimmed.length <= maxChunkChars) {
          buffer = trimmed;
        } else {
          for (let i = 0; i < trimmed.length; i += maxChunkChars) {
            chunks.push({
              headingPath: section.headingPath,
              content: `[${section.headingPath}]\n${trimmed.slice(i, i + maxChunkChars)}`
            });
          }
        }
      }
    }
    if (buffer) {
      chunks.push({
        headingPath: section.headingPath,
        content: `[${section.headingPath}]\n${buffer}`
      });
    }
  }

  return chunks;
}

function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, ch => `\\${ch}`);
}

function normalizeExactQueryPhrase(query: string): string {
  return query
    .trim()
    .replace(/^[？?!！。.,，、：:;；\s]+|[？?!！。.,，、：:;；\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractQueryTerms(query: string): string[] {
  const cleaned = query
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .trim();
  if (!cleaned) return [];

  const tokens = new Set<string>();
  for (const part of cleaned.split(/\s+/)) {
    if (!part) continue;
    tokens.add(part);
    // For CJK phrases >= 4 chars without spaces, add sliding 2-char bigrams for strong recall
    if (/^[\u4e00-\u9fff]{4,}$/.test(part)) {
      for (let i = 0; i <= part.length - 2 && tokens.size < 10; i += 2) {
        tokens.add(part.slice(i, i + 2));
      }
    }
  }
  return [...tokens].slice(0, 8);
}

export type ProjectStatusHint =
  | 'active'
  | 'active_no_pause_notice'
  | 'likely_paused_or_delisted'
  | 'conflicting_check_dates'
  | 'unverified';

export interface ProjectStatusQaEvidence {
  id: string;
  question: string;
  answerPreview: string;
  scopeTag: string;
  occurredAt: string;
  hasPauseOrDelistSignal: boolean;
  hasExplicitResumeSignal: boolean;
  hasActiveSignal: boolean;
}

export interface ProjectStatusDocEvidence {
  docId: string;
  title: string;
  updatedAt: string;
  snippet: string;
  hasPauseOrDelistSignal: boolean;
  hasActiveSignal: boolean;
}

export interface ProjectStatusSignalReport {
  projectName: string;
  searchTerms: string[];
  statusHint: ProjectStatusHint;
  summary: string;
  qaNotices: ProjectStatusQaEvidence[];
  docSignals: ProjectStatusDocEvidence[];
  activeDocTitles: string[];
  archivedDocTitles: string[];
}

const PROJECT_PAUSE_DELIST_RE =
  /(?:当前暂停|已暂停|正式暂停|暂停推广|暂停接单|暂停报备|暂停拉新|已下架|下架了|正式下架|项目下架|已下线|正式下线|下线了|项目下线|停止推广|停推|已停推|已关停|项目关停|已停运|已停止|已结束|暂不开放|停止接单|停止拉新)/;
const PROJECT_EXPLICIT_RESUME_RE =
  /(?:已恢复推广|已恢复上线|恢复正常推广|恢复推广|重新上线|已重新开放|恢复接单|重新开放推广|恢复正常运行)/;
const PROJECT_ACTIVE_CATALOG_RE =
  /(?:当前推荐|当前速推|长期可做|正常在推|正常运行|可正常推广|目前可做|正常开白|正在内测|新上线)/;
const PROJECT_STATUS_TOPIC_RE =
  /(?:下架|下线|暂停|停推|停止|关停|停运|恢复|还能做|在推|速推|推荐|上线|开白)/;

const PROJECT_ALIAS_GROUPS: string[][] = [
  ['macaron', '马卡龙', 'readforever'],
  ['dreamina', '即梦'],
  ['capcut', '剪映海外版'],
  ['pinedrama', '松果短剧'],
  ['dola', '豆包海外版'],
  ['uc网盘', 'uc 网盘'],
  ['夸克网盘', '夸克'],
  ['迅雷网盘', '迅雷浏览器'],
  ['百度网盘', '国际版百度网盘'],
  ['小云雀'],
  ['红果漫剧', '红果短剧'],
  ['番茄小说', '番茄畅听'],
  ['猫箱']
];

const PROJECT_GENERIC_SUFFIX_RE =
  /(?:拉新推广教程|推广拉新教程|拉新教程|推广教程|项目说明|项目推广|小说推文|小说拉新|短剧拉新|漫剧拉新|出镜项目|出境项目|推广项目|拉新项目|拉新|推广|项目|教程)$/i;

export function expandProjectSearchTerms(rawName: string): string[] {
  const cleaned = rawName.trim();
  if (!cleaned) return [];
  const terms = new Set<string>();
  const add = (t: string) => {
    const v = t.trim();
    if (v.length >= 2) terms.add(v);
  };

  add(cleaned);
  // Split parenthetical or slash aliases: e.g. "Macaron（马卡龙AI）" -> ["Macaron", "马卡龙AI"]
  const parts = cleaned
    .replace(/[（()）【】[\]/|｜、,，]+/g, ' ')
    .split(/\s+/)
    .map(p => p.trim())
    .filter(p => p.length >= 2);
  for (const p of parts) {
    add(p);
    const stripped = p.replace(PROJECT_GENERIC_SUFFIX_RE, '').trim();
    if (stripped.length >= 2) add(stripped);
  }

  const fullStripped = cleaned.replace(PROJECT_GENERIC_SUFFIX_RE, '').trim();
  if (fullStripped.length >= 2) add(fullStripped);

  // Add known bilingual aliases when matching a known project family
  const lowerSnapshot = Array.from(terms).map(t => t.toLowerCase());
  for (const group of PROJECT_ALIAS_GROUPS) {
    if (group.some(alias => lowerSnapshot.some(t => t.includes(alias) || alias.includes(t)))) {
      for (const alias of group) add(alias);
    }
  }

  return Array.from(terms).slice(0, 8);
}

function splitMarkdownIntoProjectSections(markdown: string): string[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const sections: string[] = [];
  let current: string[] = [];
  const headingLineRe = /^(?:>\s*)?(?:[^\n#]{0,10}\s*)?#{1,6}\s+/;

  for (const line of lines) {
    if (headingLineRe.test(line) && current.length > 0) {
      sections.push(current.join('\n').trim());
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    sections.push(current.join('\n').trim());
  }
  return sections.filter(Boolean);
}

function cleanSnippetText(raw: string): string {
  return raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[>\s#*-]+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/\n{2,}/g, ' | ')
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMatchingProjectSnippets(markdown: string, searchTerms: string[]): string[] {
  const lowerTerms = searchTerms.map(t => t.toLowerCase());
  const matchesTerm = (s: string) => {
    const low = s.toLowerCase();
    return lowerTerms.some(t => low.includes(t));
  };

  const sections = splitMarkdownIntoProjectSections(markdown);
  const scored: Array<{ text: string; priority: number }> = [];

  for (const sec of sections) {
    if (!matchesTerm(sec)) continue;
    const firstLine = sec.split('\n')[0] ?? '';
    const headingMatches = matchesTerm(firstLine);

    if (headingMatches) {
      const cleaned = cleanSnippetText(sec);
      if (cleaned) {
        const hasSignal =
          PROJECT_PAUSE_DELIST_RE.test(cleaned) ||
          PROJECT_ACTIVE_CATALOG_RE.test(cleaned) ||
          PROJECT_EXPLICIT_RESUME_RE.test(cleaned);
        scored.push({ text: cleaned.slice(0, 280), priority: hasSignal ? 3 : 2 });
      }
      continue;
    }

    // For body mentions inside a large section (e.g. a multi-project overview paragraph),
    // isolate only the specific paragraph mentioning this project to avoid cross-project leakage.
    const paragraphs = sec.split(/\n{2,}/).filter(p => matchesTerm(p));
    for (const para of paragraphs.slice(0, 2)) {
      const cleaned = cleanSnippetText(para);
      if (!cleaned) continue;
      const hasSignal =
        PROJECT_PAUSE_DELIST_RE.test(cleaned) ||
        PROJECT_ACTIVE_CATALOG_RE.test(cleaned) ||
        PROJECT_EXPLICIT_RESUME_RE.test(cleaned);
      if (hasSignal) {
        scored.push({ text: cleaned.slice(0, 280), priority: 1 });
      }
    }
  }

  return scored
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 3)
    .map(s => s.text);
}

export class KnowledgeRepository {
  constructor(private readonly db: CompanionDatabase) {}

  private mapFolder(row: FolderRow): KnowledgeFolder {
    return {
      id: row.id,
      name: row.name,
      parentId: row.parent_id,
      sourceRef: row.source_ref,
      sortOrder: Number(row.sort_order ?? 0),
      docCount: Number(row.doc_count ?? 0),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at)
    };
  }

  private mapSource(row: SourceRow): KnowledgeSource {
    return {
      id: row.id,
      name: row.name,
      sourceType: row.source_type,
      externalRef: row.external_ref,
      scopeTag: row.scope_tag,
      folderId: row.folder_id ?? null,
      tags: parseStringArray(row.tags_json),
      enabled: Boolean(row.enabled),
      syncCursor: row.sync_cursor,
      lastSyncedAt: toIsoOrNull(row.last_synced_at),
      lastError: row.last_error,
      docCount: Number(row.doc_count ?? 0),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at)
    };
  }

  private mapDoc(row: DocRow, includeContent = true): KnowledgeDoc {
    const inferredOrigin: KnowledgeDocOrigin =
      row.origin === 'manual' || row.origin === 'feishu_sync'
        ? row.origin
        : row.doc_token.startsWith('manual_') || row.doc_type === 'markdown'
          ? 'manual'
          : 'feishu_sync';
    return {
      id: row.id,
      sourceId: row.source_id,
      folderId: row.folder_id ?? null,
      docToken: row.doc_token,
      docType: row.doc_type,
      origin: inferredOrigin,
      manuallyModified: Boolean(row.manually_modified ?? inferredOrigin === 'manual'),
      autoClassifiedAt: toIsoOrNull(row.auto_classified_at),
      classificationReason: row.classification_reason ?? '',
      title: row.title,
      url: row.url,
      scopeTag: row.scope_tag,
      tags: parseStringArray(row.tags_json),
      archived: Boolean(row.archived),
      revisionId: row.revision_id,
      remoteUpdatedAt: toIsoOrNull(row.remote_updated_at),
      contentMarkdown: includeContent ? row.content_markdown : '',
      summary: row.summary,
      chunkCount: Number(row.chunk_count),
      syncedAt: toIso(row.synced_at),
      updatedAt: toIso(row.updated_at)
    };
  }

  private mapQa(row: QaRow): QaEntry {
    return {
      id: row.id,
      question: row.question,
      altQuestions: parseStringArray(row.alt_questions_json),
      answer: row.answer,
      scopeTag: row.scope_tag,
      status: row.status,
      sourceFeishuRef: row.source_feishu_ref,
      sourceLabel: row.source_label,
      sanitizationNotes: row.sanitization_notes,
      riskLevel: row.risk_level ?? 'low',
      confidence: Number(row.confidence ?? 1),
      autoManaged: Boolean(row.auto_managed),
      expiresAt: toIsoOrNull(row.expires_at),
      supersedesQaId: row.supersedes_qa_id ?? null,
      curatedReason: row.curated_reason ?? '',
      sourceOccurredAt: toIsoOrNull(row.source_occurred_at),
      sourceEvidence: parseSourceEvidence(row.source_evidence_json),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at)
    };
  }

  private mapCurationEvent(row: QaCurationEventRow): QaCurationEvent {
    return {
      id: row.id,
      action: row.action,
      sourceKind: row.source_kind,
      sourceLabel: row.source_label,
      qaId: row.qa_id ?? null,
      previousQaId: row.previous_qa_id ?? null,
      riskLevel: row.risk_level ?? 'low',
      summary: row.summary,
      reason: row.reason ?? '',
      beforeSnapshot: parseQaSnapshot(row.before_snapshot_json),
      afterSnapshot: parseQaSnapshot(row.after_snapshot_json),
      notifiedFeishu: Boolean(row.notified_feishu),
      rolledBackAt: toIsoOrNull(row.rolled_back_at),
      createdAt: toIso(row.created_at)
    };
  }

  // ==================== FOLDERS (WINDOWS EXPLORER TREE) ====================

  async listFolders(): Promise<KnowledgeFolder[]> {
    const res = await this.db.query<FolderRow>(
      `SELECT f.*, (SELECT COUNT(*) FROM knowledge_docs d WHERE d.folder_id = f.id AND d.archived = FALSE) AS doc_count
       FROM knowledge_folders f
       ORDER BY f.sort_order ASC, f.name ASC`
    );
    return res.rows.map(r => this.mapFolder(r));
  }

  async getFolderById(id: string): Promise<KnowledgeFolder | null> {
    const res = await this.db.query<FolderRow>(
      `SELECT f.*, (SELECT COUNT(*) FROM knowledge_docs d WHERE d.folder_id = f.id AND d.archived = FALSE) AS doc_count
       FROM knowledge_folders f
       WHERE f.id = $1`,
      [id]
    );
    return res.rows[0] ? this.mapFolder(res.rows[0]) : null;
  }

  async ensureUncategorizedFolder(): Promise<string> {
    const existing = await this.db.query<{ id: string }>(
      "SELECT id FROM knowledge_folders WHERE parent_id IS NULL AND name = '未分类' LIMIT 1"
    );
    if (existing.rows[0]?.id) return existing.rows[0].id;
    const id = `fld_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await this.db.query(
      `INSERT INTO knowledge_folders (id, name, parent_id, sort_order)
       VALUES ($1, '未分类', NULL, 0)`,
      [id]
    );
    return id;
  }

  async createFolder(input: CreateKnowledgeFolderInput): Promise<KnowledgeFolder> {
    const parentId = input.parentId?.trim() || null;
    if (parentId) {
      const parent = await this.getFolderById(parentId);
      if (!parent) throw new Error('上级文件夹不存在');
    }
    const id = `fld_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await this.db.query(
      `INSERT INTO knowledge_folders (id, name, parent_id, source_ref)
       VALUES ($1, $2, $3, $4)`,
      [id, input.name.trim(), parentId, input.sourceRef ?? null]
    );
    return (await this.getFolderById(id))!;
  }

  async ensureFolderPath(
    segments: string[],
    rootParentId: string | null = null
  ): Promise<string | null> {
    const cleanSegments = segments.map(s => s.trim()).filter(Boolean);
    if (cleanSegments.length === 0) return rootParentId;

    let currentParentId: string | null = rootParentId;
    for (const seg of cleanSegments) {
      const existing = currentParentId
        ? await this.db.query<{ id: string }>(
            'SELECT id FROM knowledge_folders WHERE parent_id = $1 AND name = $2 LIMIT 1',
            [currentParentId, seg]
          )
        : await this.db.query<{ id: string }>(
            'SELECT id FROM knowledge_folders WHERE parent_id IS NULL AND name = $1 LIMIT 1',
            [seg]
          );

      if (existing.rows[0]?.id) {
        currentParentId = existing.rows[0].id;
      } else {
        const created = await this.createFolder({
          name: seg.slice(0, 100),
          parentId: currentParentId
        });
        currentParentId = created.id;
      }
    }
    return currentParentId;
  }

  async updateFolder(
    id: string,
    patch: UpdateKnowledgeFolderInput
  ): Promise<KnowledgeFolder | null> {
    const existing = await this.getFolderById(id);
    if (!existing) return null;

    let nextParentId = existing.parentId;
    if (patch.parentId !== undefined) {
      nextParentId = patch.parentId?.trim() || null;
      if (nextParentId === id) {
        throw new Error('不能将文件夹移动到自身目录下');
      }
      if (nextParentId) {
        // Prevent cycles: walk ancestors of target parent
        const allFolders = await this.listFolders();
        const byId = new Map(allFolders.map(f => [f.id, f]));
        if (!byId.has(nextParentId)) {
          throw new Error('目标上级文件夹不存在');
        }
        let cursor: string | null = nextParentId;
        while (cursor) {
          if (cursor === id) {
            throw new Error('不能将文件夹移动到它的子文件夹中');
          }
          cursor = byId.get(cursor)?.parentId ?? null;
        }
      }
    }

    await this.db.query(
      `UPDATE knowledge_folders
       SET name = $2, parent_id = $3, sort_order = $4, updated_at = NOW()
       WHERE id = $1`,
      [
        id,
        patch.name !== undefined ? patch.name.trim() : existing.name,
        nextParentId,
        patch.sortOrder !== undefined ? patch.sortOrder : existing.sortOrder
      ]
    );
    return this.getFolderById(id);
  }

  /**
   * Deletes a folder (and any nested subfolders) while safely moving any documents inside
   * up to the deleted folder's parent (or root) so synced knowledge is never accidentally lost.
   */
  async deleteFolder(id: string): Promise<boolean> {
    const target = await this.getFolderById(id);
    if (!target) return false;

    const allFolders = await this.listFolders();
    const descendantIds = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of allFolders) {
        if (f.parentId && descendantIds.has(f.parentId) && !descendantIds.has(f.id)) {
          descendantIds.add(f.id);
          grew = true;
        }
      }
    }

    return this.db.transaction(async tx => {
      await tx.query(
        `UPDATE knowledge_docs
         SET folder_id = $2, updated_at = NOW()
         WHERE folder_id = ANY($1::text[])`,
        [[...descendantIds], target.parentId]
      );
      await tx.query(
        `UPDATE knowledge_sources
         SET folder_id = $2, updated_at = NOW()
         WHERE folder_id = ANY($1::text[])`,
        [[...descendantIds], target.parentId]
      );
      const res = await tx.query('DELETE FROM knowledge_folders WHERE id = $1', [id]);
      return res.rowCount > 0;
    });
  }

  // ==================== TAGS ====================

  async ensureTagsExist(tagNames: string[]): Promise<void> {
    const clean = normalizeTagList(tagNames);
    for (const name of clean) {
      const id = `tag_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      await this.db.query(
        `INSERT INTO knowledge_tags (id, name, color)
         VALUES ($1, $2, $3)
         ON CONFLICT (name) DO NOTHING`,
        [id, name, pickPaletteColor(name)]
      );
    }
  }

  async listTags(): Promise<KnowledgeTag[]> {
    const [tagsRes, docsRes] = await Promise.all([
      this.db.query<TagRow>('SELECT * FROM knowledge_tags ORDER BY name ASC'),
      this.db.query<{ tags_json: string }>('SELECT tags_json FROM knowledge_docs WHERE archived = FALSE')
    ]);

    const counts = new Map<string, number>();
    for (const doc of docsRes.rows) {
      for (const tag of parseStringArray(doc.tags_json)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }

    return tagsRes.rows.map(row => ({
      id: row.id,
      name: row.name,
      color: row.color,
      docCount: counts.get(row.name) ?? 0,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at)
    }));
  }

  async getTagById(id: string): Promise<KnowledgeTag | null> {
    const all = await this.listTags();
    return all.find(t => t.id === id) ?? null;
  }

  async createTag(input: CreateKnowledgeTagInput): Promise<KnowledgeTag> {
    const name = input.name.trim();
    const dup = await this.db.query<{ id: string }>(
      'SELECT id FROM knowledge_tags WHERE name = $1',
      [name]
    );
    if (dup.rows[0]) {
      throw new Error(`标签「${name}」已存在`);
    }
    const id = `tag_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    await this.db.query(
      'INSERT INTO knowledge_tags (id, name, color) VALUES ($1, $2, $3)',
      [id, name, input.color ?? pickPaletteColor(name)]
    );
    return (await this.getTagById(id))!;
  }

  async updateTag(id: string, patch: UpdateKnowledgeTagInput): Promise<KnowledgeTag | null> {
    const existingRes = await this.db.query<TagRow>('SELECT * FROM knowledge_tags WHERE id = $1', [
      id
    ]);
    const existing = existingRes.rows[0];
    if (!existing) return null;

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    const nextColor = patch.color ?? existing.color;

    if (nextName !== existing.name) {
      const dup = await this.db.query<{ id: string }>(
        'SELECT id FROM knowledge_tags WHERE name = $1 AND id <> $2',
        [nextName, id]
      );
      if (dup.rows[0]) {
        throw new Error(`标签「${nextName}」已存在`);
      }
    }

    await this.db.transaction(async tx => {
      await tx.query(
        'UPDATE knowledge_tags SET name = $2, color = $3, updated_at = NOW() WHERE id = $1',
        [id, nextName, nextColor]
      );

      if (nextName !== existing.name) {
        const docs = await tx.query<{ id: string; scope_tag: string; tags_json: string }>(
          'SELECT id, scope_tag, tags_json FROM knowledge_docs'
        );
        for (const doc of docs.rows) {
          const tags = parseStringArray(doc.tags_json);
          const hasOld = tags.includes(existing.name);
          const scopeMatches = doc.scope_tag === existing.name;
          if (!hasOld && !scopeMatches) continue;
          const nextTags = normalizeTagList(tags.map(t => (t === existing.name ? nextName : t)));
          const nextScope = scopeMatches ? nextName : doc.scope_tag;
          await tx.query(
            'UPDATE knowledge_docs SET tags_json = $2, scope_tag = $3, updated_at = NOW() WHERE id = $1',
            [doc.id, JSON.stringify(nextTags), nextScope]
          );
          if (scopeMatches) {
            await tx.query('UPDATE knowledge_chunks SET scope_tag = $2 WHERE doc_id = $1', [
              doc.id,
              nextScope
            ]);
          }
        }
        await tx.query(
          'UPDATE qa_entries SET scope_tag = $2, updated_at = NOW() WHERE scope_tag = $1',
          [existing.name, nextName]
        );
      }
    });

    return this.getTagById(id);
  }

  async deleteTag(id: string): Promise<boolean> {
    const existingRes = await this.db.query<TagRow>('SELECT * FROM knowledge_tags WHERE id = $1', [
      id
    ]);
    const existing = existingRes.rows[0];
    if (!existing) return false;

    return this.db.transaction(async tx => {
      const docs = await tx.query<{ id: string; scope_tag: string; tags_json: string }>(
        'SELECT id, scope_tag, tags_json FROM knowledge_docs'
      );
      for (const doc of docs.rows) {
        const tags = parseStringArray(doc.tags_json);
        const hasOld = tags.includes(existing.name);
        const scopeMatches = doc.scope_tag === existing.name;
        if (!hasOld && !scopeMatches) continue;
        const nextTags = tags.filter(t => t !== existing.name);
        const nextScope = scopeMatches ? (nextTags[0] ?? 'general') : doc.scope_tag;
        await tx.query(
          'UPDATE knowledge_docs SET tags_json = $2, scope_tag = $3, updated_at = NOW() WHERE id = $1',
          [doc.id, JSON.stringify(nextTags), nextScope]
        );
        if (scopeMatches) {
          await tx.query('UPDATE knowledge_chunks SET scope_tag = $2 WHERE doc_id = $1', [
            doc.id,
            nextScope
          ]);
        }
      }
      const res = await tx.query('DELETE FROM knowledge_tags WHERE id = $1', [id]);
      return res.rowCount > 0;
    });
  }

  /**
   * Idempotently seeds a comprehensive agency/coaching folder tree and color-coded tag taxonomy.
   * Existing folders (matched by parent_id + name) and tags (matched by name) are preserved untouched.
   */
  async initPresetTaxonomy(): Promise<{
    createdFolders: number;
    createdTags: number;
    totalFolders: number;
    totalTags: number;
  }> {
    let createdFolders = 0;
    let createdTags = 0;

    for (const rootSpec of PRESET_FOLDER_TREE) {
      const existingRoot = await this.db.query<{ id: string }>(
        'SELECT id FROM knowledge_folders WHERE parent_id IS NULL AND name = $1 LIMIT 1',
        [rootSpec.name]
      );
      let rootId = existingRoot.rows[0]?.id;
      if (!rootId) {
        rootId = `fld_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
        await this.db.query(
          `INSERT INTO knowledge_folders (id, name, parent_id, sort_order)
           VALUES ($1, $2, NULL, $3)`,
          [rootId, rootSpec.name, rootSpec.sortOrder]
        );
        createdFolders += 1;
      }

      const children = rootSpec.children ?? [];
      for (let i = 0; i < children.length; i += 1) {
        const childName = children[i]!;
        const existingChild = await this.db.query<{ id: string }>(
          'SELECT id FROM knowledge_folders WHERE parent_id = $1 AND name = $2 LIMIT 1',
          [rootId, childName]
        );
        if (!existingChild.rows[0]) {
          const childId = `fld_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
          await this.db.query(
            `INSERT INTO knowledge_folders (id, name, parent_id, sort_order)
             VALUES ($1, $2, $3, $4)`,
            [childId, childName, rootId, (i + 1) * 10]
          );
          createdFolders += 1;
        }
      }
    }

    for (const tag of PRESET_TAGS) {
      const id = `tag_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const res = await this.db.query(
        `INSERT INTO knowledge_tags (id, name, color)
         VALUES ($1, $2, $3)
         ON CONFLICT (name) DO NOTHING`,
        [id, tag.name, tag.color]
      );
      if (res.rowCount > 0) createdTags += 1;
    }

    const [folders, tags] = await Promise.all([this.listFolders(), this.listTags()]);
    return {
      createdFolders,
      createdTags,
      totalFolders: folders.length,
      totalTags: tags.length
    };
  }

  // ==================== KNOWLEDGE SOURCES ====================

  async createSource(input: CreateKnowledgeSourceInput): Promise<KnowledgeSource> {
    const id = `src_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const tags = normalizeTagList(input.tags);
    if (tags.length > 0) await this.ensureTagsExist(tags);
    const scopeTag = input.scopeTag?.trim() || tags[0] || 'general';
    await this.db.query(
      `INSERT INTO knowledge_sources (id, name, source_type, external_ref, scope_tag, folder_id, tags_json, enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        input.name,
        input.sourceType,
        input.externalRef,
        scopeTag,
        input.folderId ?? null,
        JSON.stringify(tags),
        input.enabled
      ]
    );
    return (await this.getSourceById(id))!;
  }

  async getSourceById(id: string): Promise<KnowledgeSource | null> {
    const res = await this.db.query<SourceRow>(
      `SELECT s.*, (SELECT COUNT(*) FROM knowledge_docs d WHERE d.source_id = s.id) AS doc_count
       FROM knowledge_sources s
       WHERE s.id = $1`,
      [id]
    );
    return res.rows[0] ? this.mapSource(res.rows[0]) : null;
  }

  async listSources(): Promise<KnowledgeSource[]> {
    const res = await this.db.query<SourceRow>(
      `SELECT s.*, (SELECT COUNT(*) FROM knowledge_docs d WHERE d.source_id = s.id) AS doc_count
       FROM knowledge_sources s
       ORDER BY s.updated_at DESC`
    );
    return res.rows.map(r => this.mapSource(r));
  }

  async updateSourceSyncState(
    id: string,
    patch: { syncCursor?: string | null; lastError?: string; touchSynced?: boolean }
  ): Promise<void> {
    await this.db.query(
      `UPDATE knowledge_sources
       SET sync_cursor = COALESCE($2, sync_cursor),
           last_error = COALESCE($3, last_error),
           last_synced_at = CASE WHEN $4 THEN NOW() ELSE last_synced_at END,
           updated_at = NOW()
       WHERE id = $1`,
      [id, patch.syncCursor ?? null, patch.lastError ?? '', Boolean(patch.touchSynced)]
    );
  }

  async updateSource(id: string, patch: UpdateKnowledgeSourceInput): Promise<KnowledgeSource | null> {
    const existing = await this.getSourceById(id);
    if (!existing) return null;
    await this.db.query(
      `UPDATE knowledge_sources
       SET name = $2,
           scope_tag = $3,
           enabled = $4,
           updated_at = NOW()
       WHERE id = $1`,
      [
        id,
        patch.name?.trim() || existing.name,
        patch.scopeTag?.trim() || existing.scopeTag,
        patch.enabled !== undefined ? patch.enabled : existing.enabled
      ]
    );
    return this.getSourceById(id);
  }

  async deleteSource(id: string): Promise<boolean> {
    const res = await this.db.query('DELETE FROM knowledge_sources WHERE id = $1', [id]);
    return res.rowCount > 0;
  }

  // ==================== DOCS & HYBRID CHUNK RETRIEVAL ====================

  async upsertDocWithChunks(params: {
    sourceId?: string | null;
    folderId?: string | null;
    docToken: string;
    docType?: string;
    origin?: KnowledgeDocOrigin;
    manuallyModified?: boolean;
    title: string;
    url?: string;
    scopeTag: string;
    tags?: string[];
    preserveOrgOnUpdate?: boolean;
    revisionId?: string | null;
    remoteUpdatedAt?: string | null;
    contentMarkdown: string;
    chunks: Array<{ headingPath: string; content: string; embedding: number[] }>;
  }): Promise<KnowledgeDoc> {
    const summary = params.contentMarkdown.replace(/\s+/g, ' ').trim().slice(0, 220);
    const incomingTags = normalizeTagList(params.tags);
    if (incomingTags.length > 0) {
      await this.ensureTagsExist(incomingTags);
    }
    const defaultOrigin: KnowledgeDocOrigin =
      params.origin ??
      (params.docToken.startsWith('manual_') || params.docType === 'markdown'
        ? 'manual'
        : 'feishu_sync');

    return this.db.transaction(async tx => {
      const existing = await tx.query<{
        id: string;
        folder_id: string | null;
        tags_json: string;
        scope_tag: string;
        origin: KnowledgeDocOrigin;
        manually_modified: boolean;
      }>(
        'SELECT id, folder_id, tags_json, scope_tag, origin, manually_modified FROM knowledge_docs WHERE doc_token = $1',
        [params.docToken]
      );
      const docId = existing.rows[0]?.id ?? `doc_${randomUUID().replace(/-/g, '').slice(0, 14)}`;

      let effectiveFolderId = params.folderId ?? null;
      let effectiveTags = incomingTags;
      let effectiveScope = params.scopeTag || incomingTags[0] || 'general';

      if (existing.rows[0]) {
        const prev = existing.rows[0];
        if (params.preserveOrgOnUpdate) {
          effectiveFolderId = prev.folder_id ?? effectiveFolderId;
          const prevTags = parseStringArray(prev.tags_json);
          effectiveTags = prevTags.length > 0 ? prevTags : effectiveTags;
          effectiveScope = prev.scope_tag || effectiveScope;
        } else {
          if (params.folderId === undefined) effectiveFolderId = prev.folder_id;
          if (params.tags === undefined) effectiveTags = parseStringArray(prev.tags_json);
        }

        // Preserve original provenance on updates; flip manually_modified to TRUE if explicitly modified
        const effectiveManuallyModified = params.preserveOrgOnUpdate
          ? Boolean(prev.manually_modified)
          : params.manuallyModified !== undefined
            ? Boolean(prev.manually_modified || params.manuallyModified)
            : Boolean(prev.manually_modified);

        await tx.query(
          `UPDATE knowledge_docs
           SET source_id = COALESCE($2, source_id),
               folder_id = $3,
               doc_type = $4, title = $5, url = $6, scope_tag = $7, tags_json = $8,
               revision_id = $9, remote_updated_at = $10,
               content_markdown = $11, summary = $12, chunk_count = $13,
               manually_modified = $14,
               synced_at = NOW(), updated_at = NOW()
           WHERE id = $1`,
          [
            docId,
            params.sourceId ?? null,
            effectiveFolderId,
            params.docType ?? 'docx',
            params.title,
            params.url ?? '',
            effectiveScope,
            JSON.stringify(effectiveTags),
            params.revisionId ?? null,
            params.remoteUpdatedAt ?? null,
            params.contentMarkdown,
            summary,
            params.chunks.length,
            effectiveManuallyModified
          ]
        );
      } else {
        const initialManuallyModified =
          params.manuallyModified !== undefined
            ? Boolean(params.manuallyModified)
            : defaultOrigin === 'manual';

        await tx.query(
          `INSERT INTO knowledge_docs (
             id, source_id, folder_id, doc_token, doc_type, origin, manually_modified,
             title, url, scope_tag, tags_json,
             revision_id, remote_updated_at, content_markdown, summary, chunk_count
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
          [
            docId,
            params.sourceId ?? null,
            effectiveFolderId,
            params.docToken,
            params.docType ?? 'docx',
            defaultOrigin,
            initialManuallyModified,
            params.title,
            params.url ?? '',
            effectiveScope,
            JSON.stringify(effectiveTags),
            params.revisionId ?? null,
            params.remoteUpdatedAt ?? null,
            params.contentMarkdown,
            summary,
            params.chunks.length
          ]
        );
      }

      await tx.query('DELETE FROM knowledge_chunks WHERE doc_id = $1', [docId]);

      for (let i = 0; i < params.chunks.length; i += 1) {
        const chunk = params.chunks[i]!;
        const chunkId = `${docId}#${i}`;
        await tx.query(
          `INSERT INTO knowledge_chunks (id, doc_id, chunk_index, scope_tag, heading_path, content, embedding)
           VALUES ($1, $2, $3, $4, $5, $6, $7::vector)`,
          [
            chunkId,
            docId,
            i,
            effectiveScope,
            chunk.headingPath,
            chunk.content,
            formatVectorLiteral(chunk.embedding)
          ]
        );
      }

      const saved = await tx.query<DocRow>('SELECT * FROM knowledge_docs WHERE id = $1', [docId]);
      return this.mapDoc(saved.rows[0]!, true);
    });
  }

  async updateDocMetadata(
    docId: string,
    patch: {
      title?: string;
      folderId?: string | null;
      tags?: string[];
      archived?: boolean;
      /** Defaults to true (manual user action locks doc against future auto-reclassification). Pass false for AI/system updates. */
      markManual?: boolean;
      /** Records timestamp of latest AI classification/screening pass. */
      touchAutoClassified?: boolean;
      /** Stores the AI/rule reasoning for why the doc was classified or archived. */
      classificationReason?: string;
    }
  ): Promise<KnowledgeDoc | null> {
    const existing = await this.getDocById(docId);
    if (!existing) return null;

    if (patch.folderId !== undefined && patch.folderId !== null) {
      const folder = await this.getFolderById(patch.folderId);
      if (!folder) throw new Error('目标文件夹不存在');
    }

    const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
    const nextFolderId = patch.folderId !== undefined ? patch.folderId : existing.folderId;
    const nextTags = patch.tags !== undefined ? normalizeTagList(patch.tags) : existing.tags;
    const nextArchived = patch.archived !== undefined ? Boolean(patch.archived) : existing.archived;
    const nextScope =
      patch.tags !== undefined ? (nextTags[0] ?? 'general') : existing.scopeTag;
    const markManual = patch.markManual !== false;
    const nextManuallyModified = markManual ? true : existing.manuallyModified;
    const nextReason =
      patch.classificationReason !== undefined
        ? patch.classificationReason.trim().slice(0, 300)
        : markManual && (patch.folderId !== undefined || patch.archived !== undefined)
          ? ''
          : existing.classificationReason;
    const metadataChanged =
      nextTitle !== existing.title ||
      nextFolderId !== existing.folderId ||
      nextArchived !== existing.archived ||
      nextScope !== existing.scopeTag ||
      JSON.stringify(nextTags) !== JSON.stringify(existing.tags);

    if (nextTags.length > 0) {
      await this.ensureTagsExist(nextTags);
    }

    return this.db.transaction(async tx => {
      await tx.query(
        `UPDATE knowledge_docs
         SET title = $2,
             folder_id = $3,
             tags_json = $4,
             scope_tag = $5,
             archived = $6,
             manually_modified = $7,
             auto_classified_at = CASE WHEN $8 THEN NOW() ELSE auto_classified_at END,
             classification_reason = $9,
             updated_at = CASE WHEN $10 THEN NOW() ELSE updated_at END
         WHERE id = $1`,
        [
          docId,
          nextTitle,
          nextFolderId,
          JSON.stringify(nextTags),
          nextScope,
          nextArchived,
          nextManuallyModified,
          Boolean(patch.touchAutoClassified),
          nextReason,
          markManual || metadataChanged
        ]
      );
      if (nextScope !== existing.scopeTag) {
        await tx.query('UPDATE knowledge_chunks SET scope_tag = $2 WHERE doc_id = $1', [
          docId,
          nextScope
        ]);
      }
      const saved = await tx.query<DocRow>('SELECT * FROM knowledge_docs WHERE id = $1', [docId]);
      return saved.rows[0] ? this.mapDoc(saved.rows[0], true) : null;
    });
  }

  async batchUpdateDocs(input: BatchUpdateDocsInput): Promise<number> {
    if (input.folderId !== undefined && input.folderId !== null) {
      const folder = await this.getFolderById(input.folderId);
      if (!folder) throw new Error('目标文件夹不存在');
    }

    const addTags = normalizeTagList(input.addTags);
    const removeSet = new Set(normalizeTagList(input.removeTags));
    if (addTags.length > 0) await this.ensureTagsExist(addTags);

    let updatedCount = 0;
    await this.db.transaction(async tx => {
      for (const docId of input.docIds) {
        const rowRes = await tx.query<DocRow>('SELECT * FROM knowledge_docs WHERE id = $1', [
          docId
        ]);
        const row = rowRes.rows[0];
        if (!row) continue;

        const nextFolderId = input.folderId !== undefined ? input.folderId : row.folder_id;
        const nextArchived =
          input.archived !== undefined ? Boolean(input.archived) : Boolean(row.archived);
        let nextTags = parseStringArray(row.tags_json);
        let tagsChanged = false;
        if (addTags.length > 0) {
          nextTags = normalizeTagList([...nextTags, ...addTags]);
          tagsChanged = true;
        }
        if (removeSet.size > 0) {
          nextTags = nextTags.filter(t => !removeSet.has(t));
          tagsChanged = true;
        }
        const nextScope = tagsChanged ? (nextTags[0] ?? 'general') : row.scope_tag;

        await tx.query(
          `UPDATE knowledge_docs
           SET folder_id = $2,
               tags_json = $3,
               scope_tag = $4,
               archived = $5,
               manually_modified = TRUE,
               updated_at = NOW()
           WHERE id = $1`,
          [docId, nextFolderId, JSON.stringify(nextTags), nextScope, nextArchived]
        );
        if (nextScope !== row.scope_tag) {
          await tx.query('UPDATE knowledge_chunks SET scope_tag = $2 WHERE doc_id = $1', [
            docId,
            nextScope
          ]);
        }
        updatedCount += 1;
      }
    });
    return updatedCount;
  }

  async listDocs(filters?: {
    scopeTag?: string;
    folderId?: string;
    rootOnly?: boolean;
    tag?: string;
    archived?: boolean;
    query?: string;
    limit?: number;
  }): Promise<KnowledgeDoc[]> {
    const limit = Math.min(Math.max(filters?.limit ?? 500, 1), 5000);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters?.archived !== undefined) {
      params.push(Boolean(filters.archived));
      clauses.push(`archived = $${params.length}`);
    }
    if (filters?.scopeTag) {
      params.push(filters.scopeTag);
      clauses.push(
        `(scope_tag = $${params.length} OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags_json::jsonb) AS t(val) WHERE t.val = $${params.length}))`
      );
    }
    if (filters?.tag) {
      params.push(filters.tag);
      clauses.push(
        `EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags_json::jsonb) AS t(val) WHERE t.val = $${params.length})`
      );
    }
    if (filters?.rootOnly) {
      clauses.push('folder_id IS NULL');
    } else if (filters?.folderId) {
      params.push(filters.folderId);
      clauses.push(`folder_id = $${params.length}`);
    }
    if (filters?.query?.trim()) {
      params.push(`%${filters.query.trim()}%`);
      clauses.push(`(title ILIKE $${params.length} OR content_markdown ILIKE $${params.length})`);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);
    const res = await this.db.query<DocRow>(
      `SELECT * FROM knowledge_docs ${where} ORDER BY updated_at DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map(r => this.mapDoc(r, false));
  }

  async getDocByToken(docToken: string): Promise<KnowledgeDoc | null> {
    const res = await this.db.query<DocRow>(
      'SELECT * FROM knowledge_docs WHERE doc_token = $1 LIMIT 1',
      [docToken]
    );
    return res.rows[0] ? this.mapDoc(res.rows[0], false) : null;
  }

  async getDocById(docId: string): Promise<KnowledgeDoc | null> {
    const res = await this.db.query<DocRow>('SELECT * FROM knowledge_docs WHERE id = $1', [docId]);
    return res.rows[0] ? this.mapDoc(res.rows[0], true) : null;
  }

  async deleteDoc(docId: string): Promise<boolean> {
    const res = await this.db.query('DELETE FROM knowledge_docs WHERE id = $1', [docId]);
    return res.rowCount > 0;
  }

  /**
   * Hybrid retrieval: combines pgvector cosine similarity + exact phrase match + BM25 (ParadeDB) /
   * ranked CJK keyword match via symmetric RRF.
   * Matches either `scope_tag` or any document tag in `tags_json` against `allowedScopes` (or all if `'*'`).
   */
  async searchDocChunksHybrid(params: {
    query: string;
    queryEmbedding: number[];
    allowedScopes: string[];
    limit?: number;
  }): Promise<KnowledgeChunkHit[]> {
    const limit = Math.min(Math.max(params.limit ?? 8, 1), 40);
    const vecLimit = Math.min(Math.max(limit * 2, 24), 60);
    const kwLimit = Math.min(Math.max(limit * 2, 24), 60);
    const scopes = params.allowedScopes.length > 0 ? params.allowedScopes : ['general'];
    const vecLit = formatVectorLiteral(params.queryEmbedding);
    const exactPhrase = normalizeExactQueryPhrase(params.query);

    type ChunkRow = {
      chunk_id: string;
      doc_id: string;
      doc_title: string;
      doc_url: string;
      scope_tag: string;
      tags_json: string;
      heading_path: string;
      content: string;
      vec_score: number;
    };

    const scopePredicate = (paramIdx: number) =>
      `('*' = ANY($${paramIdx}::text[]) OR c.scope_tag = ANY($${paramIdx}::text[]) OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(d.tags_json::jsonb) AS t(val) WHERE t.val = ANY($${paramIdx}::text[])))`;

    // 1. Vector similarity top-K (strictly excludes archived docs!)
    const vecRes = await this.db.query<ChunkRow>(
      `SELECT c.id AS chunk_id, c.doc_id, d.title AS doc_title, d.url AS doc_url,
              c.scope_tag, d.tags_json, c.heading_path, c.content,
              (1 - (c.embedding <=> $1::vector)) AS vec_score
       FROM knowledge_chunks c
       JOIN knowledge_docs d ON d.id = c.doc_id
       WHERE d.archived = FALSE AND ${scopePredicate(2)} AND c.embedding IS NOT NULL
       ORDER BY c.embedding <=> $1::vector ASC
       LIMIT $3`,
      [vecLit, scopes, vecLimit]
    );

    // 2a. Exact normalized phrase recall (guarantees verbatim FAQ / term queries always reach RRF & Rerank)
    let exactRows: ChunkRow[] = [];
    if (exactPhrase.length >= 3) {
      const exactPattern = `%${escapeSqlLikePattern(exactPhrase)}%`;
      const exactRes = await this.db.query<ChunkRow>(
        `SELECT c.id AS chunk_id, c.doc_id, d.title AS doc_title, d.url AS doc_url,
                c.scope_tag, d.tags_json, c.heading_path, c.content, 0.85 AS vec_score
         FROM knowledge_chunks c
         JOIN knowledge_docs d ON d.id = c.doc_id
         WHERE d.archived = FALSE AND ${scopePredicate(1)}
           AND (c.content ILIKE $2 ESCAPE '\\' OR c.heading_path ILIKE $2 ESCAPE '\\')
         ORDER BY (CASE WHEN c.heading_path ILIKE $2 ESCAPE '\\' THEN 1 ELSE 0 END) DESC,
                  length(c.content) ASC
         LIMIT 12`,
        [scopes, exactPattern]
      );
      exactRows = exactRes.rows;
    }

    // 2b. Lexical / BM25 top-K
    const kwRows: ChunkRow[] = [];
    let usedBm25 = false;
    if (this.db.hasBm25 && params.query.trim()) {
      try {
        const bmRes = await this.db.query<ChunkRow>(
          `SELECT c.id AS chunk_id, c.doc_id, d.title AS doc_title, d.url AS doc_url,
                  c.scope_tag, d.tags_json, c.heading_path, c.content,
                  paradedb.score(c.id) AS vec_score
           FROM knowledge_chunks c
           JOIN knowledge_docs d ON d.id = c.doc_id
           WHERE d.archived = FALSE AND ${scopePredicate(2)} AND c.content @@@ $1
           ORDER BY paradedb.score(c.id) DESC
           LIMIT $3`,
          [params.query.trim(), scopes, kwLimit]
        );
        if (bmRes.rows.length > 0) {
          usedBm25 = true;
          kwRows.push(...bmRes.rows);
        }
      } catch {
        // Fall through to portable CJK ranked ILIKE matcher
      }
    }

    if (kwRows.length === 0) {
      const terms = extractQueryTerms(params.query);
      if (terms.length > 0) {
        const orConditions: string[] = [];
        const scoreExprs: string[] = [];
        const sqlParams: unknown[] = [scopes];

        if (exactPhrase.length >= 3) {
          sqlParams.push(`%${escapeSqlLikePattern(exactPhrase)}%`);
          const idx = sqlParams.length;
          scoreExprs.push(
            `(CASE WHEN c.heading_path ILIKE $${idx} ESCAPE '\\' THEN 60 WHEN c.content ILIKE $${idx} ESCAPE '\\' THEN 40 ELSE 0 END)`
          );
        }

        for (const term of terms) {
          sqlParams.push(`%${escapeSqlLikePattern(term)}%`);
          const idx = sqlParams.length;
          orConditions.push(
            `(c.content ILIKE $${idx} ESCAPE '\\' OR c.heading_path ILIKE $${idx} ESCAPE '\\')`
          );
          scoreExprs.push(
            `(CASE WHEN c.heading_path ILIKE $${idx} ESCAPE '\\' THEN 2 ELSE 0 END + CASE WHEN c.content ILIKE $${idx} ESCAPE '\\' THEN 1 ELSE 0 END)`
          );
        }
        sqlParams.push(kwLimit);
        const likeRes = await this.db.query<ChunkRow>(
          `SELECT c.id AS chunk_id, c.doc_id, d.title AS doc_title, d.url AS doc_url,
                  c.scope_tag, d.tags_json, c.heading_path, c.content, 0.5 AS vec_score
           FROM knowledge_chunks c
           JOIN knowledge_docs d ON d.id = c.doc_id
           WHERE d.archived = FALSE AND ${scopePredicate(1)} AND (${orConditions.join(' OR ')})
           ORDER BY (${scoreExprs.join(' + ')}) DESC, length(c.content) ASC
           LIMIT $${sqlParams.length}`,
          sqlParams
        );
        kwRows.push(...likeRes.rows);
      }
    }

    // 3. Symmetric Reciprocal Rank Fusion (RRF) with exact-phrase boost and gentle cosine tie-breaker
    const rrfK = 40;
    const scoreMap = new Map<string, { item: ChunkRow; rrf: number; rawVec: number }>();

    vecRes.rows.forEach((row, idx) => {
      const vecScore = Math.max(0, Number(row.vec_score) || 0);
      scoreMap.set(row.chunk_id, {
        item: row,
        rrf: 1 / (rrfK + idx + 1) + vecScore * 0.002,
        rawVec: vecScore
      });
    });

    const kwWeight = usedBm25 ? 1.0 : 0.85;
    kwRows.forEach((row, idx) => {
      const bonus = kwWeight / (rrfK + idx + 1);
      const existing = scoreMap.get(row.chunk_id);
      if (existing) {
        existing.rrf += bonus;
      } else {
        scoreMap.set(row.chunk_id, { item: row, rrf: bonus, rawVec: 0.4 });
      }
    });

    exactRows.forEach((row, idx) => {
      const bonus = 1.25 / (rrfK + idx + 1);
      const existing = scoreMap.get(row.chunk_id);
      if (existing) {
        existing.rrf += bonus;
      } else {
        scoreMap.set(row.chunk_id, { item: row, rrf: bonus, rawVec: 0.55 });
      }
    });

    const ranked = [...scoreMap.values()]
      .sort((a, b) => b.rrf - a.rrf)
      .slice(0, limit);

    const maxRrf = ranked[0]?.rrf || 1;
    return ranked.map(entry => ({
      chunkId: entry.item.chunk_id,
      docId: entry.item.doc_id,
      docTitle: entry.item.doc_title,
      docUrl: entry.item.doc_url,
      scopeTag: entry.item.scope_tag,
      tags: parseStringArray(entry.item.tags_json),
      headingPath: entry.item.heading_path,
      content: entry.item.content,
      score: Number(Math.min(1, Math.max(entry.rawVec, (entry.rrf / maxRrf) * 0.92)).toFixed(4))
    }));
  }

  // ==================== CURATED Q&A LIBRARY & AUTOPILOT ====================

  async createQa(input: CreateQaInput, embedding: number[]): Promise<QaEntry> {
    const id = `qa_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await this.db.query(
      `INSERT INTO qa_entries (
         id, question, alt_questions_json, answer, scope_tag, status,
         source_feishu_ref, source_label, sanitization_notes,
         risk_level, confidence, auto_managed, expires_at, supersedes_qa_id, curated_reason,
         source_occurred_at, source_evidence_json,
         embedding
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::vector)`,
      [
        id,
        input.question,
        JSON.stringify(input.altQuestions),
        input.answer,
        input.scopeTag,
        input.status,
        input.sourceFeishuRef ?? null,
        input.sourceLabel,
        input.sanitizationNotes,
        input.riskLevel ?? 'low',
        input.confidence ?? 1,
        Boolean(input.autoManaged),
        input.expiresAt ?? null,
        input.supersedesQaId ?? null,
        input.curatedReason ?? '',
        input.sourceOccurredAt ?? null,
        JSON.stringify(input.sourceEvidence ?? []),
        formatVectorLiteral(embedding)
      ]
    );
    return (await this.getQaById(id))!;
  }

  async getQaById(id: string): Promise<QaEntry | null> {
    const res = await this.db.query<QaRow>('SELECT * FROM qa_entries WHERE id = $1', [id]);
    return res.rows[0] ? this.mapQa(res.rows[0]) : null;
  }

  async listQa(filters?: {
    status?: QaStatus;
    scopeTag?: string;
    query?: string;
    limit?: number;
  }): Promise<QaEntry[]> {
    const limit = Math.min(Math.max(filters?.limit ?? 150, 1), 300);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters?.status) {
      params.push(filters.status);
      clauses.push(`status = $${params.length}`);
    }
    if (filters?.scopeTag) {
      params.push(filters.scopeTag);
      clauses.push(`scope_tag = $${params.length}`);
    }
    if (filters?.query?.trim()) {
      params.push(`%${filters.query.trim()}%`);
      clauses.push(
        `(question ILIKE $${params.length} OR alt_questions_json ILIKE $${params.length} OR answer ILIKE $${params.length} OR scope_tag ILIKE $${params.length})`
      );
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);
    const res = await this.db.query<QaRow>(
      `SELECT * FROM qa_entries ${where} ORDER BY COALESCE(source_occurred_at, updated_at) DESC, updated_at DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map(r => this.mapQa(r));
  }

  async updateQa(id: string, patch: UpdateQaInput, newEmbedding?: number[]): Promise<QaEntry | null> {
    const existing = await this.getQaById(id);
    if (!existing) return null;

    const nextExpiresAt =
      patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt;
    const nextSourceOccurredAt =
      patch.sourceOccurredAt !== undefined ? patch.sourceOccurredAt : existing.sourceOccurredAt;
    const nextSourceEvidence =
      patch.sourceEvidence !== undefined ? patch.sourceEvidence : existing.sourceEvidence;

    if (newEmbedding) {
      await this.db.query(
        `UPDATE qa_entries
         SET question = $2, alt_questions_json = $3, answer = $4,
             scope_tag = $5, status = $6,
             risk_level = $7, confidence = $8, auto_managed = $9,
             expires_at = $10, curated_reason = $11, sanitization_notes = $12,
             source_occurred_at = $13, source_evidence_json = $14,
             embedding = $15::vector, updated_at = NOW()
         WHERE id = $1`,
        [
          id,
          patch.question ?? existing.question,
          JSON.stringify(patch.altQuestions ?? existing.altQuestions),
          patch.answer ?? existing.answer,
          patch.scopeTag ?? existing.scopeTag,
          patch.status ?? existing.status,
          patch.riskLevel ?? existing.riskLevel,
          patch.confidence ?? existing.confidence,
          patch.autoManaged !== undefined ? patch.autoManaged : existing.autoManaged,
          nextExpiresAt,
          patch.curatedReason ?? existing.curatedReason,
          patch.sanitizationNotes ?? existing.sanitizationNotes,
          nextSourceOccurredAt,
          JSON.stringify(nextSourceEvidence),
          formatVectorLiteral(newEmbedding)
        ]
      );
    } else {
      await this.db.query(
        `UPDATE qa_entries
         SET question = $2, alt_questions_json = $3, answer = $4,
             scope_tag = $5, status = $6,
             risk_level = $7, confidence = $8, auto_managed = $9,
             expires_at = $10, curated_reason = $11, sanitization_notes = $12,
             source_occurred_at = $13, source_evidence_json = $14,
             updated_at = NOW()
         WHERE id = $1`,
        [
          id,
          patch.question ?? existing.question,
          JSON.stringify(patch.altQuestions ?? existing.altQuestions),
          patch.answer ?? existing.answer,
          patch.scopeTag ?? existing.scopeTag,
          patch.status ?? existing.status,
          patch.riskLevel ?? existing.riskLevel,
          patch.confidence ?? existing.confidence,
          patch.autoManaged !== undefined ? patch.autoManaged : existing.autoManaged,
          nextExpiresAt,
          patch.curatedReason ?? existing.curatedReason,
          patch.sanitizationNotes ?? existing.sanitizationNotes,
          nextSourceOccurredAt,
          JSON.stringify(nextSourceEvidence)
        ]
      );
    }
    return this.getQaById(id);
  }

  async deleteQa(id: string): Promise<boolean> {
    const res = await this.db.query('DELETE FROM qa_entries WHERE id = $1', [id]);
    return res.rowCount > 0;
  }

  /**
   * Archives any approved Q&A whose TTL (`expires_at`) has elapsed and returns the expired rows.
   */
  async archiveExpiredQa(): Promise<QaEntry[]> {
    const due = await this.db.query<QaRow>(
      `SELECT * FROM qa_entries
       WHERE status = 'approved' AND expires_at IS NOT NULL AND expires_at <= NOW()
       ORDER BY expires_at ASC`
    );
    if (due.rows.length === 0) return [];
    const ids = due.rows.map(r => r.id);
    await this.db.query(
      `UPDATE qa_entries
       SET status = 'archived',
           curated_reason = CASE
             WHEN curated_reason = '' THEN '限时生效已到期，系统自动下架归档'
             ELSE curated_reason || '（已到期自动下架）'
           END,
           updated_at = NOW()
       WHERE id = ANY($1::text[])`,
      [ids]
    );
    return due.rows.map(r => this.mapQa(r));
  }

  /**
   * Finds semantically/lexically similar active (`approved` or `draft`) Q&As across ALL scopes
   * so the Autonomous AI Curator can deduplicate, merge, or supersede stale rules.
   */
  async searchSimilarQaForCuration(params: {
    query: string;
    queryEmbedding: number[];
    limit?: number;
  }): Promise<Array<{ entry: QaEntry; score: number }>> {
    const limit = Math.min(Math.max(params.limit ?? 5, 1), 15);
    const vecLit = formatVectorLiteral(params.queryEmbedding);

    type ScoredQaRow = QaRow & { vec_score: number };

    const vecRes = await this.db.query<ScoredQaRow>(
      `SELECT *, (1 - (embedding <=> $1::vector)) AS vec_score
       FROM qa_entries
       WHERE status IN ('approved', 'draft')
         AND (expires_at IS NULL OR expires_at > NOW())
         AND embedding IS NOT NULL
       ORDER BY embedding <=> $1::vector ASC
       LIMIT $2`,
      [vecLit, limit * 2]
    );

    const terms = extractQueryTerms(params.query);
    let kwRows: ScoredQaRow[] = [];
    if (terms.length > 0) {
      const orConditions: string[] = [];
      const sqlParams: unknown[] = [];
      for (const term of terms) {
        sqlParams.push(`%${term}%`);
        orConditions.push(
          `(question ILIKE $${sqlParams.length} OR alt_questions_json ILIKE $${sqlParams.length} OR answer ILIKE $${sqlParams.length})`
        );
      }
      sqlParams.push(limit * 2);
      const likeRes = await this.db.query<ScoredQaRow>(
        `SELECT *, 0.55 AS vec_score
         FROM qa_entries
         WHERE status IN ('approved', 'draft')
           AND (expires_at IS NULL OR expires_at > NOW())
           AND (${orConditions.join(' OR ')})
         LIMIT $${sqlParams.length}`,
        sqlParams
      );
      kwRows = likeRes.rows;
    }

    const rrfK = 30;
    const scoreMap = new Map<string, { row: ScoredQaRow; rrf: number; rawVec: number }>();

    vecRes.rows.forEach((row, idx) => {
      const vecScore = Math.max(0, Number(row.vec_score) || 0);
      scoreMap.set(row.id, {
        row,
        rrf: 1 / (rrfK + idx + 1) + vecScore * 0.04,
        rawVec: vecScore
      });
    });

    kwRows.forEach((row, idx) => {
      const bonus = 1 / (rrfK + idx + 1);
      const existing = scoreMap.get(row.id);
      if (existing) {
        existing.rrf += bonus;
      } else {
        scoreMap.set(row.id, { row, rrf: bonus, rawVec: 0.45 });
      }
    });

    const ranked = [...scoreMap.values()]
      .sort((a, b) => b.rrf - a.rrf)
      .slice(0, limit);

    return ranked.map(item => ({
      entry: this.mapQa(item.row),
      score: Number(Math.min(1, Math.max(item.rawVec, item.rrf * 15)).toFixed(4))
    }));
  }

  /**
   * STRICT INVARIANT: Only returns non-expired `status = 'approved'` Q&A rows within `allowedScopes` (or all if `'*'`).
   * Unreviewed drafts and expired temporary announcements are NEVER visible to customers.
   */
  async searchApprovedQaHybrid(params: {
    query: string;
    queryEmbedding: number[];
    allowedScopes: string[];
    limit?: number;
  }): Promise<QaHit[]> {
    const limit = Math.min(Math.max(params.limit ?? 5, 1), 40);
    const vecLimit = Math.min(Math.max(limit * 2, 20), 60);
    const kwLimit = Math.min(Math.max(limit * 2, 20), 60);
    const scopes = params.allowedScopes.length > 0 ? params.allowedScopes : ['general'];
    const vecLit = formatVectorLiteral(params.queryEmbedding);
    const exactPhrase = normalizeExactQueryPhrase(params.query);

    type QaScoreRow = {
      id: string;
      question: string;
      answer: string;
      scope_tag: string;
      vec_score: number;
    };

    const scopeWhere = (idx: number) =>
      `('*' = ANY($${idx}::text[]) OR scope_tag = ANY($${idx}::text[]))`;

    const vecRes = await this.db.query<QaScoreRow>(
      `SELECT id, question, answer, scope_tag,
              (1 - (embedding <=> $1::vector)) AS vec_score
       FROM qa_entries
       WHERE status = 'approved'
         AND (expires_at IS NULL OR expires_at > NOW())
         AND ${scopeWhere(2)}
         AND embedding IS NOT NULL
       ORDER BY embedding <=> $1::vector ASC
       LIMIT $3`,
      [vecLit, scopes, vecLimit]
    );

    let exactRows: QaScoreRow[] = [];
    if (exactPhrase.length >= 3) {
      const exactPattern = `%${escapeSqlLikePattern(exactPhrase)}%`;
      const exactRes = await this.db.query<QaScoreRow>(
        `SELECT id, question, answer, scope_tag, 0.85 AS vec_score
         FROM qa_entries
         WHERE status = 'approved'
           AND (expires_at IS NULL OR expires_at > NOW())
           AND ${scopeWhere(1)}
           AND (question ILIKE $2 ESCAPE '\\' OR alt_questions_json ILIKE $2 ESCAPE '\\' OR answer ILIKE $2 ESCAPE '\\')
         ORDER BY (CASE WHEN question ILIKE $2 ESCAPE '\\' OR alt_questions_json ILIKE $2 ESCAPE '\\' THEN 1 ELSE 0 END) DESC,
                  length(answer) ASC
         LIMIT 10`,
        [scopes, exactPattern]
      );
      exactRows = exactRes.rows;
    }

    const terms = extractQueryTerms(params.query);
    let kwRows: QaScoreRow[] = [];
    if (terms.length > 0) {
      const orConditions: string[] = [];
      const scoreExprs: string[] = [];
      const sqlParams: unknown[] = [scopes];

      if (exactPhrase.length >= 3) {
        sqlParams.push(`%${escapeSqlLikePattern(exactPhrase)}%`);
        const idx = sqlParams.length;
        scoreExprs.push(
          `(CASE WHEN question ILIKE $${idx} ESCAPE '\\' OR alt_questions_json ILIKE $${idx} ESCAPE '\\' THEN 60 WHEN answer ILIKE $${idx} ESCAPE '\\' THEN 40 ELSE 0 END)`
        );
      }

      for (const term of terms) {
        sqlParams.push(`%${escapeSqlLikePattern(term)}%`);
        const idx = sqlParams.length;
        orConditions.push(
          `(question ILIKE $${idx} ESCAPE '\\' OR alt_questions_json ILIKE $${idx} ESCAPE '\\' OR answer ILIKE $${idx} ESCAPE '\\')`
        );
        scoreExprs.push(
          `(CASE WHEN question ILIKE $${idx} ESCAPE '\\' OR alt_questions_json ILIKE $${idx} ESCAPE '\\' THEN 2 ELSE 0 END + CASE WHEN answer ILIKE $${idx} ESCAPE '\\' THEN 1 ELSE 0 END)`
        );
      }
      sqlParams.push(kwLimit);
      const likeRes = await this.db.query<QaScoreRow>(
        `SELECT id, question, answer, scope_tag, 0.55 AS vec_score
         FROM qa_entries
         WHERE status = 'approved'
           AND (expires_at IS NULL OR expires_at > NOW())
           AND ${scopeWhere(1)}
           AND (${orConditions.join(' OR ')})
         ORDER BY (${scoreExprs.join(' + ')}) DESC, length(answer) ASC
         LIMIT $${sqlParams.length}`,
        sqlParams
      );
      kwRows = likeRes.rows;
    }

    const rrfK = 40;
    const scoreMap = new Map<string, { item: QaScoreRow; rrf: number; rawVec: number }>();

    vecRes.rows.forEach((row, idx) => {
      const vecScore = Math.max(0, Number(row.vec_score) || 0);
      scoreMap.set(row.id, {
        item: row,
        rrf: 1 / (rrfK + idx + 1) + vecScore * 0.002,
        rawVec: vecScore
      });
    });

    kwRows.forEach((row, idx) => {
      const bonus = 0.85 / (rrfK + idx + 1);
      const existing = scoreMap.get(row.id);
      if (existing) {
        existing.rrf += bonus;
      } else {
        scoreMap.set(row.id, { item: row, rrf: bonus, rawVec: 0.45 });
      }
    });

    exactRows.forEach((row, idx) => {
      const bonus = 1.25 / (rrfK + idx + 1);
      const existing = scoreMap.get(row.id);
      if (existing) {
        existing.rrf += bonus;
      } else {
        scoreMap.set(row.id, { item: row, rrf: bonus, rawVec: 0.55 });
      }
    });

    const ranked = [...scoreMap.values()]
      .sort((a, b) => b.rrf - a.rrf)
      .slice(0, limit);

    const maxRrf = ranked[0]?.rrf || 1;
    return ranked.map(entry => ({
      id: entry.item.id,
      question: entry.item.question,
      answer: entry.item.answer,
      scopeTag: entry.item.scope_tag,
      score: Number(Math.min(1, Math.max(entry.rawVec, (entry.rrf / maxRrf) * 0.94)).toFixed(4))
    }));
  }

  // ==================== QA AUTOPILOT CURATION AUDIT EVENTS ====================

  async recordCurationEvent(input: {
    action: QaCurationAction;
    sourceKind: QaCurationSourceKind;
    sourceLabel: string;
    qaId?: string | null;
    previousQaId?: string | null;
    riskLevel?: QaRiskLevel;
    summary: string;
    reason?: string;
    beforeSnapshot?: QaSnapshot | null;
    afterSnapshot?: QaSnapshot | null;
    notifiedFeishu?: boolean;
  }): Promise<QaCurationEvent> {
    const id = `qev_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await this.db.query(
      `INSERT INTO qa_curation_events (
         id, action, source_kind, source_label, qa_id, previous_qa_id,
         risk_level, summary, reason, before_snapshot_json, after_snapshot_json, notified_feishu
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        id,
        input.action,
        input.sourceKind,
        input.sourceLabel,
        input.qaId ?? null,
        input.previousQaId ?? null,
        input.riskLevel ?? 'low',
        input.summary,
        input.reason ?? '',
        input.beforeSnapshot ? JSON.stringify(input.beforeSnapshot) : null,
        input.afterSnapshot ? JSON.stringify(input.afterSnapshot) : null,
        Boolean(input.notifiedFeishu)
      ]
    );
    return (await this.getCurationEventById(id))!;
  }

  async getCurationEventById(id: string): Promise<QaCurationEvent | null> {
    const res = await this.db.query<QaCurationEventRow>(
      'SELECT * FROM qa_curation_events WHERE id = $1',
      [id]
    );
    return res.rows[0] ? this.mapCurationEvent(res.rows[0]) : null;
  }

  async listCurationEvents(limit = 60): Promise<QaCurationEvent[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const res = await this.db.query<QaCurationEventRow>(
      'SELECT * FROM qa_curation_events ORDER BY created_at DESC LIMIT $1',
      [safeLimit]
    );
    return res.rows.map(r => this.mapCurationEvent(r));
  }

  async markCurationEventRolledBack(id: string): Promise<QaCurationEvent | null> {
    await this.db.query(
      'UPDATE qa_curation_events SET rolled_back_at = NOW() WHERE id = $1',
      [id]
    );
    return this.getCurationEventById(id);
  }

  async markCurationEventsNotified(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.query(
      'UPDATE qa_curation_events SET notified_feishu = TRUE WHERE id = ANY($1::text[])',
      [ids]
    );
  }

  async clearCurationEvents(): Promise<number> {
    const res = await this.db.query('DELETE FROM qa_curation_events');
    return res.rowCount;
  }

  /**
   * Cross-checks multiple knowledge sources (approved Q&As sorted newest-first, active hub/catalog
   * docs with heading-isolated snippets, and active vs archived SOP docs) to verify whether one or
   * more candidate promotion projects are currently running, paused, or delisted.
   */
  async inspectProjectStatusSignals(params: {
    projectNames: string[];
    allowedScopes: string[];
  }): Promise<ProjectStatusSignalReport[]> {
    const scopes = params.allowedScopes.length > 0 ? params.allowedScopes : ['general'];
    const scopeWhereQa = (idx: number) => `('*' = ANY($${idx}::text[]) OR scope_tag = ANY($${idx}::text[]))`;
    const scopeWhereDoc = (idx: number) =>
      `('*' = ANY($${idx}::text[]) OR scope_tag = ANY($${idx}::text[]) OR EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(
          CASE WHEN tags_json LIKE '[%' THEN tags_json::jsonb ELSE '[]'::jsonb END
        ) AS t(tag) WHERE t.tag = ANY($${idx}::text[])
      ))`;

    const reports: ProjectStatusSignalReport[] = [];

    for (const rawName of params.projectNames.slice(0, 5)) {
      const projectName = rawName.trim();
      if (!projectName) continue;
      const searchTerms = expandProjectSearchTerms(projectName);
      if (searchTerms.length === 0) continue;

      const qaParams: unknown[] = [scopes];
      const qaOrs: string[] = [];
      const docParams: unknown[] = [scopes];
      const docOrs: string[] = [];

      for (const term of searchTerms) {
        const escaped = term.replace(/[\\%_]/g, ch => `\\${ch}`);
        const pattern = `%${escaped}%`;
        qaParams.push(pattern);
        const qIdx = qaParams.length;
        qaOrs.push(
          `question ILIKE $${qIdx} ESCAPE '\\' OR answer ILIKE $${qIdx} ESCAPE '\\' OR scope_tag ILIKE $${qIdx} ESCAPE '\\'`
        );

        docParams.push(pattern);
        const dIdx = docParams.length;
        docOrs.push(
          `title ILIKE $${dIdx} ESCAPE '\\' OR content_markdown ILIKE $${dIdx} ESCAPE '\\'`
        );
      }

      const [qaRes, docRes] = await Promise.all([
        this.db.query<{
          id: string;
          question: string;
          answer: string;
          scope_tag: string;
          source_occurred_at: string | Date | null;
          updated_at: string | Date;
        }>(
          `SELECT id, question, answer, scope_tag, source_occurred_at, updated_at
           FROM qa_entries
           WHERE status = 'approved'
             AND (expires_at IS NULL OR expires_at > NOW())
             AND ${scopeWhereQa(1)}
             AND (${qaOrs.join(' OR ')})
           ORDER BY COALESCE(source_occurred_at, updated_at) DESC
           LIMIT 12`,
          qaParams
        ),
        this.db.query<{
          id: string;
          title: string;
          archived: boolean;
          content_markdown: string;
          updated_at: string | Date;
        }>(
          `SELECT id, title, archived, content_markdown, updated_at
           FROM knowledge_docs
           WHERE ${scopeWhereDoc(1)}
             AND (${docOrs.join(' OR ')})
           ORDER BY archived ASC, updated_at DESC
           LIMIT 25`,
          docParams
        )
      ]);

      const lowerTerms = searchTerms.map(t => t.toLowerCase());
      const titleMatchesProject = (title: string) => {
        const low = title.toLowerCase();
        return lowerTerms.some(t => low.includes(t));
      };

      const qaNotices: ProjectStatusQaEvidence[] = qaRes.rows
        .map(row => {
          const subjectMatched =
            titleMatchesProject(row.question) || titleMatchesProject(row.scope_tag);
          // Scope pause/resume checks to the whole Q&A when the question/scope is about this project,
          // or strictly to the sentences mentioning this project (preventing false positives when a
          // pause notice for Project A suggests switching to Project B!).
          const matchingSentences = row.answer
            .split(/[。！？!?\n;；]+/)
            .map(s => s.trim())
            .filter(s => s && titleMatchesProject(s));
          const evalText = subjectMatched
            ? `${row.question}\n${row.answer}`
            : matchingSentences.join('。');

          const hasPause = Boolean(evalText) && PROJECT_PAUSE_DELIST_RE.test(evalText);
          const hasResume = Boolean(evalText) && PROJECT_EXPLICIT_RESUME_RE.test(evalText);
          const hasActive = Boolean(evalText) && PROJECT_ACTIVE_CATALOG_RE.test(evalText);
          const isStatusTopic =
            subjectMatched && PROJECT_STATUS_TOPIC_RE.test(`${row.question}\n${row.answer}`);
          return {
            id: row.id,
            question: row.question,
            answerPreview: row.answer.slice(0, 420),
            scopeTag: row.scope_tag,
            occurredAt: toIso(row.source_occurred_at ?? row.updated_at),
            hasPauseOrDelistSignal: hasPause,
            hasExplicitResumeSignal: hasResume,
            hasActiveSignal: hasActive,
            _relevant: hasPause || hasResume || hasActive || isStatusTopic
          };
        })
        .filter(item => item._relevant)
        .slice(0, 6)
        .map(({ _relevant: _unused, ...rest }) => rest);

      const activeDocTitles: string[] = [];
      const archivedDocTitles: string[] = [];
      const docSignals: ProjectStatusDocEvidence[] = [];

      for (const doc of docRes.rows) {
        const isTitleMatch = titleMatchesProject(doc.title);
        if (doc.archived) {
          if (isTitleMatch) archivedDocTitles.push(doc.title);
          continue;
        }
        if (isTitleMatch) activeDocTitles.push(doc.title);

        const snippets = extractMatchingProjectSnippets(doc.content_markdown, searchTerms);
        for (const snippet of snippets) {
          const hasPause = PROJECT_PAUSE_DELIST_RE.test(snippet);
          const hasActive =
            PROJECT_ACTIVE_CATALOG_RE.test(snippet) || PROJECT_EXPLICIT_RESUME_RE.test(snippet);
          if (hasPause || hasActive) {
            docSignals.push({
              docId: doc.id,
              title: doc.title,
              updatedAt: toIso(doc.updated_at),
              snippet,
              hasPauseOrDelistSignal: hasPause,
              hasActiveSignal: hasActive
            });
          }
        }
      }

      // Compute conservative, safety-first status hint (never blindly mark paused projects active!)
      const newestPauseQa = qaNotices.find(q => q.hasPauseOrDelistSignal && !q.hasExplicitResumeSignal);
      const newestResumeQa = qaNotices.find(q => q.hasExplicitResumeSignal);
      const resumeNewerThanPause =
        Boolean(newestResumeQa) &&
        (!newestPauseQa ||
          Date.parse(newestResumeQa!.occurredAt) > Date.parse(newestPauseQa.occurredAt));

      const docHasPause = docSignals.some(d => d.hasPauseOrDelistSignal);
      const docHasActive = docSignals.some(d => d.hasActiveSignal && !d.hasPauseOrDelistSignal);

      let statusHint: ProjectStatusHint;
      let summary: string;

      if (newestPauseQa && !resumeNewerThanPause) {
        if (docHasActive) {
          statusHint = 'conflicting_check_dates';
          summary = `⚠️ 口径冲突：部分文档仍标注推荐/在推，但较新 Q&A/群公告（${newestPauseQa.occurredAt.slice(0, 10)}）提示该项目已暂停或下架；未确认官方恢复前严禁推荐给新手。`;
        } else {
          statusHint = 'likely_paused_or_delisted';
          summary = `⛔ 查到暂停/下架公告（${newestPauseQa.occurredAt.slice(0, 10)}）：${newestPauseQa.question}，当前不可直接推荐。`;
        }
      } else if (docHasPause && !resumeNewerThanPause) {
        statusHint = 'likely_paused_or_delisted';
        const firstPauseDoc = docSignals.find(d => d.hasPauseOrDelistSignal)!;
        summary = `⛔ 《${firstPauseDoc.title}》明确标注该项目处于暂停/下架状态，严禁作为当前在推项目推荐。`;
      } else if (resumeNewerThanPause && newestResumeQa) {
        statusHint = 'active';
        summary = `✅ 查到最新恢复/上线公告（${newestResumeQa.occurredAt.slice(0, 10)}），确认当前正常运行可推荐。`;
      } else if (docHasActive) {
        statusHint = 'active';
        const firstActiveDoc = docSignals.find(d => d.hasActiveSignal && !d.hasPauseOrDelistSignal)!;
        summary = `✅ 《${firstActiveDoc.title}》标注为当前在推/推荐项目，且未查到暂停或下架公告。`;
      } else if (activeDocTitles.length === 0 && archivedDocTitles.length > 0) {
        statusHint = 'likely_paused_or_delisted';
        summary = `⛔ 该项目相关 SOP 文档（${archivedDocTitles.slice(0, 2).join('、')}）均已归档，无活跃在推文档，疑似已下架，请勿直接推荐。`;
      } else if (activeDocTitles.length > 0) {
        statusHint = 'active_no_pause_notice';
        summary = `ℹ️ 存在活跃教程文档（${activeDocTitles.slice(0, 2).join('、')}）且未查到暂停/下架通知，推荐时可顺带提醒学员以推广中心后台实时展示为准。`;
      } else {
        statusHint = 'unverified';
        summary = '❓ 知识库中未查到该项目的在推确认或最新状态记录，请勿承诺当前可做。';
      }

      reports.push({
        projectName,
        searchTerms,
        statusHint,
        summary,
        qaNotices,
        docSignals: docSignals.slice(0, 4),
        activeDocTitles: activeDocTitles.slice(0, 5),
        archivedDocTitles: archivedDocTitles.slice(0, 5)
      });
    }

    return reports;
  }

  async getCounts(): Promise<{ docs: number; chunks: number; approvedQa: number; draftQa: number }> {
    const [d, c, a, dr] = await Promise.all([
      this.db.query<{ count: string }>(
        'SELECT COUNT(*) AS count FROM knowledge_docs WHERE archived = FALSE'
      ),
      this.db.query<{ count: string }>(
        'SELECT COUNT(*) AS count FROM knowledge_chunks c JOIN knowledge_docs d ON d.id = c.doc_id WHERE d.archived = FALSE'
      ),
      this.db.query<{ count: string }>(
        "SELECT COUNT(*) AS count FROM qa_entries WHERE status = 'approved' AND (expires_at IS NULL OR expires_at > NOW())"
      ),
      this.db.query<{ count: string }>("SELECT COUNT(*) AS count FROM qa_entries WHERE status = 'draft'")
    ]);
    return {
      docs: Number(d.rows[0]?.count ?? 0),
      chunks: Number(c.rows[0]?.count ?? 0),
      approvedQa: Number(a.rows[0]?.count ?? 0),
      draftQa: Number(dr.rows[0]?.count ?? 0)
    };
  }
}
