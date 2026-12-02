import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText } from 'ai';
import type { FailedDocClassification, KnowledgeFolder } from '@companion/protocol';
import type { LlmConfig } from './companion-agent.js';

export interface CandidateFolder {
  id: string;
  name: string;
  path: string;
  depth: number;
  isLeaf: boolean;
}

export interface DocClassificationInput {
  id: string;
  title: string;
  contentMarkdown: string;
  feishuPath?: string[];
}

export type DocClassificationDecision = 'classify' | 'archive';

export interface DocFolderAssignment {
  decision: DocClassificationDecision;
  folderId: string | null;
  confidence: number;
  reason: string;
}

export interface ClassifyDocsResult {
  assignments: Map<string, DocFolderAssignment>;
  failed: FailedDocClassification[];
}

const BATCH_SIZE = 6;
const LLM_BATCH_TIMEOUT_MS = 90_000;
const MIN_LLM_CONFIDENCE = 0.55;

/**
 * Runtime LLM invocation adapter (exported so unit/E2E tests can spy on LLM responses & errors cleanly).
 */
export const docClassifierRuntime = {
  async generateClassificationText(
    llmCfg: LlmConfig,
    prompt: string,
    timeoutMs = LLM_BATCH_TIMEOUT_MS
  ): Promise<string> {
    const provider = createOpenAICompatible({
      name: 'doc-folder-classifier',
      baseURL: llmCfg.baseUrl,
      apiKey: llmCfg.apiKey
    });
    const { text } = await generateText({
      model: provider(llmCfg.model),
      temperature: 0.1,
      abortSignal: AbortSignal.timeout(timeoutMs),
      prompt
    });
    return text;
  }
};

export function isDocClassifierLlmConfigured(llmCfg?: LlmConfig | null): llmCfg is LlmConfig {
  return Boolean(
    llmCfg?.apiKey?.trim() && llmCfg?.baseUrl?.trim() && llmCfg?.model?.trim()
  );
}

/**
 * Builds the candidate folder catalog from the current Knowledge Base folder tree,
 * automatically excluding the root 「未分类」 folder (and any explicitly excluded IDs).
 */
export function buildCandidateFolders(
  folders: KnowledgeFolder[],
  excludedFolderIds?: ReadonlySet<string>
): CandidateFolder[] {
  const byId = new Map(folders.map(f => [f.id, f]));
  const excluded = new Set(excludedFolderIds ?? []);

  for (const f of folders) {
    if (!f.parentId && f.name.trim() === '未分类') {
      excluded.add(f.id);
    }
  }

  const validFolders = folders.filter(f => !excluded.has(f.id));
  const hasChild = new Set<string>();
  for (const f of validFolders) {
    if (f.parentId && !excluded.has(f.parentId) && byId.has(f.parentId)) {
      hasChild.add(f.parentId);
    }
  }

  return validFolders.map(folder => {
    const chain: string[] = [];
    const seen = new Set<string>();
    let cur: KnowledgeFolder | undefined = folder;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur.name.trim());
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return {
      id: folder.id,
      name: folder.name.trim(),
      path: chain.join(' / '),
      depth: Math.max(0, chain.length - 1),
      isLeaf: !hasChild.has(folder.id)
    };
  });
}

