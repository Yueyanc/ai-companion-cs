import { createUIMessageStream, type UIMessageChunk } from 'ai';
import {
  chunkMarkdownWithBreadcrumbs,
  type ClientRepository,
  type ConversationRepository,
  type FollowupRepository,
  type KnowledgeRepository
} from '@companion/db';
import {
  QaAutopilotConfigSchema,
  type Client,
  type ClientTier,
  type Conversation,
  type ConversationMessage,
  type CreateManualDocInput,
  type CreateQaInput,
  type FeishuBulkDocSyncStatus,
  type FeishuChatGroupItem,
  type IngestQaTranscriptInput,
  type KnowledgeDoc,
  type MessageAttachment,
  type QaAutopilotConfig,
  type QaCurationEvent,
  type QaCurationRunResult,
  type QaCurationSourceKind,
  type QaEntry,
  type QaSnapshot,
  type ReembedDocsResult,
  type UpdateKnowledgeDocInput,
  type UpdateQaAutopilotConfigInput,
  type UpdateQaInput
} from '@companion/protocol';
import type { AgentTurnOutput, CompanionAgent, HandoffNotifier } from '../ai/companion-agent.js';
import type { EmbeddingAndRerankClient } from '../ai/embedding-rerank.js';
import type { FeishuSyncClient } from '../channels/feishu-sync-client.js';
import type { ExtractedQaCandidate, QaDistiller } from '../channels/qa-distiller.js';
import type { WeComMessageDebouncer } from '../channels/wecom-debouncer.js';
import type { WeComCallbackEvent, WeComKfClient } from '../channels/wecom-kf-client.js';

export interface ProcessTurnResult {
  client: Client;
  conversation: Conversation;
  customerMessage: ConversationMessage;
  assistantMessage: ConversationMessage | null;
  agentOutput: AgentTurnOutput | null;
  skippedReason?: string;
}

const AUTO_SYNC_ALL_DOCS_KEY = 'feishu:auto_sync_all_docs';
const QA_AUTOPILOT_CONFIG_KEY = 'system:qa_autopilot_config';

function toQaSnapshot(entry: QaEntry): QaSnapshot {
  return {
    id: entry.id,
    question: entry.question,
    altQuestions: entry.altQuestions,
    answer: entry.answer,
    scopeTag: entry.scopeTag,
    status: entry.status,
    riskLevel: entry.riskLevel,
    confidence: entry.confidence,
    autoManaged: entry.autoManaged,
    expiresAt: entry.expiresAt,
    supersedesQaId: entry.supersedesQaId,
    curatedReason: entry.curatedReason,
    sanitizationNotes: entry.sanitizationNotes
  };
}

function buildRunSummary(counts: {
  added: number;
  updated: number;
  superseded: number;
  drafted: number;
  ignored: number;
  expired: number;
}): string {
  const parts: string[] = [];
  if (counts.added > 0) parts.push(`新增生效 ${counts.added} 条`);
  if (counts.updated > 0) parts.push(`自动合并 ${counts.updated} 条`);
  if (counts.superseded > 0) parts.push(`覆盖旧规则 ${counts.superseded} 条`);
  if (counts.drafted > 0) parts.push(`待确认 ${counts.drafted} 条`);
  if (counts.expired > 0) parts.push(`到期自动归档 ${counts.expired} 条`);
  if (counts.ignored > 0) parts.push(`去重/过滤 ${counts.ignored} 条`);
  return parts.length > 0 ? parts.join(' · ') : '暂无需要更新的新知识';
}

export class CompanionOrchestrator implements HandoffNotifier {
  private debouncer: WeComMessageDebouncer | null = null;
  private bulkSyncStatus: FeishuBulkDocSyncStatus = {
    running: false,
    phase: 'idle',
    discoveredCount: 0,
    syncedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    currentTitle: '',
    lastFinishedAt: null,
    lastError: '',
    autoSyncAllDocsEnabled: false,
    defaultScopeTag: 'general',
    defaultFolderId: null,
    defaultTags: []
  };

  constructor(
    private readonly knowledgeRepo: KnowledgeRepository,
    private readonly clientRepo: ClientRepository,
    private readonly conversationRepo: ConversationRepository,
    private readonly followupRepo: FollowupRepository,
    private readonly embedder: EmbeddingAndRerankClient,
    private readonly feishuClient: FeishuSyncClient,
    private readonly qaDistiller: QaDistiller,
    private readonly wecomClient: WeComKfClient,
    private readonly getAgent: () => CompanionAgent,
    private readonly getDefaultOpenKfId: () => string
  ) {}

  attachDebouncer(debouncer: WeComMessageDebouncer): void {
    this.debouncer = debouncer;
  }

