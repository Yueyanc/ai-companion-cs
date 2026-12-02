import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText } from 'ai';
import type { KnowledgeFolder } from '@companion/protocol';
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

const GENERIC_FOLDER_STOPWORDS = new Set([
  '其他',
  '其它',
  '项目',
  '教程',
  '文档',
  '资料',
  '工具',
  '平台',
  '拉新',
  '推广',
  '指南',
  '汇总',
  '全部',
  '默认',
  '目录',
  '文件',
  '知识库',
  '飞书云盘',
  '等',
  '与',
  '和',
  '及'
]);

const NON_BUSINESS_TITLE_PATTERN =
  /^(无标题文档|未命名文档|测试文档|草稿|test(?:\s|[-_.]|\d|$))|(团建|聚餐|点菜|菜单|考勤|请假|年假|报销|薪酬|薪资|工资条|招聘|面试|简历|入职离职|行政通知|物业|放假通知|读书笔记|个人备忘|会议签到)/i;

const BATCH_SIZE = 12;
const MIN_LLM_CONFIDENCE = 0.55;
const MIN_HEURISTIC_SCORE = 4;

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

function extractFolderKeywords(rawName: string): string[] {
  const cleaned = rawName
    .replace(/^\d+[-_.、\s]+/, '')
    .replace(/[（）()【】[\]「」《》/\\|·,，、:：;；\s]+/g, ' ')
    .trim()
    .toLowerCase();

  if (!cleaned) return [];
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const keywords = new Set<string>();

  for (const token of rawTokens) {
    const subParts = token.match(/[a-z0-9]+|[\u4e00-\u9fa5]+/g) ?? [];
    for (const part of subParts) {
      if (part.length < 2) continue;
      if (/^[a-z0-9]+$/.test(part)) {
        if (!GENERIC_FOLDER_STOPWORDS.has(part)) keywords.add(part);
        continue;
      }
      const segments = part.split(/[与和及的]/).filter(s => s.length >= 2);
      for (const seg of segments) {
        if (!GENERIC_FOLDER_STOPWORDS.has(seg)) {
          keywords.add(seg);
        }
        if (seg.length >= 4) {
          for (let i = 0; i <= seg.length - 2; i += 1) {
            const bi = seg.slice(i, i + 2);
            if (!GENERIC_FOLDER_STOPWORDS.has(bi)) {
              keywords.add(bi);
            }
          }
        }
      }
    }
  }

  return [...keywords];
}

/**
 * Deterministic fallback classifier & business-relevance screener when LLM API Key is
 * not configured or an LLM batch fails.
 * - Relevant docs matching a current folder -> `{ decision: 'classify', folderId }`
 * - Empty, non-business, or unrelated docs -> `{ decision: 'archive', folderId: null }`
 */
