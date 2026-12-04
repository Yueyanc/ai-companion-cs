import type { FastifyInstance } from 'fastify';
import {
  BatchUpdateDocsInputSchema,
  CreateKnowledgeFolderInputSchema,
  CreateKnowledgeSourceInputSchema,
  CreateKnowledgeTagInputSchema,
  CreateManualDocInputSchema,
  CreateQaInputSchema,
  FeishuChatBackfillInputSchema,
  HybridSearchInputSchema,
  IngestQaTranscriptInputSchema,
  QaStatusSchema,
  StartDocReclassifyInputSchema,
  StartFeishuBulkSyncInputSchema,
  StartFeishuQrAuthInputSchema,
  SwitchFeishuAccountInputSchema,
  UpdateFeishuAutoSyncInputSchema,
  UpdateKnowledgeDocInputSchema,
  UpdateKnowledgeFolderInputSchema,
  UpdateKnowledgeSourceInputSchema,
  UpdateKnowledgeTagInputSchema,
  UpdateQaAutopilotConfigInputSchema,
  UpdateQaInputSchema
} from '@companion/protocol';
import type { KnowledgeRepository } from '@companion/db';
import type { EmbeddingAndRerankClient } from '../ai/embedding-rerank.js';
import type { FeishuAuthManager } from '../channels/feishu-auth-manager.js';
import {
  formatLlmUpstreamError,
  isTransientLlmGatewayError
} from '../channels/qa-distiller.js';
import type { CompanionOrchestrator } from '../services/companion-orchestrator.js';
import {
  MAX_DOCUMENT_UPLOAD_BYTES,
  parseUploadedDocumentFile
} from '../services/document-file-parser.js';
import type { MediaStore } from '../services/media-store.js';

