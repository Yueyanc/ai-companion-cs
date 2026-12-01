import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText } from 'ai';
import type { CreateQaInput, QaEntry, QaRiskLevel } from '@companion/protocol';
import type { LlmConfig } from '../ai/companion-agent.js';
import { stripMarkdownToPlainText } from '../ai/wecom-plain-text.js';
import type { FetchedFeishuChatMessage } from './feishu-sync-client.js';

export interface ExtractedQaCandidate {
  question: string;
  altQuestions: string[];
  answer: string;
  scopeTag: string;
  riskLevel: QaRiskLevel;
  confidence: number;
  ttlHours: number | null;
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

const HIGH_RISK_PATTERN =
  /(单价|价格|报价|佣金|分成|提现|结算|打款|回填|归因|扣量|漏单|封号|违规词|红线|退款|退费|\d+\s*(元|块|美金|\$|%|天结算))/i;
const MEDIUM_RISK_PATTERN = /(报备|开白|白名单|通道|暂停|维护|下线|上线|规则调整|最新通知)/i;
const TEMP_NOTICE_PATTERN = /(今天|今日|今晚|明天|明日|临时|维护|顺延|节假日|国庆|春节|本周|暂停)/i;

function normalizeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s，。！？、,.!?;；:："'“”‘’()（）【】[\]]+/g, '')
    .trim();
}

function inferRiskLevel(text: string): QaRiskLevel {
  if (HIGH_RISK_PATTERN.test(text)) return 'high';
  if (MEDIUM_RISK_PATTERN.test(text)) return 'medium';
  return 'low';
}