  async onHumanHandoff(params: {
    client: Client;
    conversation: Conversation;
    reason: string;
    urgency: 'normal' | 'high';
    summary: string;
    draftReply?: string;
  }): Promise<void> {
    if (this.wecomClient.isConfigured() && !params.client.openKfId.startsWith('sim_')) {
      await this.wecomClient.transitionServiceState({
        openKfId: params.client.openKfId,
        externalUserId: params.client.externalUserId,
        targetState: 3,
        servicerUserId: params.client.assignedServicerId ?? undefined
      });
    }

    const urgencyBadge = params.urgency === 'high' ? '🚨【紧急转人工】' : '🔔【学员转人工提醒】';
    const lines = [
      `${urgencyBadge} ${params.client.nickname}（${params.client.tier === 'agency' ? '重点/团长合作达人' : 'C 端拉新陪跑学员'}）`,
      `阶段：${params.client.stage} | 主推方向：${params.client.industry || '未填写'}`,
      `原因：${params.reason}`,
      `摘要：${params.summary}`
    ];
    if (params.draftReply) {
      lines.push(`建议回复草稿：${params.draftReply}`);
    }
    await this.feishuClient.sendOpsAlert(lines.join('\n'));
  }

  // ==================== KNOWLEDGE INGESTION & QA MANAGEMENT ====================