function cleanExcerpt(markdown: string, maxLen = 600): string {
  return markdown
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*`~_-]{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  // Prefer fenced ```json ... ``` blocks first to avoid matching stray braces in prose
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    try {
      const parsed = JSON.parse(fenced[1].trim());
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through to outermost object match
    }
  }

  const match = text.match(/\{[\s\S]*\}/);
  if (!match?.[0]) return null;
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function formatLlmErrorShort(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as { statusCode?: unknown; message?: unknown };
    const status = typeof rec.statusCode === 'number' ? `HTTP ${rec.statusCode} ` : '';
    const msg = typeof rec.message === 'string' ? rec.message.trim() : '';
    if (msg) return `${status}${msg}`.slice(0, 180);
  }
  return '大模型接口调用异常';
}

function buildClassificationPrompt(
  docs: DocClassificationInput[],
  candidates: CandidateFolder[],
  businessTags: string[]
): string {
  const folderCatalogText = candidates
    .map(
      (f, idx) =>
        `${idx + 1}. id="${f.id}" | 路径="${f.path}" (${f.isLeaf ? '叶目录' : '父目录，含子目录'})`
    )
    .join('\n');

  const docsPayload = docs.map(d => ({
    docId: d.id,
    title: d.title,
    feishuPath: d.feishuPath?.length ? d.feishuPath.join(' / ') : undefined,
    excerpt: cleanExcerpt(d.contentMarkdown, 600)
  }));

  const tagContextLine =
    businessTags.length > 0 ? `【当前业务标签参考】${businessTags.slice(0, 40).join('、')}` : '';

  return [
    '你是企业「对外 AI 陪跑客服知识库」的文档质检与分类助手。请逐篇判断拉取的飞书文档是否适合放入对外客服/达人陪跑知识库：',
    '- **只有可以直接用于回答外部学员、达人、推客实操问题，且明确匹配下方业务目录的文档**，才分类存放（`decision: "classify"`）；',
    '- **所有公司内部管理文档、机密经营策略、非对外业务或空白文档**一律归档（`decision: "archive"`），严禁污染 AI 客服检索或泄露内部制度。',
    '',
    '【判断与分类规则】',
    '1. 什么算「符合对外业务」（`decision: "classify"`）：',
    '   - 面向外部学员/达人/推客的实操指南：平台新手入门操作、具体拉新项目推广教程、社媒账号起号养号与合规引流教程、平台违规词红线、报备开白/回填/结算规则、对外 FAQ 答疑等。',
    '2. 以下类型**一律判为不符合对外业务（`decision: "archive"`, `folderId: null`）**，即使标题里带有公司名或「SOP」也必须归档：',
    '   - **公司内部运营管理与团队制度 SOP**：运营部门组织架构、岗位职责与分工、业务目标拆解与阶段规划、绩效考核/KPI/奖金提成、运营数据看板与指标体系、会议与汇报机制、项目优先级与资源分配、跨职能协作、客服/导师内部每日排班或交接工作流；',
    '   - **公司内部商业顶层设计与对内获客/转化/交付机密**：公司怎么赚钱闭环、IP 定位顶层战略、内部招代发、意向达人筛选、私域承接架构、社群搭建总纲、朋友圈转化打法、后端交付内部流程、企业文化/企业大事记/社会责任/公司简介；',
    '   - **时效性日报与会议记录**：每日热点 Top 50 / 竞品监控日报、会议文字记录、智能纪要、调研报告；',
    '   - **研发/技术/App 上架/行政人事财务/个人笔记**：研发代码/接口/测试/App Store 或 Google Play 上架、考勤请假、财务报销、招聘面试、个人读书笔记、生活团建聚餐；',
    '   - **空白占位或无实质正文**：正文仅重复标题、只有目录链接或待写清单、画板文档、流程图、无标题/随机字符串标题草稿。',
    '3. 若判定 `decision: "classify"`：',
    '   - 只能从下方给出的 `folderId` 中精确选择一个，严禁编造不存在的 `folderId`；',
    '   - 优先归入最具体、最贴合的子文件夹（标记为「叶目录」）；只有当文档确实跨多个子项目总览时才归入父目录；',
    '   - 切勿仅因为飞书原路径包含公司名就盲目归入新手入门目录，必须以文档真实受众和正文内容为准。',
    '4. 必须为【待筛选文档列表】中的每一篇文档输出一条结果，仅输出合法 JSON，不要输出任何额外解释。',
    '',
    '【当前已有业务文件夹目录】',
    folderCatalogText,
    ...(tagContextLine ? ['', tagContextLine] : []),
    '',
    '【待筛选文档列表】',
    JSON.stringify(docsPayload, null, 2),
    '',
    '【输出 JSON 格式】',
    '{"assignments":[{"docId":"...","decision":"classify 或 archive","folderId":"fld_xxx 或 null","confidence":0.92,"reason":"简短中文理由"}]}'
  ].join('\n');
}

async function classifyBatchWithLlm(
  llmCfg: LlmConfig,
  docs: DocClassificationInput[],
  candidates: CandidateFolder[],
  businessTags: string[]
): Promise<ClassifyDocsResult> {
  const prompt = buildClassificationPrompt(docs, candidates, businessTags);
  const text = await docClassifierRuntime.generateClassificationText(
    llmCfg,
    prompt,
    LLM_BATCH_TIMEOUT_MS
  );

  const parsed = extractJsonObject(text);
  const rawList = Array.isArray(parsed?.assignments) ? parsed.assignments : null;
  if (!rawList) {
    throw new Error('大模型返回的内容不是合法的分类 JSON');
  }

  const validDocIds = new Set(docs.map(d => d.id));
  const titleById = new Map(docs.map(d => [d.id, d.title]));
  const validFolderIds = new Set(candidates.map(c => c.id));
  const assignments = new Map<string, DocFolderAssignment>();
  const failedById = new Map<string, FailedDocClassification>();

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const docId = typeof rec.docId === 'string' ? rec.docId.trim() : '';
    if (!validDocIds.has(docId)) continue;

    const rawDecision = typeof rec.decision === 'string' ? rec.decision.trim().toLowerCase() : '';
    const folderId = typeof rec.folderId === 'string' ? rec.folderId.trim() : '';
    const confidence = Number(rec.confidence ?? 0.8);
    const clampedConf = Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.8;
    const reason = typeof rec.reason === 'string' ? rec.reason.trim() : '';

    if (rawDecision === 'archive' || (!folderId && rawDecision !== 'classify')) {
      failedById.delete(docId);
      assignments.set(docId, {
        decision: 'archive',
        folderId: null,
        confidence: clampedConf,
        reason: reason || '不符合对外业务范围，自动归档'
      });
      continue;
    }

    if (folderId && validFolderIds.has(folderId)) {
      if (clampedConf >= MIN_LLM_CONFIDENCE) {
        failedById.delete(docId);
        assignments.set(docId, {
          decision: 'classify',
          folderId,
          confidence: clampedConf,
          reason: reason || '符合对外业务，已自动归类'
        });
      } else {
        failedById.delete(docId);
        assignments.set(docId, {
          decision: 'archive',
          folderId: null,
          confidence: clampedConf,
          reason: reason || '与对外业务目录匹配度过低，自动归档'
        });
      }
      continue;
    }

    // LLM claimed "classify" but gave a missing or hallucinated folderId -> record failure instead of guessing
    failedById.set(docId, {
      docId,
      title: titleById.get(docId) ?? docId,
      error: folderId
        ? `大模型返回了不存在的目标文件夹 ID (${folderId})`
        : '大模型判定为归类但未返回有效文件夹 ID'
    });
  }

  // Strictly NO heuristic fallback for omitted docs: report them as failed so the user can retry cleanly
  for (const doc of docs) {
    if (!assignments.has(doc.id) && !failedById.has(doc.id)) {
      failedById.set(doc.id, {
        docId: doc.id,
        title: doc.title,
        error: '大模型响应漏掉了该文档的分类结果，请点击重试'
      });
    }
  }

  return {
    assignments,
    failed: [...failedById.values()]
  };
}

async function classifyBatchWithSplitRetry(
  llmCfg: LlmConfig,
  batch: DocClassificationInput[],
  candidates: CandidateFolder[],
  businessTags: string[],
  canSplit = true
): Promise<ClassifyDocsResult> {
  try {
    return await classifyBatchWithLlm(llmCfg, batch, candidates, businessTags);
  } catch (err) {
    const errMsg = formatLlmErrorShort(err);
    console.warn(
      `[doc-folder-classifier] LLM batch failed (size=${batch.length}, canSplit=${canSplit}): ${errMsg}`
    );

    // Split a failed multi-doc batch in half once to recover from transient timeouts or output truncation
    if (canSplit && batch.length > 1) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const mid = Math.ceil(batch.length / 2);
      const [left, right] = [batch.slice(0, mid), batch.slice(mid)];
      const mergedAssignments = new Map<string, DocFolderAssignment>();
      const mergedFailed: FailedDocClassification[] = [];

      for (const part of [left, right]) {
        const sub = await classifyBatchWithSplitRetry(llmCfg, part, candidates, businessTags, false);
        for (const [docId, assignment] of sub.assignments.entries()) {
          mergedAssignments.set(docId, assignment);
        }
        mergedFailed.push(...sub.failed);
      }

      return {
        assignments: mergedAssignments,
        failed: mergedFailed
      };
    }

    // Strictly NO heuristic fallback: mark each doc in the failed batch as failed
    return {
      assignments: new Map(),
      failed: batch.map(doc => ({
        docId: doc.id,
        title: doc.title,
        error: errMsg
      }))
    };
  }
}

/**
 * Screens docs for external AI customer-service relevance and classifies matching docs into
 * existing Knowledge Base folders strictly via the configured LLM (no heuristic fallback).
 * Any doc whose LLM classification fails is returned in `failed` and left untouched for 1-click retry.
 */
export async function classifyDocsIntoFolders(params: {
  llmCfg?: LlmConfig | null;
  docs: DocClassificationInput[];
  folders: KnowledgeFolder[];
  tags?: string[];
  excludedFolderIds?: ReadonlySet<string>;
  onBatchProgress?: (processedCount: number, totalCount: number, currentTitle: string) => void;
}): Promise<ClassifyDocsResult> {
  const candidates = buildCandidateFolders(params.folders, params.excludedFolderIds);
  if (candidates.length === 0 || params.docs.length === 0) {
    return { assignments: new Map(), failed: [] };
  }

  if (!isDocClassifierLlmConfigured(params.llmCfg)) {
    throw new Error('未配置对话大模型 API（Base URL / API Key / 模型名），无法执行自动筛选与归类，请先前往「设置」完成配置');
  }

  const businessTags = (params.tags ?? []).map(t => t.trim()).filter(Boolean);
  const assignments = new Map<string, DocFolderAssignment>();
  const failed: FailedDocClassification[] = [];

  for (let i = 0; i < params.docs.length; i += BATCH_SIZE) {
    const batch = params.docs.slice(i, i + BATCH_SIZE);
    const firstTitle = batch[0]?.title ?? '';
    params.onBatchProgress?.(i, params.docs.length, firstTitle);

    const batchRes = await classifyBatchWithSplitRetry(
      params.llmCfg,
      batch,
      candidates,
      businessTags,
      true
    );

    for (const [docId, assignment] of batchRes.assignments.entries()) {
      assignments.set(docId, assignment);
    }
    failed.push(...batchRes.failed);

    params.onBatchProgress?.(
      Math.min(i + batch.length, params.docs.length),
      params.docs.length,
      batch[batch.length - 1]?.title ?? firstTitle
    );
  }

  return { assignments, failed };
}