function inferTtlHours(text: string): number | null {
  if (!TEMP_NOTICE_PATTERN.test(text)) return null;
  if (/(今天|今日|今晚|今天下午|今天晚上)/.test(text)) return 24;
  if (/(明天|明日|48小时)/.test(text)) return 48;
  if (/(本周|周末|顺延|节假日|72小时)/.test(text)) return 72;
  return 48;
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
 * Autonomous AI Knowledge Curator for 「绘唐 · 漫像工坊」.
 * Extracts sanitized plain-text Q&As from internal Feishu chats, pasted WeChat/WeCom transcripts,
 * and human-agent replies; then semantically deduplicates, merges, or supersedes existing entries.
 */
export class QaDistiller {
  constructor(private readonly llmCfg: LlmConfig) {}

  isLlmConfigured(): boolean {
    return Boolean(this.llmCfg.apiKey.trim() && this.llmCfg.baseUrl.trim());
  }

  private getModel() {
    const provider = createOpenAICompatible({
      name: 'qa-autopilot-curator',
      baseURL: this.llmCfg.baseUrl,
      apiKey: this.llmCfg.apiKey
    });
    return provider(this.llmCfg.model);
  }

  /**
   * Formats Feishu chat messages into a clean timestamped transcript.
   */
  formatFeishuMessages(messages: FetchedFeishuChatMessage[]): string {
    return messages
      .slice(-50)
      .map(m => `[${m.sentAt.slice(0, 16)}] ${m.senderName}: ${m.content}`)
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
      expiresAt: c.ttlHours ? new Date(Date.now() + c.ttlHours * 3_600_000).toISOString() : null,
      curatedReason: c.reason
    }));
  }

  /**
   * Stage 1: Extracts reusable, sanitized, risk-tagged Q&A candidates from any chat transcript
   * (Feishu internal group, pasted WeChat/WeCom logs, or ops announcements).
   */
  async extractCandidatesFromTranscript(params: {
    transcript: string;
    defaultScopeTag?: string;
    availableTags?: string[];
    sourceLabel?: string;
    maxCandidates?: number;
  }): Promise<ExtractedQaCandidate[]> {
    const cleanedTranscript = params.transcript.trim();
    if (cleanedTranscript.length < 6) return [];
    const defaultTag = params.defaultScopeTag?.trim() || '通用';
    const maxCandidates = Math.min(Math.max(params.maxCandidates ?? 8, 1), 15);

    if (!this.isLlmConfigured()) {
      return this.extractCandidatesOffline(cleanedTranscript, defaultTag, maxCandidates);
    }

    const tagHint =
      params.availableTags && params.availableTags.length > 0
        ? `优先从以下已有标签中选择最匹配的一个作为 scopeTag（如都不匹配可填具体项目名或「通用」）：${params.availableTags.slice(0, 30).join('、')}`
        : `scopeTag 填写最匹配的项目或赛道名（如 CapCut、Dreamina、番茄小说、网盘拉新、报备开白、回填结算、TikTok、抖音、小红书，不确定填「${defaultTag}」）`;

    const prompt = [
      '你是「绘唐 · 漫像工坊」（C 端拉新陪跑平台）的 AI 自治知识管家。',
      '请阅读下面这段群聊记录或运营通知，提炼出**真正值得放进对外学员问答库**的通用、准确、可复用的 Q&A。',
      '',
      '【严格过滤与脱敏规则】',
      '1. 坚决丢弃：纯闲聊、寒暄、抱怨吐槽、没有结论的猜测、只针对某一个人的订单号/个案排查。',
      '2. 彻底脱敏：删掉具体学员昵称/姓名、手机号、微信号、UID、后台内部账号密码、内部成本/抽成机密。',
      '3. 纯文本人话：answer 面向企业微信 C 端小白学员，讲清实操步骤与口径，自然口语化、无客服套话，严禁使用 **、#、`、- 等任何 Markdown 格式。',
      '4. 风险分级 riskLevel：',
      '   - "high"：涉及具体单价金额、结算周期、提现/回填归因硬规则、封号/违规红线变化；',
      '   - "medium"：涉及报备/开白流程变化、项目通道暂停/恢复、新项目规则；',
      '   - "low"：常规实操技巧、工具报错排查、起号剪辑避坑、FAQ 话术。',
      '5. 时效识别 ttlHours：如果属于临时通知（例如“今天下午通道维护”、“本周末结算顺延”），估算有效小时数（如 24、48、72、168）；长期有效填 null。',
      `6. ${tagHint}`,
      '7. confidence（0~1）：信息越明确、结论越确定分数越高；含糊或未经确认的内容给低于 0.65 或直接不输出。',
      '',
      '只输出纯 JSON 数组（不要输出 Markdown 代码块或任何多余文字），格式：',
      '[{"question":"标准问题","altQuestions":["口语问法1","口语问法2"],"answer":"清晰的纯文本人话答复","scopeTag":"标签","riskLevel":"low|medium|high","confidence":0.92,"ttlHours":null,"sanitizationNotes":"已脱敏/清洗说明","reason":"一句话提炼理由"}]',
      '如果没有任何值得沉淀的通用知识，严格返回 []。',
      '',
      `来源：${params.sourceLabel ?? '聊天记录'}`,
      '原始内容：',
      cleanedTranscript.slice(-16_000)
    ].join('\n');

    const res = await generateText({
      model: this.getModel(),
      prompt,
      temperature: 0.15
    });

    const parsed = extractJsonBlock<Array<Record<string, unknown>>>(res.text, 'array');
    if (!Array.isArray(parsed)) return [];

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
      out.push({
        question,
        altQuestions,
        answer,
        scopeTag,
        riskLevel: parseRiskLevel(item.riskLevel, `${question}\n${answer}`),
        confidence: clampConfidence(item.confidence, 0.85),
        ttlHours: parseTtlHours(item.ttlHours),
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

    const transcript = [
      params.conversationSnippet ? `【上下文】\n${params.conversationSnippet}` : '',
      `学员问：${q || '（结合上文提问）'}`,
      `人工运营答：${a}`
    ]
      .filter(Boolean)
      .join('\n');

    const candidates = await this.extractCandidatesFromTranscript({
      transcript,
      defaultScopeTag: params.defaultScopeTag ?? '通用',
      availableTags: params.availableTags,
      sourceLabel: '人工回复自动偷师',
      maxCandidates: 1
    });
    return candidates[0] ?? null;
  }

  /**
   * Stage 2: Compares one new candidate against top-5 existing similar Q&As in the DB
   * and autonomously decides `ignore` | `add` | `update` | `supersede`.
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

    const existingBlock = existingSimilar
      .map(
        (hit, i) =>
          `[${i + 1}] id=${hit.entry.id} | status=${hit.entry.status} | 相似度=${hit.score} | 标签=${hit.entry.scopeTag}\n` +
          `  原问题：${hit.entry.question}\n` +
          `  相似问：${hit.entry.altQuestions.join(' / ') || '无'}\n` +
          `  原答复：${hit.entry.answer}`
      )
      .join('\n\n');

    const prompt = [
      '你是「绘唐 · 漫像工坊」AI 知识库的自动去重与冲突裁决引擎。',
      '下面有一条【新提炼的 Q&A 候选】以及库内最相似的【已有 Q&A 条目】。请决定唯一一个最优动作：',
      '',
      '可选 action：',
      '1. "ignore"：库内已有条目已经完整覆盖了同样信息（只是换了说法），无需任何改动，避免重复。',
      '2. "update"：和某条已有条目问的是同一个主题，但新信息补充了细节/话术更全；把新旧内容**合并整理**到该 targetQaId 上（保留老条目的有效信息 + 融入新细节，纯文本无 Markdown）。',
      '3. "supersede"：新信息与某条已有条目存在**规则/单价/口径冲突或明确更新**（例如单价调整、旧入口停用、报备条件变化），需要归档旧条目 targetQaId 并用新条目无缝顶替，确保新旧口径绝不打架！',
      '4. "add"：虽然沾点边，但解决的是一个独立的新问题/新项目，应该新增一条独立 Q&A。',
      '',
      '只输出纯 JSON 对象（严禁 Markdown 代码块）：',
      '{"action":"ignore|add|update|supersede","targetQaId":"若为update或supersede必须填已有条目的精确id，否则null","mergedQuestion":"仅update时填写","mergedAltQuestions":["仅update时填写"],"mergedAnswer":"仅update时填写纯文本合并后答复","mergedScopeTag":"仅update时填写","reason":"20-60字以内的清晰中文说明，告诉运营为什么这么处理"}',
      '',
      '【新提炼的 Q&A 候选】',
      `标签：${candidate.scopeTag} | 风险：${candidate.riskLevel} | 时效：${candidate.ttlHours ? `${candidate.ttlHours}小时` : '长期'}`,
      `问题：${candidate.question}`,
      `相似问：${candidate.altQuestions.join(' / ') || '无'}`,
      `答复：${candidate.answer}`,
      '',
      '【库内已有最相似的 Q&A】',
      existingBlock
    ].join('\n');

    const res = await generateText({
      model: this.getModel(),
      prompt,
      temperature: 0.1
    });

    const parsed = extractJsonBlock<Record<string, unknown>>(res.text, 'object');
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
          `[${i + 1}] id=${qa.id} | 更新于=${qa.updatedAt.slice(0, 10)}\n问题：${qa.question}\n答复：${qa.answer}`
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

    const res = await generateText({
      model: this.getModel(),
      prompt,
      temperature: 0.1
    });

    const parsed = extractJsonBlock<Array<Record<string, unknown>>>(res.text, 'array');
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

  private extractCandidatesOffline(
    transcript: string,
    defaultTag: string,
    maxCandidates: number
  ): ExtractedQaCandidate[] {
    const rawLines = transcript
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);
    const out: ExtractedQaCandidate[] = [];

    // Format 1: Explicit Q:/A: or 问:/答: pairs
    for (let i = 0; i < rawLines.length && out.length < maxCandidates; i += 1) {
      const line = rawLines[i]!;
      const qMatch = line.match(/^(?:Q|问|学员问?|问题)[:：]\s*(.+)$/i);
      if (qMatch?.[1] && i + 1 < rawLines.length) {
        const nextLine = rawLines[i + 1]!;
        const aMatch = nextLine.match(/^(?:A|答|运营答?|人工运营答?|回复|回答)[:：]\s*(.+)$/i);
        if (aMatch?.[1]) {
          const { cleaned: cleanQ } = sanitizeOfflinePii(qMatch[1]);
          const { cleaned: cleanA, notes } = sanitizeOfflinePii(aMatch[1]);
          if (cleanQ && cleanA.length >= 6) {
            const combined = `${cleanQ}\n${cleanA}`;
            out.push({
              question: cleanQ.slice(0, 480),
              altQuestions: [],
              answer: cleanA.slice(0, 5000),
              scopeTag: defaultTag,
              riskLevel: inferRiskLevel(combined),
              confidence: 0.88,
              ttlHours: inferTtlHours(combined),
              sanitizationNotes: notes.length > 0 ? notes.join('，') : '离线规则自动清洗为纯文本',
              reason: '从问答记录中自动提炼'
            });
            i += 1;
            continue;
          }
        }
      }

      // Format 2: Chat line containing a question followed by an informative reply
      const strippedCurrent = line.replace(/^\[[^\]]+\]\s*/, '').replace(/^[^:：]{1,20}[:：]\s*/, '');
      if (/[?？怎么办如何多久为啥多少]/.test(strippedCurrent) && i + 1 < rawLines.length) {
        const nextStripped = rawLines[i + 1]!
          .replace(/^\[[^\]]+\]\s*/, '')
          .replace(/^[^:：]{1,20}[:：]\s*/, '');
        if (nextStripped.length >= 10 && !/^(好的|收到|谢谢|嗯嗯|哈哈)/.test(nextStripped)) {
          const { cleaned: cleanQ } = sanitizeOfflinePii(strippedCurrent);
          const { cleaned: cleanA, notes } = sanitizeOfflinePii(nextStripped);
          const combined = `${cleanQ}\n${cleanA}`;
          out.push({
            question: cleanQ.slice(0, 480),
            altQuestions: [],
            answer: cleanA.slice(0, 5000),
            scopeTag: defaultTag,
            riskLevel: inferRiskLevel(combined),
            confidence: 0.82,
            ttlHours: inferTtlHours(combined),
            sanitizationNotes: notes.length > 0 ? notes.join('，') : '离线规则自动清洗为纯文本',
            reason: '从群聊问答对中自动提炼'
          });
          i += 1;
          continue;
        }
      }

      // Format 3: Announcement line (e.g. "通知：..." / "公告：..." / "注意：...")
      const noticeMatch = strippedCurrent.match(/^(?:通知|公告|重要通知|最新规则|更新|注意)[:：]\s*(.+)$/);
      if (noticeMatch?.[1] && noticeMatch[1].length >= 10) {
        const { cleaned: cleanBody, notes } = sanitizeOfflinePii(noticeMatch[1]);
        const titleTopic = cleanBody.split(/[，,。；;！!]/)[0]?.slice(0, 42) || '最新运营通知';
        out.push({
          question: `关于「${titleTopic}」最新规则是什么？`,
          altQuestions: [titleTopic],
          answer: cleanBody.slice(0, 5000),
          scopeTag: defaultTag,
          riskLevel: inferRiskLevel(cleanBody),
          confidence: 0.85,
          ttlHours: inferTtlHours(cleanBody),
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
          reason: `检测到口径/数值变更，已自动归档旧规则并以新内容顶替`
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