  async ingestManualDoc(input: CreateManualDocInput): Promise<KnowledgeDoc> {
    const docToken = `manual_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const chunkSpecs = chunkMarkdownWithBreadcrumbs(input.title, input.contentMarkdown);
    const embeddings = await this.embedder.embedBatch(chunkSpecs.map(c => c.content));
    const tags = input.tags ?? [];
    const scopeTag = input.scopeTag?.trim() || tags[0] || 'general';
    return this.knowledgeRepo.upsertDocWithChunks({
      sourceId: null,
      folderId: input.folderId ?? null,
      docToken,
      docType: 'markdown',
      title: input.title,
      url: input.url,
      scopeTag,
      tags,
      contentMarkdown: input.contentMarkdown,
      chunks: chunkSpecs.map((spec, i) => ({ ...spec, embedding: embeddings[i]! }))
    });
  }

  async updateDoc(docId: string, patch: UpdateKnowledgeDocInput): Promise<KnowledgeDoc | null> {
    const existing = await this.knowledgeRepo.getDocById(docId);
    if (!existing) return null;

    const contentChanged =
      patch.contentMarkdown !== undefined && patch.contentMarkdown !== existing.contentMarkdown;
    if (!contentChanged) {
      return this.knowledgeRepo.updateDocMetadata(docId, {
        title: patch.title,
        folderId: patch.folderId,
        tags: patch.tags,
        archived: patch.archived
      });
    }

    const nextTitle = patch.title?.trim() || existing.title;
    const nextMarkdown = patch.contentMarkdown!;
    const nextTags = patch.tags !== undefined ? patch.tags : existing.tags;
    const nextFolderId = patch.folderId !== undefined ? patch.folderId : existing.folderId;
    const nextScope = patch.tags !== undefined ? (nextTags[0] ?? 'general') : existing.scopeTag;
    const chunkSpecs = chunkMarkdownWithBreadcrumbs(nextTitle, nextMarkdown);
    const embeddings = await this.embedder.embedBatch(chunkSpecs.map(c => c.content));

    return this.knowledgeRepo.upsertDocWithChunks({
      sourceId: existing.sourceId,
      folderId: nextFolderId,
      docToken: existing.docToken,
      docType: existing.docType,
      title: nextTitle,
      url: existing.url,
      scopeTag: nextScope,
      tags: nextTags,
      revisionId: existing.revisionId,
      remoteUpdatedAt: existing.remoteUpdatedAt,
      contentMarkdown: nextMarkdown,
      chunks: chunkSpecs.map((spec, i) => ({ ...spec, embedding: embeddings[i]! }))
    });
  }

  async syncKnowledgeSource(sourceId: string): Promise<{
    syncedDocs: number;
    draftedQas: number;
    error?: string;
  }> {
    const source = await this.knowledgeRepo.getSourceById(sourceId);
    if (!source) throw new Error('知识数据源不存在');

    try {
      if (source.sourceType === 'feishu_chat') {
        const messages = await this.feishuClient.listGroupChatMessages(
          source.externalRef,
          source.syncCursor,
          40
        );
        const drafts = await this.qaDistiller.distillChatToDraftQas({
          messages,
          scopeTag: source.scopeTag,
          sourceLabel: `飞书群 · ${source.name}`,
          sourceRef: source.externalRef
        });
        for (const draft of drafts) {
          await this.createQa(draft);
        }
        const latestSent = messages[messages.length - 1]?.sentAt ?? source.syncCursor;
        await this.knowledgeRepo.updateSourceSyncState(source.id, {
          syncCursor: latestSent,
          lastError: '',
          touchSynced: true
        });
        return { syncedDocs: 0, draftedQas: drafts.length };
      }

      if (source.sourceType === 'feishu_doc') {
        const fetched = await this.feishuClient.fetchSingleDoc(source.externalRef);
        const existingDoc = await this.knowledgeRepo.getDocByToken(fetched.docToken);
        if (existingDoc?.archived) {
          await this.knowledgeRepo.updateSourceSyncState(source.id, {
            lastError: '',
            touchSynced: true
          });
          return { syncedDocs: 0, draftedQas: 0 };
        }
        const defaultFolderId =
          source.folderId ?? (await this.knowledgeRepo.ensureUncategorizedFolder());
        const specs = chunkMarkdownWithBreadcrumbs(fetched.title, fetched.contentMarkdown);
        const embeddings = await this.embedder.embedBatch(specs.map(s => s.content));
        await this.knowledgeRepo.upsertDocWithChunks({
          sourceId: source.id,
          folderId: defaultFolderId,
          docToken: fetched.docToken,
          docType: fetched.docType,
          title: fetched.title,
          url: fetched.url,
          scopeTag: source.scopeTag,
          tags: source.tags,
          preserveOrgOnUpdate: true,
          revisionId: fetched.revisionId,
          remoteUpdatedAt: fetched.remoteUpdatedAt,
          contentMarkdown: fetched.contentMarkdown,
          chunks: specs.map((s, idx) => ({ ...s, embedding: embeddings[idx]! }))
        });
        await this.knowledgeRepo.updateSourceSyncState(source.id, {
          lastError: '',
          touchSynced: true
        });
        return { syncedDocs: 1, draftedQas: 0 };
      }

      if (source.sourceType === 'feishu_wiki' || source.sourceType === 'feishu_folder') {
        const docRefs = await this.feishuClient.listDocsInContainer(
          source.sourceType,
          source.externalRef
        );
        const defaultFolderId =
          source.folderId ?? (await this.knowledgeRepo.ensureUncategorizedFolder());
        let syncedDocs = 0;
        for (const ref of docRefs) {
          const fetched = await this.feishuClient.fetchSingleDoc(ref.docRef);
          const existingDoc = await this.knowledgeRepo.getDocByToken(fetched.docToken);
          if (existingDoc?.archived) continue;
          const specs = chunkMarkdownWithBreadcrumbs(fetched.title, fetched.contentMarkdown);
          const embeddings = await this.embedder.embedBatch(specs.map(s => s.content));
          await this.knowledgeRepo.upsertDocWithChunks({
            sourceId: source.id,
            folderId: defaultFolderId,
            docToken: fetched.docToken,
            docType: fetched.docType,
            title: fetched.title,
            url: fetched.url,
            scopeTag: source.scopeTag,
            tags: source.tags,
            preserveOrgOnUpdate: true,
            revisionId: fetched.revisionId,
            remoteUpdatedAt: fetched.remoteUpdatedAt,
            contentMarkdown: fetched.contentMarkdown,
            chunks: specs.map((s, idx) => ({ ...s, embedding: embeddings[idx]! }))
          });
          syncedDocs += 1;
        }
        await this.knowledgeRepo.updateSourceSyncState(source.id, {
          lastError: '',
          touchSynced: true
        });
        return { syncedDocs, draftedQas: 0 };
      }

      return { syncedDocs: 0, draftedQas: 0 };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '同步失败';
      await this.knowledgeRepo.updateSourceSyncState(source.id, { lastError: msg });
      return { syncedDocs: 0, draftedQas: 0, error: msg };
    }
  }

  async getBulkFeishuDocSyncStatus(): Promise<FeishuBulkDocSyncStatus> {
    const saved = await this.readAutoSyncAllConfig();
    this.bulkSyncStatus.autoSyncAllDocsEnabled = saved.enabled;
    this.bulkSyncStatus.defaultScopeTag = saved.scopeTag;
    this.bulkSyncStatus.defaultFolderId = saved.folderId;
    this.bulkSyncStatus.defaultTags = saved.tags;
    return { ...this.bulkSyncStatus };
  }

  async setAutoSyncAllDocsConfig(
    enabled: boolean,
    options?: { scopeTag?: string; folderId?: string | null; tags?: string[] }
  ): Promise<FeishuBulkDocSyncStatus> {
    const prev = await this.readAutoSyncAllConfig();
    const tags = options?.tags !== undefined ? options.tags : prev.tags;
    const folderId = options?.folderId !== undefined ? options.folderId : prev.folderId;
    const cleanScope = options?.scopeTag?.trim() || tags[0] || prev.scopeTag || 'general';
    await this.followupRepo.setCursor(
      AUTO_SYNC_ALL_DOCS_KEY,
      JSON.stringify({ enabled, scopeTag: cleanScope, folderId, tags })
    );
    this.bulkSyncStatus.autoSyncAllDocsEnabled = enabled;
    this.bulkSyncStatus.defaultScopeTag = cleanScope;
    this.bulkSyncStatus.defaultFolderId = folderId;
    this.bulkSyncStatus.defaultTags = tags;
    return { ...this.bulkSyncStatus };
  }

  private async readAutoSyncAllConfig(): Promise<{
    enabled: boolean;
    scopeTag: string;
    folderId: string | null;
    tags: string[];
  }> {
    const raw = await this.followupRepo.getCursor(AUTO_SYNC_ALL_DOCS_KEY);
    if (!raw) return { enabled: false, scopeTag: 'general', folderId: null, tags: [] };
    try {
      const parsed = JSON.parse(raw) as {
        enabled?: boolean;
        scopeTag?: string;
        folderId?: string | null;
        tags?: string[];
      };
      return {
        enabled: Boolean(parsed.enabled),
        scopeTag: parsed.scopeTag?.trim() || 'general',
        folderId: parsed.folderId ?? null,
        tags: Array.isArray(parsed.tags) ? parsed.tags : []
      };
    } catch {
      return { enabled: false, scopeTag: 'general', folderId: null, tags: [] };
    }
  }

  startBulkFeishuDocSync(options?: {
    scopeTag?: string;
    folderId?: string | null;
    tags?: string[];
    force?: boolean;
  }): FeishuBulkDocSyncStatus {
    if (this.bulkSyncStatus.running) {
      return { ...this.bulkSyncStatus };
    }

    const tags = options?.tags ?? this.bulkSyncStatus.defaultTags ?? [];
    const folderId =
      options?.folderId !== undefined ? options.folderId : this.bulkSyncStatus.defaultFolderId;
    const scopeTag =
      options?.scopeTag?.trim() || tags[0] || this.bulkSyncStatus.defaultScopeTag || 'general';
    const force = Boolean(options?.force);

    this.bulkSyncStatus = {
      ...this.bulkSyncStatus,
      running: true,
      phase: 'discovering',
      discoveredCount: 0,
      syncedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      currentTitle: '正在扫描飞书全部 Wiki 知识库与云盘目录…',
      lastError: '',
      defaultScopeTag: scopeTag,
      defaultFolderId: folderId ?? null,
      defaultTags: tags
    };

    void this.runBulkFeishuDocSyncWorker(scopeTag, folderId ?? null, tags, force);
    return { ...this.bulkSyncStatus };
  }

  private async runBulkFeishuDocSyncWorker(
    scopeTag: string,
    rootFolderId: string | null,
    defaultTags: string[],
    force: boolean
  ): Promise<void> {
    try {
      const discovered = await this.feishuClient.discoverAllAccessibleDocs(300);
      this.bulkSyncStatus.discoveredCount = discovered.length;
      this.bulkSyncStatus.phase = 'syncing';

      if (discovered.length === 0) {
        this.bulkSyncStatus.running = false;
        this.bulkSyncStatus.phase = 'completed';
        this.bulkSyncStatus.currentTitle = '';
        this.bulkSyncStatus.lastFinishedAt = new Date().toISOString();
        this.bulkSyncStatus.lastError =
          '未发现可读取的飞书文档，请先点击「飞书扫码授权」开通文档与知识库读取权限';
        return;
      }

      const existingDocs = await this.knowledgeRepo.listDocs({ limit: 1000 });
      const existingByToken = new Map(existingDocs.map(d => [d.docToken, d]));
      // All newly discovered docs go straight into 「未分类」 (no longer mirroring Feishu Drive/Wiki tree!)
      const defaultTargetFolderId =
        rootFolderId ?? (await this.knowledgeRepo.ensureUncategorizedFolder());

      for (const item of discovered) {
        this.bulkSyncStatus.currentTitle = item.title;
        const prev =
          existingByToken.get(item.docToken) ??
          (await this.knowledgeRepo.getDocByToken(item.docToken));

        // INVARIANT: Archived docs are ALWAYS skipped automatically on future syncs
        if (prev?.archived) {
          this.bulkSyncStatus.skippedCount += 1;
          continue;
        }

        if (
          !force &&
          prev &&
          item.remoteUpdatedAt &&
          prev.remoteUpdatedAt &&
          prev.remoteUpdatedAt === item.remoteUpdatedAt
        ) {
          this.bulkSyncStatus.skippedCount += 1;
          continue;
        }

        try {
          const fetched = await this.feishuClient.fetchSingleDoc(item.docRef);
          const specs = chunkMarkdownWithBreadcrumbs(fetched.title, fetched.contentMarkdown);
          const embeddings = await this.embedder.embedBatch(specs.map(s => s.content));

          await this.knowledgeRepo.upsertDocWithChunks({
            sourceId: null,
            folderId: defaultTargetFolderId,
            docToken: item.docToken,
            docType: item.docType,
            title: item.title || fetched.title,
            url: item.url || fetched.url,
            scopeTag,
            tags: defaultTags,
            preserveOrgOnUpdate: true,
            revisionId: fetched.revisionId,
            remoteUpdatedAt: item.remoteUpdatedAt ?? fetched.remoteUpdatedAt,
            contentMarkdown: fetched.contentMarkdown,
            chunks: specs.map((s, idx) => ({ ...s, embedding: embeddings[idx]! }))
          });
          this.bulkSyncStatus.syncedCount += 1;
        } catch (err) {
          this.bulkSyncStatus.failedCount += 1;
          if (!this.bulkSyncStatus.lastError) {
            this.bulkSyncStatus.lastError = `${item.title}: ${
              err instanceof Error ? err.message : '拉取失败'
            }`;
          }
        }
      }

      this.bulkSyncStatus.running = false;
      this.bulkSyncStatus.phase = 'completed';
      this.bulkSyncStatus.currentTitle = '';
      this.bulkSyncStatus.lastFinishedAt = new Date().toISOString();
    } catch (err) {
      this.bulkSyncStatus.running = false;
      this.bulkSyncStatus.phase = 'failed';
      this.bulkSyncStatus.currentTitle = '';
      this.bulkSyncStatus.lastFinishedAt = new Date().toISOString();
      this.bulkSyncStatus.lastError = err instanceof Error ? err.message : '全量扫描飞书文档失败';
    }
  }

  async syncAllEnabledSources(): Promise<void> {
    const sources = await this.knowledgeRepo.listSources();
    for (const src of sources) {
      if (!src.enabled || src.sourceType === 'manual') continue;
      await this.syncKnowledgeSource(src.id).catch(() => {});
    }

    const autoAll = await this.readAutoSyncAllConfig();
    if (autoAll.enabled && !this.bulkSyncStatus.running) {
      this.startBulkFeishuDocSync({
        scopeTag: autoAll.scopeTag,
        folderId: autoAll.folderId,
        tags: autoAll.tags,
        force: false
      });
    }
  }

  async createQa(input: CreateQaInput): Promise<QaEntry> {
    const embedText = [input.question, ...input.altQuestions, input.answer].join('\n');
    const embedding = await this.embedder.embedOne(embedText);
    return this.knowledgeRepo.createQa(input, embedding);
  }

  async updateQa(id: string, patch: UpdateQaInput): Promise<QaEntry | null> {
    const existing = await this.knowledgeRepo.getQaById(id);
    if (!existing) return null;
    const textChanged =
      patch.question !== undefined ||
      patch.altQuestions !== undefined ||
      patch.answer !== undefined;
    const nextEmbedding = textChanged
      ? await this.embedder.embedOne(
          [
            patch.question ?? existing.question,
            ...(patch.altQuestions ?? existing.altQuestions),
            patch.answer ?? existing.answer
          ].join('\n')
        )
      : undefined;
    return this.knowledgeRepo.updateQa(id, patch, nextEmbedding);
  }

  async reembedAllActiveDocs(): Promise<ReembedDocsResult> {
    const activeDocs = await this.knowledgeRepo.listDocs({ archived: false, limit: 1000 });
    let reindexedDocs = 0;
    let totalChunks = 0;
    let failedDocs = 0;

    for (const summary of activeDocs) {
      try {
        const full = await this.knowledgeRepo.getDocById(summary.id);
        if (!full || full.archived) continue;
        const chunkSpecs = chunkMarkdownWithBreadcrumbs(full.title, full.contentMarkdown);
        const embeddings = await this.embedder.embedBatch(chunkSpecs.map(c => c.content));
        await this.knowledgeRepo.upsertDocWithChunks({
          sourceId: full.sourceId,
          folderId: full.folderId,
          docToken: full.docToken,
          docType: full.docType,
          title: full.title,
          url: full.url,
          scopeTag: full.scopeTag,
          tags: full.tags,
          revisionId: full.revisionId,
          remoteUpdatedAt: full.remoteUpdatedAt,
          contentMarkdown: full.contentMarkdown,
          preserveOrgOnUpdate: true,
          chunks: chunkSpecs.map((spec, i) => ({ ...spec, embedding: embeddings[i]! }))
        });
        reindexedDocs += 1;
        totalChunks += chunkSpecs.length;
      } catch {
        failedDocs += 1;
      }
    }

    const qaEntries = await this.knowledgeRepo.listQa({ limit: 500 });
    let reindexedQa = 0;
    for (const qa of qaEntries) {
      if (qa.status === 'archived') continue;
      try {
        const emb = await this.embedder.embedOne(
          [qa.question, ...qa.altQuestions, qa.answer].join('\n')
        );
        await this.knowledgeRepo.updateQa(qa.id, {}, emb);
        reindexedQa += 1;
      } catch {
        // Continue remaining entries
      }
    }

    return {
      reindexedDocs,
      reindexedQa,
      totalChunks,
      usedRealEmbedding: this.embedder.isEmbeddingApiConfigured(),
      failedDocs
    };
  }

  // ==================== CUSTOMER CONVERSATION & WECOM KF FLOW ====================

  async handleWeComCallbackEvent(event: WeComCallbackEvent): Promise<void> {
    const openKfId = event.openKfId || this.getDefaultOpenKfId();
    const cursorKey = `wecom:kf:cursor:${openKfId || 'default'}`;
    let cursor = await this.followupRepo.getCursor(cursorKey);

    for (let page = 0; page < 10; page += 1) {
      const syncRes = await this.wecomClient.syncMessages({
        cursor,
        token: event.token,
        openKfId: openKfId || undefined,
        limit: 100
      });

      if (syncRes.nextCursor) {
        cursor = syncRes.nextCursor;
        await this.followupRepo.setCursor(cursorKey, cursor);
      }

      for (const item of syncRes.messages) {
        if (item.msgtype === 'event' && item.event?.event_type === 'enter_session') {
          const extId = item.event.external_userid;
          const kfId = item.event.open_kfid || openKfId;
          if (extId && kfId) {
            const scene = item.event.scene ?? '';
            const isAgency = scene.startsWith('agency');
            const scopes = ['general'];
            if (scene.includes(':')) {
              const extraScope = scene.split(':')[1]?.trim();
              if (extraScope) scopes.push(extraScope);
            }
            await this.clientRepo.upsertClient({
              openKfId: kfId,
              externalUserId: extId,
              tier: isAgency ? 'agency' : 'personal',
              allowedScopes: scopes
            });
          }
          continue;
        }

        // Only process inbound customer text messages (origin === 3)
        if (item.origin !== 3 || !item.external_userid) continue;
        if (await this.conversationRepo.hasExternalMessage(item.msgid)) continue;

        const text = item.text?.content?.trim() ?? '';
        if (!text) continue;

        const targetKfId = item.open_kfid || openKfId || 'wk_default';
        if (this.debouncer) {
          this.debouncer.enqueue(targetKfId, item.external_userid, item.msgid, text);
        } else {
          await this.processCustomerMessageBatch({
            openKfId: targetKfId,
            externalUserId: item.external_userid,
            messages: [{ externalMsgId: item.msgid, content: text }],
            combinedContent: text,
            deliverViaWeCom: true
          });
        }
      }

      if (!syncRes.hasMore) break;
    }
  }

  async processCustomerMessageBatch(params: {
    openKfId: string;
    externalUserId: string;
    nickname?: string;
    tier?: ClientTier;
    allowedScopes?: string[];
    messages: Array<{ externalMsgId?: string; content: string; attachments?: MessageAttachment[] }>;
    combinedContent: string;
    attachments?: MessageAttachment[];
    deliverViaWeCom: boolean;
  }): Promise<ProcessTurnResult> {
    let client = await this.clientRepo.upsertClient({
      openKfId: params.openKfId,
      externalUserId: params.externalUserId,
      nickname: params.nickname,
      tier: params.tier,
      allowedScopes: params.allowedScopes
    });

    // If simulator passed updated allowedScopes / tier, keep client synchronized
    if (params.allowedScopes && params.openKfId.startsWith('sim_')) {
      client =
        (await this.clientRepo.updateClient(client.id, {
          tier: params.tier,
          allowedScopes: params.allowedScopes
        })) ?? client;
    }

    client = (await this.clientRepo.recordCustomerInbound(client.id)) ?? client;

    const conversation = await this.conversationRepo.getOrCreateActiveConversation({
      clientId: client.id,
      openKfId: client.openKfId,
      externalUserId: client.externalUserId
    });

    const mergedAttachments =
      params.attachments ?? params.messages.flatMap(m => m.attachments ?? []);

    // Persist customer message(s) idempotently
    let lastCustomerMsg: ConversationMessage | null = null;
    for (const m of params.messages) {
      const appended = await this.conversationRepo.appendMessage({
        conversationId: conversation.id,
        externalMsgId: m.externalMsgId ?? null,
        role: 'customer',
        content: m.content,
        attachments: m.attachments
      });
      lastCustomerMsg = appended.message;
    }

    const customerMessage =
      lastCustomerMsg ??
      (
        await this.conversationRepo.appendMessage({
          conversationId: conversation.id,
          role: 'customer',
          content: params.combinedContent,
          attachments: mergedAttachments
        })
      ).message;

    // INVARIANT: Never interrupt when a human operator is actively handling this conversation
    if (conversation.mode === 'human_handoff') {
      return {
        client,
        conversation,
        customerMessage,
        assistantMessage: null,
        agentOutput: null,
        skippedReason: '当前会话正由人工运营接待中，AI 已静音'
      };
    }

    const recentMessages = await this.conversationRepo.listMessages(conversation.id, 14);
    const agentOutput = await this.getAgent().handleCustomerTurn({
      client,
      conversation,
      recentMessages,
      userMessage: params.combinedContent,
      attachments: mergedAttachments
    });

    const { message: assistantMessage } = await this.conversationRepo.appendMessage({
      conversationId: conversation.id,
      role: 'assistant',
      content: agentOutput.replyText,
      reasoningText: agentOutput.reasoningText,
      toolTraces: agentOutput.toolTraces,
      citations: agentOutput.citations,
      modelUsed: agentOutput.modelUsed
    });

    if (params.deliverViaWeCom && this.wecomClient.isConfigured()) {
      const hasQuota = await this.clientRepo.consumeWeComWindowQuota(client.id);
      if (hasQuota) {
        await this.wecomClient.sendTextMessage({
          openKfId: client.openKfId,
          externalUserId: client.externalUserId,
          content: agentOutput.replyText
        });
      }
    }

    const refreshedConv =
      (await this.conversationRepo.getConversationById(conversation.id)) ?? conversation;
    const refreshedClient = (await this.clientRepo.getById(client.id)) ?? client;

    return {
      client: refreshedClient,
      conversation: refreshedConv,
      customerMessage,
      assistantMessage,
      agentOutput
    };
  }

  /**
   * Streams a real-time SSE UIMessageStream turn for the Simulator Console (`assistant-ui`),
   * persisting both the inbound customer message and completed assistant reply to the DB.
   */
  async streamSimulatorTurn(params: {
    externalUserId: string;
    nickname?: string;
    tier?: ClientTier;
    allowedScopes?: string[];
    content: string;
    attachments?: MessageAttachment[];
    abortSignal?: AbortSignal;
  }): Promise<{
    client: Client;
    conversation: Conversation;
    stream: ReadableStream<UIMessageChunk>;
  }> {
    let client = await this.clientRepo.upsertClient({
      openKfId: 'sim_kf_default',
      externalUserId: params.externalUserId,
      nickname: params.nickname,
      tier: params.tier,
      allowedScopes: params.allowedScopes
    });

    if (params.allowedScopes || params.tier) {
      client =
        (await this.clientRepo.updateClient(client.id, {
          tier: params.tier,
          allowedScopes: params.allowedScopes
        })) ?? client;
    }

    client = (await this.clientRepo.recordCustomerInbound(client.id)) ?? client;

    const conversation = await this.conversationRepo.getOrCreateActiveConversation({
      clientId: client.id,
      openKfId: client.openKfId,
      externalUserId: client.externalUserId
    });

    const attachments = params.attachments ?? [];

    await this.conversationRepo.appendMessage({
      conversationId: conversation.id,
      role: 'customer',
      content: params.content,
      attachments
    });

    if (conversation.mode === 'human_handoff') {
      const notice =
        '⚠️ 当前会话正由人工运营接待中，AI 已自动静音。如需继续测试 AI 陪跑回复，请点击上方「交还 AI」。';
      const stream = createUIMessageStream({
        execute: ({ writer }) => {
          const textId = `txt_handoff_${Date.now()}`;
          writer.write({ type: 'start' });
          writer.write({ type: 'start-step' });
          writer.write({ type: 'text-start', id: textId });
          writer.write({ type: 'text-delta', id: textId, delta: notice });
          writer.write({ type: 'text-end', id: textId });
          writer.write({ type: 'finish-step' });
          writer.write({ type: 'finish', finishReason: 'stop' });
        }
      });
      return { client, conversation, stream };
    }

    const recentMessages = await this.conversationRepo.listMessages(conversation.id, 14);
    const stream = this.getAgent().streamCustomerTurn({
      client,
      conversation,
      recentMessages,
      userMessage: params.content,
      attachments,
      abortSignal: params.abortSignal,
      onComplete: async output => {
        await this.conversationRepo.appendMessage({
          conversationId: conversation.id,
          role: 'assistant',
          content: output.replyText,
          reasoningText: output.reasoningText,
          toolTraces: output.toolTraces,
          citations: output.citations,
          modelUsed: output.modelUsed
        });
      }
    });

    return { client, conversation, stream };
  }

  // ==================== HUMAN TAKEOVER & KNOWLEDGE LOOPBACK ====================

  async sendHumanReply(
    conversationId: string,
    content: string,
    servicerUserId?: string
  ): Promise<ConversationMessage> {
    const conv = await this.conversationRepo.getConversationById(conversationId);
    if (!conv) throw new Error('会话不存在');

    if (conv.mode !== 'human_handoff') {
      await this.conversationRepo.setConversationMode(conv.id, 'human_handoff', {
        handoffReason: '运营后台主动接管',
        servicerUserId: servicerUserId ?? 'admin'
      });
    }

    const { message } = await this.conversationRepo.appendMessage({
      conversationId: conv.id,
      role: 'human_agent',
      content
    });

    if (this.wecomClient.isConfigured() && !conv.openKfId.startsWith('sim_')) {
      const hasQuota = await this.clientRepo.consumeWeComWindowQuota(conv.clientId);
      if (hasQuota) {
        await this.wecomClient.sendTextMessage({
          openKfId: conv.openKfId,
          externalUserId: conv.externalUserId,
          content
        });
      }
    }

    return message;
  }

  async releaseConversationToAi(conversationId: string): Promise<Conversation | null> {
    const conv = await this.conversationRepo.getConversationById(conversationId);
    if (!conv) return null;
    if (this.wecomClient.isConfigured() && !conv.openKfId.startsWith('sim_')) {
      await this.wecomClient.transitionServiceState({
        openKfId: conv.openKfId,
        externalUserId: conv.externalUserId,
        targetState: 1
      });
    }
    return this.conversationRepo.setConversationMode(conversationId, 'ai_active');
  }

  async promoteMessageToQaDraft(
    messageId: string,
    options: { question?: string; scopeTag: string }
  ): Promise<QaEntry> {
    const msg = await this.conversationRepo.getMessageById(messageId);
    if (!msg) throw new Error('消息不存在');

    let inferredQuestion = options.question?.trim() ?? '';
    if (!inferredQuestion) {
      const history = await this.conversationRepo.listMessages(msg.conversationId, 50);
      const idx = history.findIndex(m => m.id === messageId);
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (history[i]?.role === 'customer') {
          inferredQuestion = history[i]!.content.slice(0, 300);
          break;
        }
      }
    }

    return this.createQa({
      question: inferredQuestion || '客户常见问题',
      altQuestions: [],
      answer: msg.content,
      scopeTag: options.scopeTag,
      status: 'draft',
      sourceFeishuRef: msg.id,
      sourceLabel: '人工回复一键沉淀',
      sanitizationNotes: '来自人工坐席真实回复，请确认无客户隐私后上架'
    });
  }

  // ==================== 48H-AWARE PROACTIVE FOLLOW-UP DISPATCHER ====================

  async processDueFollowups(): Promise<{ sent: number; needWakeup: number; failed: number }> {
    const dueJobs = await this.followupRepo.listDueJobs(20);
    let sent = 0;
    let needWakeup = 0;
    let failed = 0;

    for (const job of dueJobs) {
      const client = await this.clientRepo.getById(job.clientId);
      if (!client) {
        await this.followupRepo.markJobOutcome(job.id, 'failed', {
          errorMessage: '客户档案不存在'
        });
        failed += 1;
        continue;
      }

      const isSimulator = client.openKfId.startsWith('sim_');
      const windowValid =
        isSimulator ||
        (Boolean(client.windowExpiresAt && Date.parse(client.windowExpiresAt) > Date.now()) &&
          client.windowQuotaLeft > 0);

      if (!windowValid) {
        await this.followupRepo.markJobOutcome(job.id, 'need_human_wakeup', {
          errorMessage: '客户已超过微信客服 48 小时互动窗口或 5 条额度已用尽，需人工唤醒'
        });
        await this.feishuClient.sendOpsAlert(
          `⏰【48h超窗唤醒提醒】客户「${client.nickname}」预约的陪跑跟进「${job.topic}」已到点，但已超微信客服 48 小时互动窗口。请在企微/微信轻戳激活，客户回复后 AI 将自动接力陪跑！`
        );
        needWakeup += 1;
        continue;
      }

      try {
        const text = await this.getAgent().composeProactiveFollowup({
          client,
          topic: job.topic,
          promptHint: job.promptHint
        });

        const conv = await this.conversationRepo.getOrCreateActiveConversation({
          clientId: client.id,
          openKfId: client.openKfId,
          externalUserId: client.externalUserId
        });

        if (!isSimulator && this.wecomClient.isConfigured()) {
          const consumed = await this.clientRepo.consumeWeComWindowQuota(client.id);
          if (!consumed) {
            await this.followupRepo.markJobOutcome(job.id, 'need_human_wakeup', {
              errorMessage: '48h 窗口额度不足'
            });
            needWakeup += 1;
            continue;
          }
          const sendRes = await this.wecomClient.sendTextMessage({
            openKfId: client.openKfId,
            externalUserId: client.externalUserId,
            content: text
          });
          if (!sendRes.ok) {
            await this.followupRepo.markJobOutcome(job.id, 'failed', {
              errorMessage: sendRes.error ?? '微信客服发送失败'
            });
            failed += 1;
            continue;
          }
        }

        await this.conversationRepo.appendMessage({
          conversationId: conv.id,
          role: 'assistant',
          content: text,
          modelUsed: 'proactive-followup'
        });

        await this.followupRepo.markJobOutcome(job.id, 'sent', { sentMessage: text });
        sent += 1;
      } catch (err) {
        await this.followupRepo.markJobOutcome(job.id, 'failed', {
          errorMessage: err instanceof Error ? err.message : '主动跟进发送异常'
        });
        failed += 1;
      }
    }

    return { sent, needWakeup, failed };
  }
}
