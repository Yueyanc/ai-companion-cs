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

export interface DocFolderAssignment {
  folderId: string;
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

function cleanExcerpt(markdown: string, maxLen = 480): string {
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
    // Split English/alphanumeric runs and Chinese runs separately
    const subParts = token.match(/[a-z0-9]+|[\u4e00-\u9fa5]+/g) ?? [];
    for (const part of subParts) {
      if (part.length < 2) continue;
      if (/^[a-z0-9]+$/.test(part)) {
        if (!GENERIC_FOLDER_STOPWORDS.has(part)) keywords.add(part);
        continue;
      }
      // Chinese segment: split on conjunctions like 与/和/及/的
      const segments = part.split(/[与和及的]/).filter(s => s.length >= 2);
      for (const seg of segments) {
        if (!GENERIC_FOLDER_STOPWORDS.has(seg)) {
          keywords.add(seg);
        }
        // Extract meaningful 2-char & 3-char sub-terms for longer Chinese compound labels
        // (e.g. "小说短剧漫剧拉新项目" -> "小说", "短剧", "漫剧", "报备", "回填", "结算", "起号", "养号", "合规", "引流")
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
 * Deterministic fallback classifier when LLM API Key is not configured or an LLM batch fails.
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
    const titleLower = doc.title.toLowerCase();
    const feishuPathLower = (doc.feishuPath ?? []).join(' / ').toLowerCase();
    const excerptLower = cleanExcerpt(doc.contentMarkdown, 800).toLowerCase();

    let best: { folder: CandidateFolder; score: number; matched: string[] } | null = null;

    for (const item of prepared) {
      let score = 0;
      const matched: string[] = [];

      // Exact folder name match inside title or Feishu path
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

      // Ancestor context contributes gently (helps distinguish "国内短剧" vs "海外短剧")
      for (const kw of item.pathKeywords) {
        if (item.ownKeywords.includes(kw)) continue;
        if (titleLower.includes(kw) || feishuPathLower.includes(kw)) {
          score += 1.5;
        }
      }

      // Prefer specific leaf folders over broad parent folders on ties
      if (score > 0 && item.folder.isLeaf) {
        score += 1.2 + item.folder.depth * 0.4;
      }

      if (score >= MIN_HEURISTIC_SCORE && (!best || score > best.score)) {
        best = { folder: item.folder, score, matched };
      }
    }

    if (best) {
      result.set(doc.id, {
        folderId: best.folder.id,
        confidence: Math.min(0.95, Number((0.55 + best.score / 30).toFixed(2))),
        reason: `关键词匹配：${[...new Set(best.matched)].slice(0, 3).join('、')}`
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
  candidates: CandidateFolder[]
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
    excerpt: cleanExcerpt(d.contentMarkdown, 480)
  }));

  const prompt = [
    '你是企业知识库文档分类助手。请根据下方【当前已有文件夹目录】将每篇飞书文档归类到最合适的一个已有文件夹中。',
    '',
    '【分类规则】',
    '1. 只能从下方给出的 folderId 中精确选择一个，或返回 null（保留在「未分类」）。严禁编造不存在的 folderId。',
    '2. 优先归入最具体、最贴合的子文件夹（标记为「叶目录」）；只有当文档属于跨多个子项目的综合总览/大类说明时，才归入对应的父目录。',
    '3. 同时结合文档标题、飞书原目录路径（feishuPath）和正文摘要判断主题归属。',
    '4. 如果文档与现有所有文件夹都明显不相关、或无法确定归属（confidence < 0.55），请返回 folderId: null。',
    '5. 仅输出合法 JSON，不要输出任何额外说明或 Markdown 代码块以外的文字。',
    '',
    '【当前已有文件夹目录】',
    folderCatalogText,
    '',
    '【待分类文档列表】',
    JSON.stringify(docsPayload, null, 2),
    '',
    '【输出 JSON 格式】',
    '{"assignments":[{"docId":"...","folderId":"fld_xxx 或 null","confidence":0.92,"reason":"简短中文理由"}]}'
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
    const folderId = typeof rec.folderId === 'string' ? rec.folderId.trim() : '';
    const confidence = Number(rec.confidence ?? 0.8);
    const reason = typeof rec.reason === 'string' ? rec.reason.trim() : '';

    if (!validDocIds.has(docId) || !folderId || !validFolderIds.has(folderId)) continue;
    if (Number.isFinite(confidence) && confidence < MIN_LLM_CONFIDENCE) continue;

    assignments.set(docId, {
      folderId,
      confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.8,
      reason
    });
  }

  return assignments;
}

/**
 * Classifies documents into existing Knowledge Base folders using batched LLM calls when configured,
 * with automatic deterministic heuristic fallback if LLM is unconfigured or a batch errors out.
 */
export async function classifyDocsIntoFolders(params: {
  llmCfg?: LlmConfig | null;
  docs: DocClassificationInput[];
  folders: KnowledgeFolder[];
  excludedFolderIds?: ReadonlySet<string>;
  onBatchProgress?: (processedCount: number, totalCount: number, currentTitle: string) => void;
}): Promise<Map<string, DocFolderAssignment>> {
  const candidates = buildCandidateFolders(params.folders, params.excludedFolderIds);
  const results = new Map<string, DocFolderAssignment>();
  if (candidates.length === 0 || params.docs.length === 0) {
    return results;
  }

  const useLlm = Boolean(params.llmCfg?.apiKey?.trim() && params.llmCfg?.baseUrl?.trim());

  for (let i = 0; i < params.docs.length; i += BATCH_SIZE) {
    const batch = params.docs.slice(i, i + BATCH_SIZE);
    const firstTitle = batch[0]?.title ?? '';
    params.onBatchProgress?.(i, params.docs.length, firstTitle);

    let batchMap: Map<string, DocFolderAssignment>;
    if (useLlm && params.llmCfg) {
      try {
        batchMap = await classifyBatchWithLlm(params.llmCfg, batch, candidates);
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