export function classifyDocsHeuristically(
  docs: DocClassificationInput[],
  candidates: CandidateFolder[]
): Map<string, DocFolderAssignment> {
  const result = new Map<string, DocFolderAssignment>();
  if (docs.length === 0 || candidates.length === 0) return result;

  const prepared = candidates.map(c => ({
    folder: c,
    nameLower: c.name.replace(/^\d+[-_.、\s]+/, '').toLowerCase(),
    ownKeywords: extractFolderKeywords(c.name),
    pathKeywords: extractFolderKeywords(c.path)
  }));

  for (const doc of docs) {
    const titleLower = doc.title.trim().toLowerCase();
    const feishuPathLower = (doc.feishuPath ?? []).join(' / ').toLowerCase();
    const excerptClean = cleanExcerpt(doc.contentMarkdown, 800);
    const excerptLower = excerptClean.toLowerCase();

    // Immediately archive blank/empty scratchpads or obvious personal/admin docs
    if (excerptClean.length < 10 && titleLower.length < 4) {
      result.set(doc.id, {
        decision: 'archive',
        folderId: null,
        confidence: 0.9,
        reason: '空白或无实质内容，自动归档'
      });
      continue;
    }

    if (NON_BUSINESS_TITLE_PATTERN.test(doc.title.trim())) {
      result.set(doc.id, {
        decision: 'archive',
        folderId: null,
        confidence: 0.9,
        reason: '非业务日常/行政/测试文档，自动归档'
      });
      continue;
    }

    let best: { folder: CandidateFolder; score: number; matched: string[] } | null = null;

    for (const item of prepared) {
      let score = 0;
      const matched: string[] = [];

      if (item.nameLower.length >= 2 && titleLower.includes(item.nameLower)) {
        score += 10;
        matched.push(item.folder.name);
      } else if (item.nameLower.length >= 2 && feishuPathLower.includes(item.nameLower)) {
        score += 7;
        matched.push(item.folder.name);
      }

      for (const kw of item.ownKeywords) {
        const isAscii = /^[a-z0-9]+$/.test(kw);
        const lenBoost = isAscii ? 1.5 : kw.length >= 3 ? 1.3 : 1;
        if (titleLower.includes(kw)) {
          score += Math.round(4 * lenBoost);
          matched.push(kw);
        } else if (feishuPathLower.includes(kw)) {
          score += Math.round(3 * lenBoost);
          matched.push(kw);
        } else if (excerptLower.includes(kw)) {
          score += Math.round(1.5 * lenBoost);
          matched.push(kw);
        }
      }

      for (const kw of item.pathKeywords) {
        if (item.ownKeywords.includes(kw)) continue;
        if (titleLower.includes(kw) || feishuPathLower.includes(kw)) {
          score += 1.5;
        }
      }

      if (score > 0 && item.folder.isLeaf) {
        score += 1.2 + item.folder.depth * 0.4;
      }

      if (score >= MIN_HEURISTIC_SCORE && (!best || score > best.score)) {
        best = { folder: item.folder, score, matched };
      }
    }

    if (best) {
      result.set(doc.id, {
        decision: 'classify',
        folderId: best.folder.id,
        confidence: Math.min(0.95, Number((0.55 + best.score / 30).toFixed(2))),
        reason: `符合业务并匹配目录：${[...new Set(best.matched)].slice(0, 3).join('、')}`
      });
    } else {
      result.set(doc.id, {
        decision: 'archive',
        folderId: null,
        confidence: 0.78,
        reason: '与当前知识库业务目录无关，自动归档'
      });
    }
  }

  return result;
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match?.[0]) return null;
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function classifyBatchWithLlm(
  llmCfg: LlmConfig,
  docs: DocClassificationInput[],
  candidates: CandidateFolder[],
  businessTags: string[]
): Promise<Map<string, DocFolderAssignment>> {
  const provider = createOpenAICompatible({
    name: 'doc-folder-classifier',
    baseURL: llmCfg.baseUrl,
    apiKey: llmCfg.apiKey
  });
  const model = provider(llmCfg.model);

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

  const prompt = [
    '你是企业 AI 客服知识库的文档质检与分类助手。请逐篇判断拉取的飞书文档是否符合当前知识库业务：',
    '- **只有符合当前业务的文档**才分类存放到最合适的已有文件夹中；',
    '- **所有不符合业务的文档**一律标记为归档（`decision: "archive"`），避免污染 AI 客服检索。',
    '',
    '【判断与分类规则】',
    '1. 首先判断「是否符合当前业务」：当前业务范围由下方【当前已有业务文件夹目录】及业务标签定义（涵盖各业务目录下的产品/项目教程、操作 SOP、入门指南、推广玩法、合规规则、报备结算、活动通知、FAQ 答疑等对外服务或陪跑指导内容）。',
    '2. 以下类型一律判为不符合业务（`decision: "archive"`, `folderId: null`）：',
    '   - 个人笔记、读书笔记、生活/团建/聚餐等日常文档；',
    '   - 公司内部行政、人事、考勤、招聘、财务报销、薪酬/机密经营汇报、内部周报/月报；',
    '   - 研发代码/接口/运维部署文档，或与当前知识库业务完全无关的其他行业资料；',
    '   - 空白文档、无标题测试草稿、只有零散链接/无实质信息的碎片文档。',
    '3. 若符合当前业务（`decision: "classify"`）：',
    '   - 只能从下方给出的 `folderId` 中精确选择一个，严禁编造不存在的 `folderId`；',
    '   - 优先归入最具体、最贴合的子文件夹（标记为「叶目录」）；只有当文档属于跨多个子项目的综合总览时才归入对应的父目录；',
    '   - 结合标题、飞书原路径（feishuPath）和正文摘要综合判断。',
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

  const { text } = await generateText({
    model,
    temperature: 0.1,
    prompt
  });

  const parsed = extractJsonObject(text);
  const rawList = Array.isArray(parsed?.assignments) ? parsed.assignments : null;
  if (!rawList) {
    throw new Error('LLM returned invalid classification JSON');
  }

  const validDocIds = new Set(docs.map(d => d.id));
  const validFolderIds = new Set(candidates.map(c => c.id));
  const assignments = new Map<string, DocFolderAssignment>();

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

    if (
      rawDecision !== 'archive' &&
      folderId &&
      validFolderIds.has(folderId) &&
      clampedConf >= MIN_LLM_CONFIDENCE
    ) {
      assignments.set(docId, {
        decision: 'classify',
        folderId,
        confidence: clampedConf,
        reason: reason || '符合当前业务，已自动归类'
      });
    } else {
      assignments.set(docId, {
        decision: 'archive',
        folderId: null,
        confidence: clampedConf,
        reason: reason || '不符合当前业务范围，自动归档'
      });
    }
  }

  // Fallback deterministically for any doc omitted by the LLM response
  const missingDocs = docs.filter(d => !assignments.has(d.id));
  if (missingDocs.length > 0) {
    const fallback = classifyDocsHeuristically(missingDocs, candidates);
    for (const [docId, decision] of fallback.entries()) {
      assignments.set(docId, decision);
    }
  }

  return assignments;
}

