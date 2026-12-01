import type { FastifyInstance } from 'fastify';
import {
  BatchUpdateDocsInputSchema,
  CreateKnowledgeFolderInputSchema,
  CreateKnowledgeSourceInputSchema,
  CreateKnowledgeTagInputSchema,
  CreateManualDocInputSchema,
  CreateQaInputSchema,
  HybridSearchInputSchema,
  QaStatusSchema,
  StartFeishuBulkSyncInputSchema,
  UpdateFeishuAutoSyncInputSchema,
  UpdateKnowledgeDocInputSchema,
  UpdateKnowledgeFolderInputSchema,
  UpdateKnowledgeTagInputSchema,
  UpdateQaInputSchema
} from '@companion/protocol';
import type { KnowledgeRepository } from '@companion/db';
import type { EmbeddingAndRerankClient } from '../ai/embedding-rerank.js';
import type { FeishuAuthManager } from '../channels/feishu-auth-manager.js';
import type { CompanionOrchestrator } from '../services/companion-orchestrator.js';

export function registerKnowledgeRoutes(
  app: FastifyInstance,
  deps: {
    knowledgeRepo: KnowledgeRepository;
    embedder: EmbeddingAndRerankClient;
    orchestrator: CompanionOrchestrator;
    feishuAuthManager: FeishuAuthManager;
  }
): void {
  // ==================== IN-WEB FEISHU QR AUTH & BULK DOC SYNC ====================

  app.get('/api/feishu/auth/status', async () => {
    const status = await deps.feishuAuthManager.getAuthStatus();
    return { status };
  });

  app.post('/api/feishu/auth/qr/start', async (_request, reply) => {
    try {
      const session = await deps.feishuAuthManager.startQrAuthSession();
      return reply.code(201).send({ session });
    } catch (err) {
      return reply.code(400).send({
        error: 'FEISHU_QR_START_FAILED',
        message: err instanceof Error ? err.message : '发起飞书扫码授权失败'
      });
    }
  });

  app.get('/api/feishu/auth/qr/:sessionId', async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const session = deps.feishuAuthManager.getQrAuthSession(sessionId);
    if (!session) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '扫码会话不存在或已清理' });
    }
    return { session };
  });

  app.post('/api/feishu/auth/qr/:sessionId/cancel', async request => {
    const { sessionId } = request.params as { sessionId: string };
    const ok = deps.feishuAuthManager.cancelQrAuthSession(sessionId);
    return { ok };
  });

  app.get('/api/knowledge/feishu/sync-all/status', async () => {
    const status = await deps.orchestrator.getBulkFeishuDocSyncStatus();
    return { status };
  });

  app.post('/api/knowledge/feishu/sync-all/start', async (request, reply) => {
    const parsed = StartFeishuBulkSyncInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '全量同步参数有误' });
    }
    const status = deps.orchestrator.startBulkFeishuDocSync(parsed.data);
    return reply.code(202).send({ status });
  });

  app.put('/api/knowledge/feishu/sync-all/config', async (request, reply) => {
    const parsed = UpdateFeishuAutoSyncInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '自动同步配置有误' });
    }
    const status = await deps.orchestrator.setAutoSyncAllDocsConfig(parsed.data.enabled, {
      scopeTag: parsed.data.scopeTag,
      folderId: parsed.data.folderId,
      tags: parsed.data.tags
    });
    return { status };
  });

  // ==================== FOLDERS CRUD ====================

  app.get('/api/knowledge/folders', async () => {
    const folders = await deps.knowledgeRepo.listFolders();
    return { folders };
  });

  app.post('/api/knowledge/folders', async (request, reply) => {
    const parsed = CreateKnowledgeFolderInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '文件夹参数有误'
      });
    }
    try {
      const folder = await deps.knowledgeRepo.createFolder(parsed.data);
      return reply.code(201).send({ folder });
    } catch (err) {
      return reply.code(400).send({
        error: 'FOLDER_CREATE_FAILED',
        message: err instanceof Error ? err.message : '创建文件夹失败'
      });
    }
  });

  app.patch('/api/knowledge/folders/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = UpdateKnowledgeFolderInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '更新文件夹参数有误'
      });
    }
    try {
      const folder = await deps.knowledgeRepo.updateFolder(id, parsed.data);
      if (!folder) return reply.code(404).send({ error: 'NOT_FOUND', message: '文件夹不存在' });
      return { folder };
    } catch (err) {
      return reply.code(400).send({
        error: 'FOLDER_UPDATE_FAILED',
        message: err instanceof Error ? err.message : '更新文件夹失败'
      });
    }
  });

  app.delete('/api/knowledge/folders/:id', async request => {
    const { id } = request.params as { id: string };
    const ok = await deps.knowledgeRepo.deleteFolder(id);
    return { ok };
  });

  // ==================== TAGS CRUD ====================

  app.get('/api/knowledge/tags', async () => {
    const tags = await deps.knowledgeRepo.listTags();
    return { tags };
  });

  app.post('/api/knowledge/tags', async (request, reply) => {
    const parsed = CreateKnowledgeTagInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '标签参数有误'
      });
    }
    try {
      const tag = await deps.knowledgeRepo.createTag(parsed.data);
      return reply.code(201).send({ tag });
    } catch (err) {
      return reply.code(400).send({
        error: 'TAG_CREATE_FAILED',
        message: err instanceof Error ? err.message : '创建标签失败'
      });
    }
  });

  app.patch('/api/knowledge/tags/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = UpdateKnowledgeTagInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '更新标签参数有误'
      });
    }
    try {
      const tag = await deps.knowledgeRepo.updateTag(id, parsed.data);
      if (!tag) return reply.code(404).send({ error: 'NOT_FOUND', message: '标签不存在' });
      return { tag };
    } catch (err) {
      return reply.code(400).send({
        error: 'TAG_UPDATE_FAILED',
        message: err instanceof Error ? err.message : '更新标签失败'
      });
    }
  });

  app.delete('/api/knowledge/tags/:id', async request => {
    const { id } = request.params as { id: string };
    const ok = await deps.knowledgeRepo.deleteTag(id);
    return { ok };
  });

  app.post('/api/knowledge/taxonomy/init-preset', async () => {
    const result = await deps.knowledgeRepo.initPresetTaxonomy();
    const [folders, tags] = await Promise.all([
      deps.knowledgeRepo.listFolders(),
      deps.knowledgeRepo.listTags()
    ]);
    return { result, folders, tags };
  });

  // ==================== KNOWLEDGE SOURCES ====================

  app.get('/api/knowledge/sources', async () => {
    const sources = await deps.knowledgeRepo.listSources();
    return { sources };
  });

  app.post('/api/knowledge/sources', async (request, reply) => {
    const parsed = CreateKnowledgeSourceInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '数据源参数有误'
      });
    }
    const source = await deps.knowledgeRepo.createSource(parsed.data);
    return reply.code(201).send({ source });
  });

  app.post('/api/knowledge/sources/:id/sync', async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const result = await deps.orchestrator.syncKnowledgeSource(id);
      const source = await deps.knowledgeRepo.getSourceById(id);
      return { result, source };
    } catch (err) {
      return reply.code(404).send({
        error: 'SYNC_FAILED',
        message: err instanceof Error ? err.message : '同步失败'
      });
    }
  });

  app.delete('/api/knowledge/sources/:id', async request => {
    const { id } = request.params as { id: string };
    const ok = await deps.knowledgeRepo.deleteSource(id);
    return { ok };
  });

  // ==================== DOCS CRUD & BATCH OPERATIONS ====================

  app.get('/api/knowledge/docs', async request => {
    const q = request.query as {
      scopeTag?: string;
      folderId?: string;
      rootOnly?: string;
      tag?: string;
      archived?: string;
      q?: string;
    };
    const archived =
      q.archived === 'true' ? true : q.archived === 'false' ? false : undefined;
    const docs = await deps.knowledgeRepo.listDocs({
      scopeTag: q.scopeTag?.trim() || undefined,
      folderId: q.folderId?.trim() || undefined,
      rootOnly: q.rootOnly === 'true',
      tag: q.tag?.trim() || undefined,
      archived,
      query: q.q?.trim() || undefined
    });
    return { docs };
  });

  app.post('/api/knowledge/docs/manual', async (request, reply) => {
    const parsed = CreateManualDocInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '文档内容有误'
      });
    }
    const doc = await deps.orchestrator.ingestManualDoc(parsed.data);
    return reply.code(201).send({ doc });
  });

  app.post('/api/knowledge/docs/batch', async (request, reply) => {
    const parsed = BatchUpdateDocsInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '批量操作参数有误'
      });
    }
    try {
      const updatedCount = await deps.knowledgeRepo.batchUpdateDocs(parsed.data);
      return { updatedCount };
    } catch (err) {
      return reply.code(400).send({
        error: 'BATCH_UPDATE_FAILED',
        message: err instanceof Error ? err.message : '批量更新文档失败'
      });
    }
  });

  app.get('/api/knowledge/docs/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const doc = await deps.knowledgeRepo.getDocById(id);
    if (!doc) return reply.code(404).send({ error: 'NOT_FOUND', message: '文档不存在' });
    return { doc };
  });

  app.patch('/api/knowledge/docs/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = UpdateKnowledgeDocInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '更新文档参数有误'
      });
    }
    try {
      const doc = await deps.orchestrator.updateDoc(id, parsed.data);
      if (!doc) return reply.code(404).send({ error: 'NOT_FOUND', message: '文档不存在' });
      return { doc };
    } catch (err) {
      return reply.code(400).send({
        error: 'DOC_UPDATE_FAILED',
        message: err instanceof Error ? err.message : '更新文档失败'
      });
    }
  });

  app.delete('/api/knowledge/docs/:id', async request => {
    const { id } = request.params as { id: string };
    const ok = await deps.knowledgeRepo.deleteDoc(id);
    return { ok };
  });

  // ==================== CURATED Q&A ====================

  app.get('/api/knowledge/qa', async (request, reply) => {
    const q = request.query as { status?: string; scopeTag?: string; q?: string };
    let status: 'draft' | 'approved' | 'archived' | undefined;
    if (q.status) {
      const parsed = QaStatusSchema.safeParse(q.status);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '无效状态筛选' });
      }
      status = parsed.data;
    }
    const items = await deps.knowledgeRepo.listQa({
      status,
      scopeTag: q.scopeTag?.trim() || undefined,
      query: q.q?.trim() || undefined
    });
    return { items };
  });

  app.post('/api/knowledge/qa', async (request, reply) => {
    const parsed = CreateQaInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Q&A 参数有误'
      });
    }
    const item = await deps.orchestrator.createQa(parsed.data);
    return reply.code(201).send({ item });
  });

  app.patch('/api/knowledge/qa/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = UpdateQaInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '更新参数有误'
      });
    }
    const item = await deps.orchestrator.updateQa(id, parsed.data);
    if (!item) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Q&A 不存在' });
    return { item };
  });

  app.delete('/api/knowledge/qa/:id', async request => {
    const { id } = request.params as { id: string };
    const ok = await deps.knowledgeRepo.deleteQa(id);
    return { ok };
  });

  app.post('/api/knowledge/search', async (request, reply) => {
    const parsed = HybridSearchInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '检索参数有误' });
    }
    const emb = await deps.embedder.embedOne(parsed.data.query);
    const [qaRaw, docRaw] = await Promise.all([
      deps.knowledgeRepo.searchApprovedQaHybrid({
        query: parsed.data.query,
        queryEmbedding: emb,
        allowedScopes: parsed.data.allowedScopes,
        limit: parsed.data.limit
      }),
      deps.knowledgeRepo.searchDocChunksHybrid({
        query: parsed.data.query,
        queryEmbedding: emb,
        allowedScopes: parsed.data.allowedScopes,
        limit: parsed.data.limit
      })
    ]);

    const [qaReranked, docReranked] = await Promise.all([
      deps.embedder.rerank(parsed.data.query, qaRaw, h => `${h.question}\n${h.answer}`, parsed.data.limit),
      deps.embedder.rerank(parsed.data.query, docRaw, h => `${h.headingPath}\n${h.content}`, parsed.data.limit)
    ]);

    return {
      qaHits: qaReranked.map(r => ({
        ...r.item,
        score: deps.embedder.isRerankApiConfigured() ? r.score : r.item.score
      })),
      docHits: docReranked.map(r => ({
        ...r.item,
        score: deps.embedder.isRerankApiConfigured() ? r.score : r.item.score
      }))
    };
  });
}