export function registerKnowledgeRoutes(
  app: FastifyInstance,
  deps: {
    knowledgeRepo: KnowledgeRepository;
    embedder: EmbeddingAndRerankClient;
    orchestrator: CompanionOrchestrator;
    feishuAuthManager: FeishuAuthManager;
    mediaStore: MediaStore;
  }
): void {
  if (!app.hasContentTypeParser('application/octet-stream')) {
    app.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: MAX_DOCUMENT_UPLOAD_BYTES + 2 * 1024 * 1024 },
      (_req, body, done) => {
        done(null, body);
      }
    );
  }
  // ==================== IN-WEB FEISHU QR AUTH & BULK DOC SYNC ====================

  app.get('/api/feishu/auth/status', async () => {
    const status = await deps.feishuAuthManager.getAuthStatus();
    return { status };
  });

  app.post('/api/feishu/auth/qr/start', async (request, reply) => {
    const parsed = StartFeishuQrAuthInputSchema.safeParse(request.body ?? {});
    const scopePreset = parsed.success ? parsed.data.scopePreset : 'docs_and_groups';
    try {
      const session = await deps.feishuAuthManager.startQrAuthSession(scopePreset);
      return reply.code(201).send({ session });
    } catch (err) {
      return reply.code(400).send({
        error: 'FEISHU_QR_START_FAILED',
        message: err instanceof Error ? err.message : '发起飞书扫码授权失败'
      });
    }
  });

  app.post('/api/feishu/auth/accounts/switch', async (request, reply) => {
    const parsed = SwitchFeishuAccountInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '请选择要切换的飞书账号'
      });
    }
    try {
      const status = await deps.feishuAuthManager.switchAccount(parsed.data.accountId);
      await deps.orchestrator.clearFeishuDiscoverCache();
      return { status };
    } catch (err) {
      return reply.code(400).send({
        error: 'FEISHU_SWITCH_FAILED',
        message: err instanceof Error ? err.message : '切换飞书账号失败'
      });
    }
  });

  app.delete('/api/feishu/auth/accounts/:accountId', async (request, reply) => {
    const { accountId } = request.params as { accountId: string };
    try {
      const status = await deps.feishuAuthManager.removeAccount(accountId);
      return { status };
    } catch (err) {
      return reply.code(400).send({
        error: 'FEISHU_REMOVE_FAILED',
        message: err instanceof Error ? err.message : '移除飞书账号失败'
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

  app.get('/api/knowledge/feishu/discover', async (request, reply) => {
    const q = request.query as { limit?: string; refresh?: string };
    const limit = Math.min(Math.max(Number(q.limit) || 300, 1), 300);
    const refresh = q.refresh === 'true' || q.refresh === '1';
    try {
      const result = await deps.orchestrator.discoverFeishuDocs({ limit, refresh });
      return result;
    } catch (err) {
      return reply.code(400).send({
        error: 'FEISHU_DISCOVER_FAILED',
        message: err instanceof Error ? err.message : '扫描飞书可访问文档失败'
      });
    }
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
    try {
      const status = deps.orchestrator.startBulkFeishuDocSync(parsed.data);
      return reply.code(202).send({ status });
    } catch (err) {
      return reply.code(409).send({
        error: 'SYNC_CONFLICT',
        message: err instanceof Error ? err.message : '当前无法启动飞书文档同步'
      });
    }
  });

  app.get('/api/knowledge/docs/reclassify/status', async () => {
    const status = await deps.orchestrator.getDocReclassifyStatus();
    return { status };
  });

  app.post('/api/knowledge/docs/reclassify/start', async (request, reply) => {
    const parsed = StartDocReclassifyInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '再识别参数有误' });
    }
    try {
      const status = await deps.orchestrator.startReclassifyAutoDocs(parsed.data);
      return reply.code(202).send({ status });
    } catch (err) {
      return reply.code(409).send({
        error: 'RECLASSIFY_CONFLICT',
        message: err instanceof Error ? err.message : '当前无法启动存量自动文档再识别'
      });
    }
  });

  app.put('/api/knowledge/feishu/sync-all/config', async (request, reply) => {
    const parsed = UpdateFeishuAutoSyncInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '自动同步配置有误' });
    }
    const status = await deps.orchestrator.setAutoSyncAllDocsConfig(parsed.data.enabled, {
      scopeTag: parsed.data.scopeTag,
      folderId: parsed.data.folderId,
      tags: parsed.data.tags,
      autoClassify: parsed.data.autoClassify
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

  app.get('/api/knowledge/feishu/chats', async request => {
    const q = request.query as { q?: string };
    const chats = await deps.orchestrator.listFeishuGroupChats(q.q ?? '');
    return { chats };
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

  app.patch('/api/knowledge/sources/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = UpdateKnowledgeSourceInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '数据源更新参数有误'
      });
    }
    const source = await deps.knowledgeRepo.updateSource(id, parsed.data);
    if (!source) return reply.code(404).send({ error: 'NOT_FOUND', message: '数据源不存在' });
    return { source };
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

  app.post('/api/knowledge/sources/:id/backfill', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = FeishuChatBackfillInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '历史回溯参数有误'
      });
    }
    try {
      const status = await deps.orchestrator.startFeishuChatBackfill(id, parsed.data);
      return reply.code(202).send({ status });
    } catch (err) {
      return reply.code(400).send({
        error: 'BACKFILL_START_FAILED',
        message: err instanceof Error ? err.message : '启动历史回溯失败'
      });
    }
  });

  app.get('/api/knowledge/qa/backfill/status', async () => {
    const status = deps.orchestrator.getFeishuChatBackfillStatus();
    return { status };
  });

  app.post('/api/knowledge/qa/backfill/cancel', async () => {
    return deps.orchestrator.cancelFeishuChatBackfill();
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

  app.post('/api/knowledge/parse-file', async (request, reply) => {
    try {
      if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: '请上传需要解析的文件（支持 Word .docx、PDF、含图压缩包 .zip、Markdown/HTML/TXT 或图片）'
        });
      }
      const rawNameHeader = request.headers['x-filename'];
      let filename = '导入文档';
      if (typeof rawNameHeader === 'string' && rawNameHeader.trim()) {
        try {
          filename = decodeURIComponent(rawNameHeader.trim());
        } catch {
          filename = rawNameHeader.trim();
        }
      }
      const rawMimeHeader = request.headers['x-mime-type'];
      const contentType =
        typeof rawMimeHeader === 'string' && rawMimeHeader.trim()
          ? rawMimeHeader.trim()
          : String(request.headers['content-type'] ?? '');

      const parsed = await parseUploadedDocumentFile({
        buffer: request.body,
        filename,
        contentType,
        mediaStore: deps.mediaStore
      });
      return reply.code(200).send({ parsed });
    } catch (err) {
      return reply.code(400).send({
        error: 'DOCUMENT_PARSE_FAILED',
        message: err instanceof Error ? err.message : '解析文件失败'
      });
    }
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

  // ==================== CURATED Q&A & AI AUTOPILOT ====================

  app.get('/api/knowledge/qa/autopilot', async () => {
    const [config, allQa, events] = await Promise.all([
      deps.orchestrator.getQaAutopilotConfig(),
      deps.knowledgeRepo.listQa({ limit: 300 }),
      deps.knowledgeRepo.listCurationEvents(100)
    ]);
    const now = Date.now();
    const weekAgo = now - 7 * 24 * 3_600_000;
    const approved = allQa.filter(
      q => q.status === 'approved' && (!q.expiresAt || Date.parse(q.expiresAt) > now)
    );
    const draft = allQa.filter(q => q.status === 'draft');
    const archived = allQa.filter(q => q.status === 'archived');
    const autoManagedApproved = approved.filter(q => q.autoManaged).length;
    const temporaryActive = approved.filter(q => Boolean(q.expiresAt)).length;
    const highRiskActive = approved.filter(q => q.riskLevel === 'high').length;
    const recentAutoActions7d = events.filter(
      e => e.action !== 'rollback' && Date.parse(e.createdAt) >= weekAgo
    ).length;

    return {
      config,
      stats: {
        approvedCount: approved.length,
        draftCount: draft.length,
        archivedCount: archived.length,
        autoManagedCount: autoManagedApproved,
        temporaryCount: temporaryActive,
        highRiskCount: highRiskActive,
        recentAutoActions7d,
        totalEventsCount: events.length
      }
    };
  });

  app.put('/api/knowledge/qa/autopilot', async (request, reply) => {
    const parsed = UpdateQaAutopilotConfigInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'AI 自治配置参数有误'
      });
    }
    const config = await deps.orchestrator.updateQaAutopilotConfig(parsed.data);
    return { config };
  });

  app.get('/api/knowledge/qa/events', async request => {
    const q = request.query as { limit?: string };
    const limit = q.limit ? Number(q.limit) : 80;
    const events = await deps.knowledgeRepo.listCurationEvents(
      Number.isFinite(limit) ? limit : 80
    );
    return { events };
  });

  app.delete('/api/knowledge/qa/events', async () => {
    const deleted = await deps.knowledgeRepo.clearCurationEvents();
    return { ok: true, deleted };
  });

  app.post('/api/knowledge/qa/events/:eventId/rollback', async (request, reply) => {
    const { eventId } = request.params as { eventId: string };
    try {
      const outcome = await deps.orchestrator.rollbackCurationEvent(eventId);
      return outcome;
    } catch (err) {
      return reply.code(400).send({
        error: 'ROLLBACK_FAILED',
        message: err instanceof Error ? err.message : '回滚失败'
      });
    }
  });

  app.post('/api/knowledge/qa/ingest-transcript/async', async (request, reply) => {
    const parsed = IngestQaTranscriptInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '请输入聊天记录、运营笔记或上传图片'
      });
    }
    const task = deps.orchestrator.startQaTranscriptIngestTask(parsed.data);
    return reply.code(202).send({ task });
  });

  app.post('/api/knowledge/qa/ingest-transcript', async (request, reply) => {
    const parsed = IngestQaTranscriptInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '请输入聊天记录或运营笔记'
      });
    }
    try {
      const result = await deps.orchestrator.ingestQaTranscript(parsed.data);
      return { result };
    } catch (err) {
      const message = formatLlmUpstreamError(err);
      request.log.warn({ message }, 'ingest-transcript failed');
      return reply.code(isTransientLlmGatewayError(err) ? 503 : 502).send({
        error: 'INGEST_TRANSCRIPT_FAILED',
        message
      });
    }
  });

  app.post('/api/knowledge/qa/sync-chats', async (request, reply) => {
    try {
      const result = await deps.orchestrator.syncAllFeishuChatsNow();
      return { result };
    } catch (err) {
      const message = formatLlmUpstreamError(err);
      request.log.warn({ message }, 'sync-chats failed');
      return reply.code(isTransientLlmGatewayError(err) ? 503 : 502).send({
        error: 'SYNC_CHATS_FAILED',
        message
      });
    }
  });

  app.post('/api/knowledge/qa/expire-sweep', async () => {
    const outcome = await deps.orchestrator.sweepExpiredQa();
    return outcome;
  });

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
    // Recall a wider candidate pool before Rerank so exact/lexical hits outside vector top-K
    // are properly evaluated by the cross-encoder rather than truncated prematurely.
    const candidateLimit = Math.min(Math.max(parsed.data.limit * 4, 20), 40);
    const [qaRaw, docRaw] = await Promise.all([
      deps.knowledgeRepo.searchApprovedQaHybrid({
        query: parsed.data.query,
        queryEmbedding: emb,
        allowedScopes: parsed.data.allowedScopes,
        limit: candidateLimit
      }),
      deps.knowledgeRepo.searchDocChunksHybrid({
        query: parsed.data.query,
        queryEmbedding: emb,
        allowedScopes: parsed.data.allowedScopes,
        limit: candidateLimit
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