/**
 * Screens pulled Feishu docs for business relevance and classifies matching docs into existing
 * Knowledge Base folders; non-business / irrelevant docs are marked `decision: 'archive'`.
 * Uses batched LLM calls when configured, with deterministic heuristic fallback offline.
 */
export async function classifyDocsIntoFolders(params: {
  llmCfg?: LlmConfig | null;
  docs: DocClassificationInput[];
  folders: KnowledgeFolder[];
  tags?: string[];
  excludedFolderIds?: ReadonlySet<string>;
  onBatchProgress?: (processedCount: number, totalCount: number, currentTitle: string) => void;
}): Promise<Map<string, DocFolderAssignment>> {
  const candidates = buildCandidateFolders(params.folders, params.excludedFolderIds);
  const results = new Map<string, DocFolderAssignment>();
  // Safety guard: never auto-archive if the workspace has no business folders configured yet
  if (candidates.length === 0 || params.docs.length === 0) {
    return results;
  }

  const businessTags = (params.tags ?? []).map(t => t.trim()).filter(Boolean);
  const useLlm = Boolean(params.llmCfg?.apiKey?.trim() && params.llmCfg?.baseUrl?.trim());

  for (let i = 0; i < params.docs.length; i += BATCH_SIZE) {
    const batch = params.docs.slice(i, i + BATCH_SIZE);
    const firstTitle = batch[0]?.title ?? '';
    params.onBatchProgress?.(i, params.docs.length, firstTitle);

    let batchMap: Map<string, DocFolderAssignment>;
    if (useLlm && params.llmCfg) {
      try {
        batchMap = await classifyBatchWithLlm(params.llmCfg, batch, candidates, businessTags);
      } catch {
        batchMap = classifyDocsHeuristically(batch, candidates);
      }
    } else {
      batchMap = classifyDocsHeuristically(batch, candidates);
    }

    for (const [docId, assignment] of batchMap.entries()) {
      results.set(docId, assignment);
    }
    params.onBatchProgress?.(
      Math.min(i + batch.length, params.docs.length),
      params.docs.length,
      batch[batch.length - 1]?.title ?? firstTitle
    );
  }

  return results;
}
