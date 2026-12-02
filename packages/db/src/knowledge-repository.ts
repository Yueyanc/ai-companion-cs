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

  const chunks: ChunkSpec[] = [];
  for (const section of sections) {
    const body = section.lines.join('\n').trim();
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
   * Hybrid retrieval: combines pgvector cosine similarity + BM25 (ParadeDB) / CJK keyword match via RRF.
   * Matches either `scope_tag` or any document tag in `tags_json` against `allowedScopes` (or all if `'*'`).
   */
  async searchDocChunksHybrid(params: {
    query: string;
    queryEmbedding: number[];
    allowedScopes: string[];
    limit?: number;
  }): Promise<KnowledgeChunkHit[]> {
    const limit = Math.min(Math.max(params.limit ?? 8, 1), 30);
    const scopes = params.allowedScopes.length > 0 ? params.allowedScopes : ['general'];
    const vecLit = formatVectorLiteral(params.queryEmbedding);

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
      [vecLit, scopes, limit * 2]
    );

    // 2. Lexical / BM25 top-K
    const kwRows: ChunkRow[] = [];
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
          [params.query.trim(), scopes, limit * 2]
        );
        kwRows.push(...bmRes.rows);
      } catch {
        // Fall through to portable CJK ILIKE matcher
      }
    }

    if (kwRows.length === 0) {
      const terms = extractQueryTerms(params.query);
      if (terms.length > 0) {
        const orConditions: string[] = [];
        const sqlParams: unknown[] = [scopes];
        for (const term of terms) {
          sqlParams.push(`%${term}%`);
          orConditions.push(
            `(c.content ILIKE $${sqlParams.length} OR c.heading_path ILIKE $${sqlParams.length})`
          );
        }
        sqlParams.push(limit * 2);
        const likeRes = await this.db.query<ChunkRow>(
          `SELECT c.id AS chunk_id, c.doc_id, d.title AS doc_title, d.url AS doc_url,
                  c.scope_tag, d.tags_json, c.heading_path, c.content, 0.5 AS vec_score
           FROM knowledge_chunks c
           JOIN knowledge_docs d ON d.id = c.doc_id
           WHERE d.archived = FALSE AND ${scopePredicate(1)} AND (${orConditions.join(' OR ')})
           LIMIT $${sqlParams.length}`,
          sqlParams
        );
        kwRows.push(...likeRes.rows);
      }
    }

    // 3. Reciprocal Rank Fusion (RRF) with cosine signal blending
    const rrfK = 40;
    const scoreMap = new Map<string, { item: ChunkRow; rrf: number; rawVec: number }>();

    vecRes.rows.forEach((row, idx) => {
      const vecScore = Math.max(0, Number(row.vec_score) || 0);
      scoreMap.set(row.chunk_id, {
        item: row,
        rrf: 1 / (rrfK + idx + 1) + vecScore * 0.03,
        rawVec: vecScore
      });
    });

    kwRows.forEach((row, idx) => {
      const bonus = 1 / (rrfK + idx + 1);
      const existing = scoreMap.get(row.chunk_id);
      if (existing) {
        existing.rrf += bonus;
      } else {
        scoreMap.set(row.chunk_id, { item: row, rrf: bonus, rawVec: 0.35 });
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
    const limit = Math.min(Math.max(params.limit ?? 5, 1), 20);
    const scopes = params.allowedScopes.length > 0 ? params.allowedScopes : ['general'];
    const vecLit = formatVectorLiteral(params.queryEmbedding);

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
      [vecLit, scopes, limit * 2]
    );

    const terms = extractQueryTerms(params.query);
    let kwRows: QaScoreRow[] = [];
    if (terms.length > 0) {
      const orConditions: string[] = [];
      const sqlParams: unknown[] = [scopes];
      for (const term of terms) {
        sqlParams.push(`%${term}%`);
        orConditions.push(
          `(question ILIKE $${sqlParams.length} OR alt_questions_json ILIKE $${sqlParams.length} OR answer ILIKE $${sqlParams.length})`
        );
      }
      sqlParams.push(limit * 2);
      const likeRes = await this.db.query<QaScoreRow>(
        `SELECT id, question, answer, scope_tag, 0.55 AS vec_score
         FROM qa_entries
         WHERE status = 'approved'
           AND (expires_at IS NULL OR expires_at > NOW())
           AND ${scopeWhere(1)}
           AND (${orConditions.join(' OR ')})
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
        rrf: 1 / (rrfK + idx + 1) + vecScore * 0.03,
        rawVec: vecScore
      });
    });

    kwRows.forEach((row, idx) => {
      const bonus = 1 / (rrfK + idx + 1);
      const existing = scoreMap.get(row.id);
      if (existing) {
        existing.rrf += bonus;
      } else {
        scoreMap.set(row.id, { item: row, rrf: bonus, rawVec: 0.45 });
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
