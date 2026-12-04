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
  type BackgroundTaskSummary,
  type Client,
  type ClientTier,
  type Conversation,
  type ConversationMessage,
  type CreateManualDocInput,
  type CreateQaInput,
  type DocReclassifyEligibleSummary,
  type DocReclassifyStatus,
  type FailedDocClassification,
  type FeishuBulkDocSyncStatus,
  type FeishuChatBackfillInput,
  type FeishuChatBackfillStatus,
  type FeishuChatGroupItem,
  type FeishuDiscoverableDoc,
  type IngestQaTranscriptInput,
  type KnowledgeDoc,
  type MessageAttachment,
  type MessageDelivery,
  type QaAutopilotConfig,
  type QaCurationEvent,
  type QaCurationRunResult,
  type QaCurationSourceKind,
  type QaEntry,
  type QaSnapshot,
  type QaSourceEvidence,
  type ReembedDocsResult,
  type UpdateKnowledgeDocInput,
  type UpdateQaAutopilotConfigInput,
  type UpdateQaInput
} from '@companion/protocol';
import type { AgentTurnOutput, CompanionAgent, HandoffNotifier } from '../ai/companion-agent.js';
import {
  ConversationCompactor,
  type CompactionOutcome
} from '../ai/conversation-compactor.js';
import {
  classifyDocsIntoFolders,
  isDocClassifierLlmConfigured,
  type DocClassificationInput
} from '../ai/doc-folder-classifier.js';
import {
  embedDocumentChunks,
  prefetchDocumentMedia
} from '../ai/doc-multimodal-embedder.js';
import type { EmbeddingAndRerankClient } from '../ai/embedding-rerank.js';
import { ActiveTurnRegistry } from '../ai/turn-steering.js';
import type {
  DiscoveredFeishuDocItem,
  FeishuSyncClient,
  FetchedFeishuChatMessage
} from '../channels/feishu-sync-client.js';
import {
  computeAnchoredExpiresAt,
  formatLlmUpstreamError,
  isNonSplittableUpstreamOutage,
  isTimestampExpired,
  parseTranscriptToMessages,
  splitMessagesIntoDocumentBatches,
  type ExtractedQaCandidate,
  type QaDistiller,
  type SourceChatMessage
} from '../channels/qa-distiller.js';
import type { WeComMessageDebouncer } from '../channels/wecom-debouncer.js';
import {
  describeWeComFailType,
  splitWeComTextByUtf8Bytes,
  type WeComCallbackEvent,
  type WeComKfClient,
  type WeComSyncedMessage
} from '../channels/wecom-kf-client.js';
import {
  BackgroundTaskManager,
  type BackgroundTaskHandle
} from './background-task-manager.js';
import type { MediaStore } from './media-store.js';

interface QaIngestCheckpoint {
  version: 1;
  input: IngestQaTranscriptInput;
  visualDescByUrl: Record<string, string>;
  attemptedImageUrls: string[];
  failedImageUrls: string[];
  completedBatchIndices: number[];
  failedBatches: Array<{ index: number; error: string }>;
  totalBatches: number;
}

interface DocsReembedCheckpoint {
  version: 1;
  targetDocIds: string[];
  completedDocIds: string[];
  failedDocIds: string[];
}

export interface ProcessTurnResult {
  client: Client;
  conversation: Conversation;
  customerMessage: ConversationMessage;
  assistantMessage: ConversationMessage | null;
  agentOutput: AgentTurnOutput | null;
  skippedReason?: string;
}

const AUTO_SYNC_ALL_DOCS_KEY = 'feishu:auto_sync_all_docs';
const FEISHU_DISCOVER_CACHE_KEY = 'feishu:discover_docs_cache';
const FEISHU_DISCOVER_CACHE_TTL_MS = 5 * 60 * 1000;
const QA_AUTOPILOT_CONFIG_KEY = 'system:qa_autopilot_config';
const DOC_CLASSIFY_FAILED_KEY = 'knowledge:doc_classify_failed';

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
    sanitizationNotes: entry.sanitizationNotes,
    sourceOccurredAt: entry.sourceOccurredAt,
    sourceEvidence: entry.sourceEvidence
  };
}

function pickNewerIso(a: string | null | undefined, b: string | null | undefined): string | null {
  const msA = a ? Date.parse(a) : NaN;
  const msB = b ? Date.parse(b) : NaN;
  if (Number.isFinite(msA) && Number.isFinite(msB)) {
    return msB >= msA ? new Date(msB).toISOString() : new Date(msA).toISOString();
  }
  if (Number.isFinite(msB)) return new Date(msB).toISOString();
  if (Number.isFinite(msA)) return new Date(msA).toISOString();
  return null;
}

function mergeSourceEvidence(
  existing: QaSourceEvidence[],
  incoming: QaSourceEvidence[]
): QaSourceEvidence[] {
  const seen = new Set<string>();
  const combined: QaSourceEvidence[] = [];
  for (const item of [...existing, ...incoming]) {
    if (!item.content.trim()) continue;
    const key = item.messageId
      ? `id:${item.messageId}`
      : `txt:${item.sentAt ?? ''}|${item.content.slice(0, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(item);
  }
  combined.sort((a, b) => {
    const msA = a.sentAt ? Date.parse(a.sentAt) : 0;
    const msB = b.sentAt ? Date.parse(b.sentAt) : 0;
    return (Number.isFinite(msA) ? msA : 0) - (Number.isFinite(msB) ? msB : 0);
  });
  return combined.slice(-12);
}

function sanitizeMediaIdSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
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

export const PUBLIC_WEB_OPEN_KF_ID = 'web_public';

function isWeComKfChannel(openKfId: string | null | undefined): boolean {
  if (!openKfId) return false;
  return !openKfId.startsWith('sim_') && !openKfId.startsWith('web_');
}

export class CompanionOrchestrator implements HandoffNotifier {
  private debouncer: WeComMessageDebouncer | null = null;
  private readonly activeTurns = new ActiveTurnRegistry();
  private discoverCacheMemory: { cachedAt: string; docs: DiscoveredFeishuDocItem[] } | null = null;
  private discoverInFlight: Promise<{ cachedAt: string; docs: DiscoveredFeishuDocItem[] }> | null =
    null;
  private bulkSyncStatus: FeishuBulkDocSyncStatus = {
    running: false,
    mode: 'all',
    phase: 'idle',
    discoveredCount: 0,
    fetchedCount: 0,
    skippedCount: 0,
    fetchFailedCount: 0,
    mediaTotalCount: 0,
    mediaDownloadedCount: 0,
    mediaCachedCount: 0,
    mediaSkippedOverLimitCount: 0,
    mediaFailedCount: 0,
    embedTotalDocs: 0,
    embedSkippedArchivedCount: 0,
    embeddedDocsCount: 0,
    embeddedChunksCount: 0,
    multimodalChunksCount: 0,
    embeddedImagesCount: 0,
    embeddedVideosCount: 0,
    embedFailedCount: 0,
    multimodalEnabled: false,
    syncedCount: 0,
    failedCount: 0,
    classifyTotalDocs: 0,
    classifyProcessedCount: 0,
    classifiedCount: 0,
    archivedCount: 0,
    classificationFailedCount: 0,
    failedDocs: [],
    currentTitle: '',
    lastFinishedAt: null,
    lastError: '',
    autoSyncAllDocsEnabled: false,
    autoClassifyEnabled: true,
    defaultScopeTag: 'general',
    defaultFolderId: null,
    defaultTags: []
  };
  private reclassifyStatus: DocReclassifyStatus = {
    running: false,
    mode: 'all_auto',
    phase: 'idle',
    totalCount: 0,
    processedCount: 0,
    classifiedCount: 0,
    movedCount: 0,
    keptCount: 0,
    archivedCount: 0,
    restoredCount: 0,
    skippedProtectedCount: 0,
    failedCount: 0,
    failedDocs: [],
    includeAutoArchived: false,
    currentTitle: '',
    lastFinishedAt: null,
    lastError: '',
    eligible: {
      eligibleActiveCount: 0,
      eligibleAutoArchivedCount: 0,
      skippedManualImportCount: 0,
      skippedManuallyModifiedCount: 0,
      failedCount: 0,
      hasTargetFolders: false,
      llmConfigured: false
    }
  };
  private chatBackfillAbort = false;
  private chatBackfillStatus: FeishuChatBackfillStatus = {
    running: false,
    sourceId: null,
    sourceName: '',
    mode: 'since_date',
    sinceDate: null,
    phase: 'idle',
    fetchedMessages: 0,
    totalBatches: 0,
    processedBatches: 0,
    added: 0,
    updated: 0,
    superseded: 0,
    drafted: 0,
    ignored: 0,
    notifiedFeishu: false,
    startedAt: null,
    finishedAt: null,
    lastError: '',
    summary: ''
  };

  private readonly compactor: ConversationCompactor;
  private readonly taskManager: BackgroundTaskManager;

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
    private readonly getDefaultOpenKfId: () => string,
    private readonly mediaStore?: MediaStore,
    taskManager?: BackgroundTaskManager
  ) {
    this.taskManager = taskManager ?? new BackgroundTaskManager();
    this.compactor = new ConversationCompactor(this.conversationRepo, () =>
      this.qaDistiller.getLlmConfig()
    );
  }

  getTaskManager(): BackgroundTaskManager {
    return this.taskManager;
  }

  async compactConversation(
    conversationId: string,
    options?: { force?: boolean }
  ): Promise<CompactionOutcome> {
    return this.compactor.compactConversation(conversationId, options);
  }

  /**
   * Downloads image/video attachments referenced in Feishu group chat messages, stores them
   * locally in MediaStore, and uses the multimodal LLM to extract actionable rules/notices/steps
   * from screenshots & screen-recording videos so autonomous Q&A sees visual context + keeps
   * original visual provenance in `sourceEvidence`.
   */
  private async enrichFeishuChatMediaMessages(
    messages: FetchedFeishuChatMessage[],
    chatMeta: { chatId?: string; chatName?: string } = {},
    maxMediaDownloads = 20
  ): Promise<SourceChatMessage[]> {
    const out: SourceChatMessage[] = [];
    let downloadedCount = 0;

    for (const msg of messages) {
      const refs = msg.mediaRefs ?? [];
      if (!this.mediaStore || refs.length === 0 || downloadedCount >= maxMediaDownloads) {
        out.push({
          messageId: msg.messageId,
          senderName: msg.senderName,
          sentAt: msg.sentAt,
          content: msg.content,
          chatId: chatMeta.chatId,
          chatName: chatMeta.chatName
        });
        continue;
      }

      const attachments: MessageAttachment[] = [];
      for (const ref of refs.slice(0, 3)) {
        if (downloadedCount >= maxMediaDownloads) break;
        const cacheId = `fs_im_${sanitizeMediaIdSegment(msg.messageId.slice(-18))}_${sanitizeMediaIdSegment(ref.fileKey.slice(-24))}`;
        try {
          let entry = await this.mediaStore.getById(cacheId);
          if (!entry) {
            const downloaded = await this.feishuClient.downloadChatMessageResource({
              messageId: msg.messageId,
              fileKey: ref.fileKey,
              resourceType: ref.resourceType
            });
            entry = await this.mediaStore.saveBuffer({
              buffer: downloaded.buffer,
              mediaType: downloaded.contentType,
              filename: ref.filename || downloaded.filename,
              fixedId: cacheId
            });
            downloadedCount += 1;
          }
          attachments.push(this.mediaStore.toAttachment(entry));
        } catch {
          // Non-fatal: keep text content if a single Feishu resource expired or lacks scope
        }
      }

      let content = msg.content;
      if (attachments.length > 0 && this.qaDistiller.isLlmConfigured()) {
        const visualSummary = await this.qaDistiller
          .analyzeMediaForChatMessage(this.mediaStore, attachments, msg.content)
          .catch(() => '');
        if (visualSummary.trim()) {
          content = content.trim()
            ? `${content.trim()}\n[群图片/视频识别内容] ${visualSummary.trim()}`
            : `[群图片/视频识别内容] ${visualSummary.trim()}`;
        }
      }

      out.push({
        messageId: msg.messageId,
        senderName: msg.senderName,
        sentAt: msg.sentAt,
        content,
        chatId: chatMeta.chatId,
        chatName: chatMeta.chatName,
        attachments
      });
    }

    return out;
  }

  private async downloadWeComSyncedMedia(item: WeComSyncedMessage): Promise<MessageAttachment[]> {
    if (!this.mediaStore) return [];
    const mediaId =
      item.msgtype === 'image'
        ? item.image?.media_id?.trim()
        : item.msgtype === 'video'
          ? item.video?.media_id?.trim()
          : '';
    if (!mediaId) return [];

    const cacheId = `wc_${sanitizeMediaIdSegment(item.msgid.slice(-32))}`;
    try {
      let entry = await this.mediaStore.getById(cacheId);
      if (!entry) {
        const downloaded = await this.wecomClient.downloadMedia(mediaId);
        entry = await this.mediaStore.saveBuffer({
          buffer: downloaded.buffer,
          mediaType: downloaded.contentType,
          filename: downloaded.filename,
          fixedId: cacheId
        });
      }
      return [this.mediaStore.toAttachment(entry)];
    } catch {
      return [];
    }
  }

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
    // Note: Do NOT call WeCom `kf/service_state/trans` (-> 3 human servicer) here mid-turn!
    // WeCom rejects `kf/send_msg` with errcode 95018 once service_state becomes 3, which would
    // block the AI's own handoff farewell reply. The state transition is deferred until right
    // after `deliverWeComTextChunks` finishes in `processCustomerMessageBatch`.
    const urgencyBadge = params.urgency === 'high' ? '🚨【紧急转人工】' : '🔔【学员转人工提醒】';
    const lines = [
      `${urgencyBadge} ${params.client.nickname}（${params.client.tier === 'agency' ? '重点/团长合作达人' : 'C 端拉新陪跑学员'}）`,
      `原因：${params.reason}`,
      `摘要：${params.summary}`
    ];
    if (params.draftReply) {
      lines.push(`建议回复草稿：${params.draftReply}`);
    }
    await this.feishuClient.sendOpsAlert(lines.join('\n'));
  }

  // ==================== KNOWLEDGE INGESTION & QA MANAGEMENT ====================

  private async embedDocChunks(chunks: Array<{ content: string }>): Promise<number[][]> {
    const { embeddings } = await embedDocumentChunks({
      chunks,
      embedder: this.embedder,
      feishuClient: this.feishuClient,
      mediaStore: this.mediaStore
    });
    return embeddings;
  }

  async ingestManualDoc(input: CreateManualDocInput): Promise<KnowledgeDoc> {
    const docToken = `manual_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const chunkSpecs = chunkMarkdownWithBreadcrumbs(input.title, input.contentMarkdown);
    const hasEmbeddedMedia = /!\[[^\]]*\]\([^)]+\)/.test(input.contentMarkdown);
    const trackTask = hasEmbeddedMedia || input.contentMarkdown.length >= 1500;
    const taskHandle = trackTask
      ? this.taskManager.createTask({
          kind: 'doc_manual_ingest',
          title: `文档入库 · ${input.title}`,
          stage: '切片与向量化',
          currentStep: `正在为 ${chunkSpecs.length} 个片段计算向量…`,
          totalItems: chunkSpecs.length,
          cancellable: false,
          meta: {
            chars: input.contentMarkdown.length,
            chunks: chunkSpecs.length,
            hasMedia: hasEmbeddedMedia,
            multimodal: this.embedder.isMultimodalEmbeddingEnabled()
          }
        })
      : null;

    try {
      taskHandle?.debug(
        'chunk',
        `切分完成：共 ${chunkSpecs.length} 个切片，全文 ${input.contentMarkdown.length} 字`,
        `multimodal=${this.embedder.isMultimodalEmbeddingEnabled() ? '开启' : '纯文本'}`
      );
      const t0 = Date.now();
      const embeddings = await this.embedDocChunks(chunkSpecs);
      taskHandle?.info(
        'embed',
        `向量计算完成（${((Date.now() - t0) / 1000).toFixed(1)}s），正在写入知识库…`
      );
      const tags = input.tags ?? [];
      const scopeTag = input.scopeTag?.trim() || tags[0] || 'general';
      const saved = await this.knowledgeRepo.upsertDocWithChunks({
        sourceId: null,
        folderId: input.folderId ?? null,
        docToken,
        docType: 'markdown',
        origin: 'manual',
        manuallyModified: true,
        title: input.title,
        url: input.url,
        scopeTag,
        tags,
        contentMarkdown: input.contentMarkdown,
        chunks: chunkSpecs.map((spec, i) => ({ ...spec, embedding: embeddings[i]! }))
      });
      taskHandle?.complete(`已入库「${saved.title}」（${chunkSpecs.length} 个切片）`);
      return saved;
    } catch (err) {
      taskHandle?.fail(err instanceof Error ? err.message : '文档入库失败');
      throw err;
    }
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
        archived: patch.archived,
        markManual: true
      });
    }

    const nextTitle = patch.title?.trim() || existing.title;
    const nextMarkdown = patch.contentMarkdown!;
    const nextTags = patch.tags !== undefined ? patch.tags : existing.tags;
    const nextFolderId = patch.folderId !== undefined ? patch.folderId : existing.folderId;
    const nextScope = patch.tags !== undefined ? (nextTags[0] ?? 'general') : existing.scopeTag;
    const chunkSpecs = chunkMarkdownWithBreadcrumbs(nextTitle, nextMarkdown);
    const embeddings = await this.embedDocChunks(chunkSpecs);

    return this.knowledgeRepo.upsertDocWithChunks({
      sourceId: existing.sourceId,
      folderId: nextFolderId,
      docToken: existing.docToken,
      docType: existing.docType,
      origin: existing.origin,
      manuallyModified: true,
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
    curation?: QaCurationRunResult;
    error?: string;
  }> {
    const source = await this.knowledgeRepo.getSourceById(sourceId);
    if (!source) throw new Error('知识数据源不存在');

    try {
      if (source.sourceType === 'feishu_chat') {
        const nextSince =
          source.syncCursor && Number.isFinite(Date.parse(source.syncCursor))
            ? new Date(Date.parse(source.syncCursor) + 1000).toISOString()
            : source.syncCursor;
        const messages = await this.feishuClient.listGroupChatMessagesPaginated({
          chatId: source.externalRef,
          sinceIso: nextSince,
          maxMessages: 200
        });
        const enrichedMessages =
          messages.length > 0
            ? await this.enrichFeishuChatMediaMessages(
                messages,
                { chatId: source.externalRef, chatName: source.name },
                20
              )
            : [];
        const tags = (await this.knowledgeRepo.listTags()).map(t => t.name);
        const candidates =
          enrichedMessages.length > 0
            ? await this.qaDistiller.extractCandidatesFromTranscript({
                messages: enrichedMessages,
                transcript: this.qaDistiller.formatFeishuMessages(enrichedMessages, 120),
                defaultScopeTag: source.scopeTag || '通用',
                availableTags: tags,
                sourceLabel: `飞书群 · ${source.name}`
              })
            : [];
        const curation = await this.curateCandidates({
          candidates,
          sourceKind: 'feishu_chat',
          sourceLabel: `飞书群 · ${source.name}`,
          sourceRef: source.externalRef
        });
        const latestSent = messages[messages.length - 1]?.sentAt ?? source.syncCursor;
        await this.knowledgeRepo.updateSourceSyncState(source.id, {
          syncCursor: latestSent,
          lastError: '',
          touchSynced: true
        });
        return {
          syncedDocs: 0,
          draftedQas: curation.drafted,
          curation
        };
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
        const embeddings = await this.embedDocChunks(specs);
        const savedDoc = await this.knowledgeRepo.upsertDocWithChunks({
          sourceId: source.id,
          folderId: defaultFolderId,
          docToken: fetched.docToken,
          docType: fetched.docType,
          origin: 'feishu_sync',
          manuallyModified: Boolean(source.folderId),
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
        await this.reconcileDocConflictsIfEnabled(savedDoc).catch(() => {});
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
          const embeddings = await this.embedDocChunks(specs);
          const savedDoc = await this.knowledgeRepo.upsertDocWithChunks({
            sourceId: source.id,
            folderId: defaultFolderId,
            docToken: fetched.docToken,
            docType: fetched.docType,
            origin: 'feishu_sync',
            manuallyModified: Boolean(source.folderId),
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
          await this.reconcileDocConflictsIfEnabled(savedDoc).catch(() => {});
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
    this.bulkSyncStatus.autoClassifyEnabled = saved.autoClassify;
    this.bulkSyncStatus.defaultScopeTag = saved.scopeTag;
    this.bulkSyncStatus.defaultFolderId = saved.folderId;
    this.bulkSyncStatus.defaultTags = saved.tags;
    this.bulkSyncStatus.multimodalEnabled = this.embedder.isMultimodalEmbeddingEnabled();
    return { ...this.bulkSyncStatus };
  }

  private async readDiscoverCache(): Promise<{
    cachedAt: string;
    docs: DiscoveredFeishuDocItem[];
  } | null> {
    if (this.discoverCacheMemory) return this.discoverCacheMemory;
    const raw = await this.followupRepo.getCursor(FEISHU_DISCOVER_CACHE_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as {
        cachedAt?: string;
        docs?: DiscoveredFeishuDocItem[];
      };
      if (typeof parsed.cachedAt === 'string' && Array.isArray(parsed.docs)) {
        this.discoverCacheMemory = { cachedAt: parsed.cachedAt, docs: parsed.docs };
        return this.discoverCacheMemory;
      }
    } catch {
      // Ignore corrupt cache payload
    }
    return null;
  }

  private async writeDiscoverCache(
    docs: DiscoveredFeishuDocItem[]
  ): Promise<{ cachedAt: string; docs: DiscoveredFeishuDocItem[] }> {
    const entry = { cachedAt: new Date().toISOString(), docs };
    this.discoverCacheMemory = entry;
    await this.followupRepo
      .setCursor(FEISHU_DISCOVER_CACHE_KEY, JSON.stringify(entry))
      .catch(() => {});
    return entry;
  }

  async clearFeishuDiscoverCache(): Promise<void> {
    this.discoverCacheMemory = null;
    await this.followupRepo.setCursor(FEISHU_DISCOVER_CACHE_KEY, '').catch(() => {});
  }

  private refreshDiscoverCache(
    limit = 300
  ): Promise<{ cachedAt: string; docs: DiscoveredFeishuDocItem[] }> {
    if (this.discoverInFlight) return this.discoverInFlight;
    const task = (async () => {
      const discovered = await this.feishuClient.discoverAllAccessibleDocs(limit);
      return this.writeDiscoverCache(discovered);
    })();
    this.discoverInFlight = task;
    task.finally(() => {
      if (this.discoverInFlight === task) {
        this.discoverInFlight = null;
      }
    });
    return task;
  }

  async discoverFeishuDocs(options?: {
    limit?: number;
    refresh?: boolean;
  }): Promise<{
    docs: FeishuDiscoverableDoc[];
    cachedAt: string | null;
    fromCache: boolean;
    refreshing: boolean;
  }> {
    const limit = options?.limit ?? 300;
    const forceRefresh = Boolean(options?.refresh);

    const enrichWithLocalState = async (
      items: DiscoveredFeishuDocItem[]
    ): Promise<FeishuDiscoverableDoc[]> => {
      const existingDocs = await this.knowledgeRepo.listDocs({ limit: 5000 });
      const existingByToken = new Map(existingDocs.map(d => [d.docToken, d]));
      return items.slice(0, limit).map(item => {
        const local = existingByToken.get(item.docToken);
        return {
          docToken: item.docToken,
          docRef: item.docRef,
          docType: item.docType,
          title: item.title,
          url: item.url,
          remoteUpdatedAt: item.remoteUpdatedAt,
          folderPath: item.folderPath ?? [],
          alreadySynced: Boolean(local),
          archived: Boolean(local?.archived)
        };
      });
    };

    if (!forceRefresh) {
      const cached = await this.readDiscoverCache();
      if (cached && cached.docs.length > 0) {
        const ageMs = Date.now() - Date.parse(cached.cachedAt);
        const isStale = !Number.isFinite(ageMs) || ageMs > FEISHU_DISCOVER_CACHE_TTL_MS;
        if (isStale && !this.discoverInFlight) {
          void this.refreshDiscoverCache(limit).catch(() => {});
        }
        return {
          docs: await enrichWithLocalState(cached.docs),
          cachedAt: cached.cachedAt,
          fromCache: true,
          refreshing: Boolean(this.discoverInFlight)
        };
      }
    }

    const fresh = await this.refreshDiscoverCache(limit);
    return {
      docs: await enrichWithLocalState(fresh.docs),
      cachedAt: fresh.cachedAt,
      fromCache: false,
      refreshing: false
    };
  }

  async setAutoSyncAllDocsConfig(
    enabled: boolean,
    options?: { scopeTag?: string; folderId?: string | null; tags?: string[]; autoClassify?: boolean }
  ): Promise<FeishuBulkDocSyncStatus> {
    const prev = await this.readAutoSyncAllConfig();
    const tags = options?.tags !== undefined ? options.tags : prev.tags;
    const folderId = options?.folderId !== undefined ? options.folderId : prev.folderId;
    const autoClassify =
      options?.autoClassify !== undefined ? options.autoClassify : prev.autoClassify;
    const cleanScope = options?.scopeTag?.trim() || tags[0] || prev.scopeTag || 'general';
    await this.followupRepo.setCursor(
      AUTO_SYNC_ALL_DOCS_KEY,
      JSON.stringify({ enabled, scopeTag: cleanScope, folderId, tags, autoClassify })
    );
    this.bulkSyncStatus.autoSyncAllDocsEnabled = enabled;
    this.bulkSyncStatus.autoClassifyEnabled = autoClassify;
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
    autoClassify: boolean;
  }> {
    const raw = await this.followupRepo.getCursor(AUTO_SYNC_ALL_DOCS_KEY);
    if (!raw) {
      return { enabled: false, scopeTag: 'general', folderId: null, tags: [], autoClassify: true };
    }
    try {
      const parsed = JSON.parse(raw) as {
        enabled?: boolean;
        scopeTag?: string;
        folderId?: string | null;
        tags?: string[];
        autoClassify?: boolean;
      };
      return {
        enabled: Boolean(parsed.enabled),
        scopeTag: parsed.scopeTag?.trim() || 'general',
        folderId: parsed.folderId ?? null,
        tags: Array.isArray(parsed.tags) ? parsed.tags : [],
        autoClassify: parsed.autoClassify !== undefined ? Boolean(parsed.autoClassify) : true
      };
    } catch {
      return { enabled: false, scopeTag: 'general', folderId: null, tags: [], autoClassify: true };
    }
  }

  startBulkFeishuDocSync(options?: {
    mode?: 'all' | 'selected';
    docRefs?: string[];
    scopeTag?: string;
    folderId?: string | null;
    tags?: string[];
    force?: boolean;
    autoClassify?: boolean;
  }): FeishuBulkDocSyncStatus {
    if (this.bulkSyncStatus.running) {
      return { ...this.bulkSyncStatus };
    }
    if (this.reclassifyStatus.running) {
      throw new Error('存量自动文档再识别正在进行中，请等待完成后再拉取飞书文档');
    }

    const mode: 'all' | 'selected' = options?.mode === 'selected' ? 'selected' : 'all';
    const rawRefs = Array.isArray(options?.docRefs) ? options.docRefs : [];
    const dedupedRefs: string[] = [];
    const seenRefs = new Set<string>();
    for (const raw of rawRefs) {
      const clean = raw.trim();
      if (!clean || seenRefs.has(clean)) continue;
      seenRefs.add(clean);
      dedupedRefs.push(clean);
    }

    if (mode === 'selected' && dedupedRefs.length === 0) {
      throw new Error('请至少勾选或输入一篇要拉取的飞书文档');
    }

    const tags = options?.tags ?? this.bulkSyncStatus.defaultTags ?? [];
    const folderId =
      options?.folderId !== undefined ? options.folderId : this.bulkSyncStatus.defaultFolderId;
    const scopeTag =
      options?.scopeTag?.trim() || tags[0] || this.bulkSyncStatus.defaultScopeTag || 'general';
    const force = Boolean(options?.force);
    const autoClassify =
      options?.autoClassify !== undefined
        ? Boolean(options.autoClassify)
        : this.bulkSyncStatus.autoClassifyEnabled;

    this.bulkSyncStatus = {
      ...this.bulkSyncStatus,
      running: true,
      mode,
      phase: mode === 'selected' ? 'fetching' : 'discovering',
      discoveredCount: mode === 'selected' ? dedupedRefs.length : 0,
      fetchedCount: 0,
      skippedCount: 0,
      fetchFailedCount: 0,
      mediaTotalCount: 0,
      mediaDownloadedCount: 0,
      mediaCachedCount: 0,
      mediaSkippedOverLimitCount: 0,
      mediaFailedCount: 0,
      embedTotalDocs: 0,
      embedSkippedArchivedCount: 0,
      embeddedDocsCount: 0,
      embeddedChunksCount: 0,
      multimodalChunksCount: 0,
      embeddedImagesCount: 0,
      embeddedVideosCount: 0,
      embedFailedCount: 0,
      multimodalEnabled: this.embedder.isMultimodalEmbeddingEnabled(),
      syncedCount: 0,
      failedCount: 0,
      classifyTotalDocs: 0,
      classifyProcessedCount: 0,
      classifiedCount: 0,
      archivedCount: 0,
      classificationFailedCount: 0,
      failedDocs: [],
      currentTitle:
        mode === 'selected'
          ? `准备拉取指定的 ${dedupedRefs.length} 篇飞书文档与媒体素材…`
          : '正在扫描飞书全部 Wiki 知识库与云盘目录…',
      lastError: '',
      autoClassifyEnabled: autoClassify,
      defaultScopeTag: scopeTag,
      defaultFolderId: folderId ?? null,
      defaultTags: tags
    };

    const taskHandle = this.taskManager.createTask({
      kind: 'feishu_doc_sync',
      title:
        mode === 'selected'
          ? `飞书指定文档同步（${dedupedRefs.length} 篇）`
          : '飞书知识库全量同步',
      stage: '扫描目录',
      currentStep: this.bulkSyncStatus.currentTitle,
      totalItems: mode === 'selected' ? dedupedRefs.length : 0,
      cancellable: true,
      meta: {
        mode,
        force,
        autoClassify,
        multimodal: this.embedder.isMultimodalEmbeddingEnabled()
      }
    });

    void this.runBulkFeishuDocSyncWorker({
      mode,
      docRefs: dedupedRefs,
      scopeTag,
      rootFolderId: folderId ?? null,
      defaultTags: tags,
      force,
      autoClassify,
      taskHandle
    });
    return { ...this.bulkSyncStatus };
  }

  private async runBulkFeishuDocSyncWorker(params: {
    mode: 'all' | 'selected';
    docRefs: string[];
    scopeTag: string;
    rootFolderId: string | null;
    defaultTags: string[];
    force: boolean;
    autoClassify: boolean;
    taskHandle: BackgroundTaskHandle;
  }): Promise<void> {
    const { mode, docRefs, scopeTag, rootFolderId, defaultTags, force, autoClassify, taskHandle } =
      params;
    try {
      const existingDocs = await this.knowledgeRepo.listDocs({ limit: 5000 });
      const existingByToken = new Map(existingDocs.map(d => [d.docToken, d]));

      // ==================== STEP 1: DISCOVER + FETCH DOCS & MEDIA ====================
      type TargetDocItem = {
        docToken: string;
        docRef: string;
        docType: string;
        title: string;
        url: string;
        remoteUpdatedAt: string | null;
        folderPath: string[];
      };

      let targets: TargetDocItem[] = [];

      if (mode === 'all') {
        const discovered = await this.feishuClient.discoverAllAccessibleDocs(300);
        if (discovered.length > 0) {
          void this.writeDiscoverCache(discovered).catch(() => {});
        }
        targets = discovered;
      } else {
        const parseRefMeta = (rawRef: string): { docToken: string; docType: string; url: string } => {
          const clean = rawRef.trim();
          const m = clean.match(/^https?:\/\/[^/\s]+\/(docx|wiki|docs|sheets)\/([A-Za-z0-9_-]+)/i);
          if (m?.[1] && m[2]) {
            return {
              docType: m[1].toLowerCase() === 'docs' ? 'doc' : m[1].toLowerCase(),
              docToken: m[2],
              url: clean.split('#')[0] ?? clean
            };
          }
          return { docType: 'docx', docToken: clean, url: '' };
        };

        const seenToken = new Set<string>();
        for (const rawRef of docRefs) {
          const parsed = parseRefMeta(rawRef);
          if (!parsed.docToken || seenToken.has(parsed.docToken)) continue;
          seenToken.add(parsed.docToken);
          const prev = existingByToken.get(parsed.docToken);
          targets.push({
            docToken: parsed.docToken,
            docRef: rawRef,
            docType: parsed.docType,
            title: prev?.title || `飞书文档 ${parsed.docToken.slice(0, 10)}`,
            url: parsed.url || prev?.url || '',
            remoteUpdatedAt: null,
            folderPath: []
          });
        }
      }

      this.bulkSyncStatus.discoveredCount = targets.length;
      this.bulkSyncStatus.phase = 'fetching';
      taskHandle.setProgress({
        stage: '拉取正文',
        currentStep: `共发现 ${targets.length} 篇飞书文档，开始拉取正文…`,
        completedItems: 0,
        totalItems: targets.length,
        progress: targets.length > 0 ? 5 : 100,
        meta: { discovered: targets.length }
      });
      taskHandle.info('discover', `扫描完成，待处理飞书文档 ${targets.length} 篇`);

      if (targets.length === 0) {
        this.bulkSyncStatus.running = false;
        this.bulkSyncStatus.phase = 'completed';
        this.bulkSyncStatus.currentTitle = '';
        this.bulkSyncStatus.lastFinishedAt = new Date().toISOString();
        this.bulkSyncStatus.lastError =
          mode === 'selected'
            ? '未解析到有效的飞书文档链接或 Token'
            : '未发现可读取的飞书文档，请先点击「飞书扫码授权」开通文档与知识库读取权限';
        taskHandle.complete(this.bulkSyncStatus.lastError);
        return;
      }

      const uncategorizedFolderId = await this.knowledgeRepo.ensureUncategorizedFolder();
      // Newly discovered docs initially target 「未分类」 (unless caller explicitly pinned a rootFolderId),
      // then Step 2 classifies business docs & archives useless docs BEFORE Step 3 downloads media & embeds!
      const defaultTargetFolderId = rootFolderId ?? uncategorizedFolderId;

      const discoveredTokenSet = new Set<string>();
      const feishuPathByToken = new Map<string, string[]>();

      type FetchedCandidate = {
        item: TargetDocItem;
        prev: KnowledgeDoc | null;
        title: string;
        docToken: string;
        docType: string;
        url: string;
        revisionId: string | null;
        remoteUpdatedAt: string | null;
        contentMarkdown: string;
        shouldArchive: boolean;
        classifiedFolderId: string | null;
        classificationReason: string;
        touchAutoClassified: boolean;
        classificationError: string;
      };

      const fetchedBatch: FetchedCandidate[] = [];
      const fetchedByToken = new Map<string, FetchedCandidate>();

      // ==================== STEP 1: FETCH DOC MARKDOWN ====================
      for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
        if (taskHandle.isCancelled()) {
          this.bulkSyncStatus.running = false;
          this.bulkSyncStatus.phase = 'completed';
          this.bulkSyncStatus.currentTitle = '';
          this.bulkSyncStatus.lastFinishedAt = new Date().toISOString();
          taskHandle.markCancelled(
            `已在拉取阶段中止（已拉取 ${this.bulkSyncStatus.fetchedCount}/${targets.length} 篇）`
          );
          return;
        }
        const item = targets[tIdx]!;
        discoveredTokenSet.add(item.docToken);
        if (item.folderPath?.length) {
          feishuPathByToken.set(item.docToken, item.folderPath);
        }

        this.bulkSyncStatus.currentTitle = item.title;
        taskHandle.setProgress({
          stage: '拉取正文',
          currentStep: `正在拉取 (${tIdx + 1}/${targets.length})：${item.title}`,
          completedItems: tIdx,
          totalItems: targets.length,
          progress: 5 + Math.round(((tIdx + 1) / Math.max(1, targets.length)) * 35)
        });
        const prev =
          existingByToken.get(item.docToken) ??
          (await this.knowledgeRepo.getDocByToken(item.docToken));

        // INVARIANT: In full sync mode, archived docs are ALWAYS skipped automatically.
        // In explicit selected mode, allow pulling an archived doc only when `force` is enabled.
        if (prev?.archived && (mode === 'all' || !force)) {
          this.bulkSyncStatus.skippedCount += 1;
          taskHandle.debug('fetch', `跳过已归档文档：${item.title}`);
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
          taskHandle.debug('fetch', `未变更跳过：${item.title}`);
          continue;
        }

        const fetchStarted = Date.now();
        try {
          const fetched = await this.feishuClient.fetchSingleDoc(item.docRef);
          const resolvedTitle =
            mode === 'selected'
              ? fetched.title || item.title
              : item.title || fetched.title;
          const resolvedToken = item.docToken || fetched.docToken;
          discoveredTokenSet.add(resolvedToken);
          this.bulkSyncStatus.currentTitle = resolvedTitle;

          const candidate: FetchedCandidate = {
            item,
            prev: prev ?? null,
            title: resolvedTitle,
            docToken: resolvedToken,
            docType: item.docType || fetched.docType,
            url: item.url || fetched.url,
            revisionId: fetched.revisionId,
            remoteUpdatedAt: item.remoteUpdatedAt ?? fetched.remoteUpdatedAt,
            contentMarkdown: fetched.contentMarkdown,
            shouldArchive: false,
            classifiedFolderId: null,
            classificationReason: '',
            touchAutoClassified: false,
            classificationError: ''
          };
          fetchedBatch.push(candidate);
          fetchedByToken.set(resolvedToken, candidate);
          this.bulkSyncStatus.fetchedCount += 1;
          taskHandle.debug(
            'fetch',
            `已拉取 (${tIdx + 1}/${targets.length})「${resolvedTitle}」（${fetched.contentMarkdown.length} 字，${((Date.now() - fetchStarted) / 1000).toFixed(1)}s）`
          );
        } catch (err) {
          this.bulkSyncStatus.fetchFailedCount += 1;
          this.bulkSyncStatus.failedCount += 1;
          const errMsg = err instanceof Error ? err.message : '拉取失败';
          taskHandle.error('fetch', `拉取失败「${item.title}」：${errMsg}`);
          if (!this.bulkSyncStatus.lastError) {
            this.bulkSyncStatus.lastError = `${item.title}: ${errMsg}`;
          }
        }
      }

      // ==================== STEP 2: LLM FOLDER CLASSIFICATION & ARCHIVING ====================
      // Classify and archive useless/non-business docs BEFORE downloading media or calling Embedding APIs
      // so archived docs never waste multimodal embedding tokens or video bandwidth.
      // INVARIANT: Docs already placed in a specific non-uncategorized folder (or manually modified) are NEVER moved/archived.
      let ranClassification = false;
      const succeededIds = new Set<string>();
      const newlyFailed: FailedDocClassification[] = [];

      if (autoClassify && !rootFolderId) {
        const [currentFolders, currentTags] = await Promise.all([
          this.knowledgeRepo.listFolders(),
          this.knowledgeRepo.listTags()
        ]);
        const hasTargetFolders = currentFolders.some(
          f => f.id !== uncategorizedFolderId && !(f.parentId === null && f.name.trim() === '未分类')
        );

        if (hasTargetFolders) {
          const classificationInputs: DocClassificationInput[] = [];
          const pendingKeyToCandidate = new Map<string, FetchedCandidate>();
          const existingCandidateById = new Map<string, KnowledgeDoc>();

          // 2a. Newly fetched candidates eligible for auto-classification
          for (const candidate of fetchedBatch) {
            const isProtected =
              Boolean(candidate.prev?.manuallyModified) ||
              (candidate.prev != null &&
                candidate.prev.folderId !== null &&
                candidate.prev.folderId !== uncategorizedFolderId);
            if (isProtected) continue;

            const key = `pending:${candidate.docToken}`;
            pendingKeyToCandidate.set(key, candidate);
            classificationInputs.push({
              id: key,
              title: candidate.title,
              contentMarkdown: candidate.contentMarkdown,
              feishuPath: feishuPathByToken.get(candidate.docToken)
            });
          }

          // 2b. In full-sync mode, also pick up existing active unclassified docs skipped in Step 1
          if (mode === 'all') {
            const activeDocs = await this.knowledgeRepo.listDocs({ archived: false, limit: 5000 });
            for (const doc of activeDocs) {
              if (
                doc.origin !== 'feishu_sync' ||
                doc.manuallyModified ||
                (doc.folderId !== null && doc.folderId !== uncategorizedFolderId) ||
                fetchedByToken.has(doc.docToken) ||
                !discoveredTokenSet.has(doc.docToken)
              ) {
                continue;
              }
              const full = await this.knowledgeRepo.getDocById(doc.id);
              existingCandidateById.set(doc.id, doc);
              classificationInputs.push({
                id: doc.id,
                title: doc.title,
                contentMarkdown: full?.contentMarkdown || doc.summary,
                feishuPath: feishuPathByToken.get(doc.docToken)
              });
            }
          }

          if (classificationInputs.length > 0) {
            ranClassification = true;
            this.bulkSyncStatus.phase = 'classifying';
            this.bulkSyncStatus.classifyTotalDocs = classificationInputs.length;
            this.bulkSyncStatus.classifyProcessedCount = 0;
            this.bulkSyncStatus.currentTitle = `正在筛选并归类 ${classificationInputs.length} 篇文档…`;
            taskHandle.setProgress({
              stage: 'AI 业务筛选',
              currentStep: `正在筛选并归类 ${classificationInputs.length} 篇文档…`,
              progress: 45
            });
            taskHandle.info('classify', `开始 AI 业务筛选与归类：共 ${classificationInputs.length} 篇`);

            try {
              const { assignments, failed } = await classifyDocsIntoFolders({
                llmCfg: this.qaDistiller.getLlmConfig(),
                docs: classificationInputs,
                folders: currentFolders,
                tags: currentTags.map(t => t.name),
                excludedFolderIds: new Set([uncategorizedFolderId]),
                onBatchProgress: (done, total, lastTitle) => {
                  this.bulkSyncStatus.classifyProcessedCount = done;
                  this.bulkSyncStatus.currentTitle = `(${done}/${total}) ${lastTitle || '业务筛选与归类中…'}`;
                  taskHandle.setProgress({
                    stage: 'AI 业务筛选',
                    currentStep: `业务筛选 (${done}/${total})：${lastTitle || '处理中…'}`,
                    completedItems: done,
                    totalItems: total,
                    progress: 45 + Math.round((done / Math.max(1, total)) * 20)
                  });
                }
              });

              this.bulkSyncStatus.classifyProcessedCount = classificationInputs.length;
              if (failed.length > 0) {
                for (const fail of failed) {
                  taskHandle.error('classify', `分类失败「${fail.title}」：${fail.error}`);
                }
              }

              for (const fail of failed) {
                const pending = pendingKeyToCandidate.get(fail.docId);
                if (pending) {
                  pending.classificationError = fail.error;
                } else {
                  newlyFailed.push(fail);
                }
              }

              for (const [idKey, assignment] of assignments.entries()) {
                const pending = pendingKeyToCandidate.get(idKey);
                if (pending) {
                  if (assignment.decision === 'classify' && assignment.folderId) {
                    pending.classifiedFolderId = assignment.folderId;
                    pending.classificationReason = assignment.reason;
                    pending.touchAutoClassified = true;
                    this.bulkSyncStatus.classifiedCount += 1;
                  } else if (assignment.decision === 'archive') {
                    try {
                      // Persist archived doc shell with ZERO chunks (skip media download & embedding!)
                      const archivedDoc = await this.knowledgeRepo.upsertDocWithChunks({
                        sourceId: null,
                        folderId: defaultTargetFolderId,
                        docToken: pending.docToken,
                        docType: pending.docType,
                        origin: 'feishu_sync',
                        manuallyModified: false,
                        title: pending.title,
                        url: pending.url,
                        scopeTag,
                        tags: defaultTags,
                        preserveOrgOnUpdate: true,
                        revisionId: pending.revisionId,
                        remoteUpdatedAt: pending.remoteUpdatedAt,
                        contentMarkdown: pending.contentMarkdown,
                        chunks: []
                      });
                      await this.knowledgeRepo.updateDocMetadata(archivedDoc.id, {
                        archived: true,
                        markManual: false,
                        touchAutoClassified: true,
                        classificationReason: assignment.reason
                      });
                      pending.shouldArchive = true;
                      this.bulkSyncStatus.archivedCount += 1;
                      this.bulkSyncStatus.syncedCount += 1;
                      this.bulkSyncStatus.embedSkippedArchivedCount += 1;
                      succeededIds.add(archivedDoc.id);
                    } catch (err) {
                      pending.classificationError =
                        err instanceof Error ? err.message : '写入归档结果失败';
                    }
                  }
                  continue;
                }

                // Existing DB doc not re-fetched in Step 1
                try {
                  if (assignment.decision === 'classify' && assignment.folderId) {
                    await this.knowledgeRepo.updateDocMetadata(idKey, {
                      folderId: assignment.folderId,
                      markManual: false,
                      touchAutoClassified: true,
                      classificationReason: assignment.reason
                    });
                    this.bulkSyncStatus.classifiedCount += 1;
                    succeededIds.add(idKey);
                  } else if (assignment.decision === 'archive') {
                    await this.knowledgeRepo.updateDocMetadata(idKey, {
                      archived: true,
                      markManual: false,
                      touchAutoClassified: true,
                      classificationReason: assignment.reason
                    });
                    this.bulkSyncStatus.archivedCount += 1;
                    succeededIds.add(idKey);
                  }
                } catch (err) {
                  const targetDoc = existingCandidateById.get(idKey);
                  newlyFailed.push({
                    docId: idKey,
                    title: targetDoc?.title ?? idKey,
                    error: err instanceof Error ? err.message : '写入分类结果失败'
                  });
                }
              }
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : '大模型筛选分类失败';
              for (const input of classificationInputs) {
                const pending = pendingKeyToCandidate.get(input.id);
                if (pending) {
                  pending.classificationError = errMsg;
                } else {
                  newlyFailed.push({
                    docId: input.id,
                    title: input.title,
                    error: errMsg
                  });
                }
              }
            }
          }
        }
      }

      // ==================== STEP 3: DOWNLOAD MEDIA + EMBEDDING (ACTIVE DOCS ONLY) ====================
      const activeBatch = fetchedBatch.filter(c => !c.shouldArchive);
      this.bulkSyncStatus.phase = 'embedding';
      this.bulkSyncStatus.embedTotalDocs = activeBatch.length;
      this.bulkSyncStatus.multimodalEnabled = this.embedder.isMultimodalEmbeddingEnabled();

      for (const candidate of activeBatch) {
        this.bulkSyncStatus.currentTitle = candidate.title;
        try {
          // Download & cache embedded images, whiteboards, and videos (<= 200MB) ONLY for active docs
          await prefetchDocumentMedia({
            contentMarkdown: candidate.contentMarkdown,
            feishuClient: this.feishuClient,
            mediaStore: this.mediaStore,
            onMediaDelta: delta => {
              if (delta.total) this.bulkSyncStatus.mediaTotalCount += delta.total;
              if (delta.downloaded) this.bulkSyncStatus.mediaDownloadedCount += delta.downloaded;
              if (delta.cached) this.bulkSyncStatus.mediaCachedCount += delta.cached;
              if (delta.skippedOverLimit) {
                this.bulkSyncStatus.mediaSkippedOverLimitCount += delta.skippedOverLimit;
              }
              if (delta.failed) this.bulkSyncStatus.mediaFailedCount += delta.failed;
            }
          });

          const specs = chunkMarkdownWithBreadcrumbs(candidate.title, candidate.contentMarkdown);
          const { embeddings, stats } = await embedDocumentChunks({
            chunks: specs,
            embedder: this.embedder,
            feishuClient: this.feishuClient,
            mediaStore: this.mediaStore
          });

          const targetFolderForDoc = candidate.classifiedFolderId ?? defaultTargetFolderId;
          const savedDoc = await this.knowledgeRepo.upsertDocWithChunks({
            sourceId: null,
            folderId: targetFolderForDoc,
            docToken: candidate.docToken,
            docType: candidate.docType,
            origin: 'feishu_sync',
            manuallyModified: Boolean(rootFolderId),
            title: candidate.title,
            url: candidate.url,
            scopeTag,
            tags: defaultTags,
            preserveOrgOnUpdate: true,
            revisionId: candidate.revisionId,
            remoteUpdatedAt: candidate.remoteUpdatedAt,
            contentMarkdown: candidate.contentMarkdown,
            chunks: specs.map((s, idx) => ({ ...s, embedding: embeddings[idx]! }))
          });

          if (candidate.touchAutoClassified && candidate.classifiedFolderId) {
            await this.knowledgeRepo.updateDocMetadata(savedDoc.id, {
              folderId: candidate.classifiedFolderId,
              markManual: false,
              touchAutoClassified: true,
              classificationReason: candidate.classificationReason
            });
            succeededIds.add(savedDoc.id);
          }

          if (candidate.classificationError) {
            newlyFailed.push({
              docId: savedDoc.id,
              title: savedDoc.title,
              error: candidate.classificationError
            });
          }

          this.bulkSyncStatus.embeddedDocsCount += 1;
          this.bulkSyncStatus.syncedCount += 1;
          this.bulkSyncStatus.embeddedChunksCount += specs.length;
          this.bulkSyncStatus.multimodalChunksCount += stats.multimodalChunks;
          this.bulkSyncStatus.embeddedImagesCount += stats.embeddedImages;
          this.bulkSyncStatus.embeddedVideosCount += stats.embeddedVideos;
          taskHandle.setProgress({
            stage: '多模态向量入库',
            currentStep: `已向量化入库 (${this.bulkSyncStatus.embeddedDocsCount}/${this.bulkSyncStatus.embedTotalDocs})：${candidate.title}`,
            completedItems: this.bulkSyncStatus.embeddedDocsCount,
            totalItems: this.bulkSyncStatus.embedTotalDocs,
            progress:
              65 +
              Math.round(
                (this.bulkSyncStatus.embeddedDocsCount /
                  Math.max(1, this.bulkSyncStatus.embedTotalDocs)) *
                  33
              )
          });
          taskHandle.debug(
            'embed',
            `已入库「${candidate.title}」（${specs.length} 切片，图 ${stats.embeddedImages} / 视频 ${stats.embeddedVideos}）`
          );
        } catch (err) {
          this.bulkSyncStatus.embedFailedCount += 1;
          this.bulkSyncStatus.failedCount += 1;
          const errMsg = err instanceof Error ? err.message : '向量化失败';
          taskHandle.error('embed', `向量化入库失败「${candidate.title}」：${errMsg}`);
          if (!this.bulkSyncStatus.lastError) {
            this.bulkSyncStatus.lastError = `${candidate.title}: ${errMsg}`;
          }
        }
      }

      let allClassificationFailed = false;
      if (ranClassification) {
        await this.mergePersistedFailedDocs(succeededIds, newlyFailed);
        this.bulkSyncStatus.classificationFailedCount = newlyFailed.length;
        this.bulkSyncStatus.failedDocs = newlyFailed.slice(0, 200);

        if (newlyFailed.length > 0) {
          const firstErr = newlyFailed[0]?.error || '大模型调用失败';
          this.bulkSyncStatus.lastError =
            succeededIds.size === 0
              ? `大模型自动筛选全部失败（${newlyFailed.length} 篇）：${firstErr}`
              : `${newlyFailed.length} 篇文档大模型筛选失败（已留在原位，可一键重试）：${firstErr}`;
          allClassificationFailed = succeededIds.size === 0;
        }
      }

      this.bulkSyncStatus.running = false;
      this.bulkSyncStatus.phase = allClassificationFailed ? 'failed' : 'completed';
      this.bulkSyncStatus.currentTitle = '';
      this.bulkSyncStatus.lastFinishedAt = new Date().toISOString();
      const summaryText = `入库 ${this.bulkSyncStatus.syncedCount} 篇 · 跳过 ${this.bulkSyncStatus.skippedCount} 篇 · 归档 ${this.bulkSyncStatus.archivedCount} 篇 · 失败 ${this.bulkSyncStatus.failedCount} 篇`;
      if (newlyFailed.length > 0) {
        taskHandle.setRetryState(
          {
            retryable: true,
            failedItemsCount: newlyFailed.length,
            retryLabel: `仅重试失败文档（${newlyFailed.length} 篇）`
          },
          true
        );
      }
      if (allClassificationFailed) {
        taskHandle.fail(this.bulkSyncStatus.lastError || summaryText);
      } else {
        taskHandle.complete(summaryText);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '全量扫描飞书文档失败';
      this.bulkSyncStatus.running = false;
      this.bulkSyncStatus.phase = 'failed';
      this.bulkSyncStatus.currentTitle = '';
      this.bulkSyncStatus.lastFinishedAt = new Date().toISOString();
      this.bulkSyncStatus.lastError = errMsg;
      taskHandle.fail(errMsg);
    }
  }

  private async loadPersistedFailedDocs(
    allDocs?: KnowledgeDoc[]
  ): Promise<FailedDocClassification[]> {
    const raw = await this.followupRepo.getCursor(DOC_CLASSIFY_FAILED_KEY);
    if (!raw) return [];
    let parsed: FailedDocClassification[] = [];
    try {
      const arr = JSON.parse(raw) as unknown;
      if (Array.isArray(arr)) {
        parsed = arr
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
          .map(x => ({
            docId: String(x.docId ?? '').trim(),
            title: String(x.title ?? '').trim(),
            error: String(x.error ?? '').trim()
          }))
          .filter(x => x.docId.length > 0);
      }
    } catch {
      return [];
    }
    if (parsed.length === 0) return [];

    const docs = allDocs ?? (await this.knowledgeRepo.listDocs({ limit: 5000 }));
    const docById = new Map(docs.map(d => [d.id, d]));
    const pruned: FailedDocClassification[] = [];
    for (const item of parsed) {
      const live = docById.get(item.docId);
      if (!live || live.origin === 'manual' || live.manuallyModified) continue;
      pruned.push({
        docId: live.id,
        title: live.title || item.title,
        error: item.error
      });
    }

    if (pruned.length !== parsed.length) {
      await this.followupRepo.setCursor(DOC_CLASSIFY_FAILED_KEY, JSON.stringify(pruned));
    }
    return pruned;
  }

  private async mergePersistedFailedDocs(
    succeededIds: ReadonlySet<string>,
    newlyFailed: FailedDocClassification[]
  ): Promise<FailedDocClassification[]> {
    const existing = await this.loadPersistedFailedDocs();
    const map = new Map<string, FailedDocClassification>();
    for (const item of existing) {
      if (!succeededIds.has(item.docId)) {
        map.set(item.docId, item);
      }
    }
    for (const item of newlyFailed) {
      if (!succeededIds.has(item.docId)) {
        map.set(item.docId, item);
      }
    }
    const next = [...map.values()].slice(0, 500);
    await this.followupRepo.setCursor(DOC_CLASSIFY_FAILED_KEY, JSON.stringify(next));
    return next;
  }

  private async computeReclassifyEligibleSummary(): Promise<{
    eligible: DocReclassifyEligibleSummary;
    persistedFailed: FailedDocClassification[];
  }> {
    const [folders, docs] = await Promise.all([
      this.knowledgeRepo.listFolders(),
      this.knowledgeRepo.listDocs({ limit: 5000 })
    ]);
    const persistedFailed = await this.loadPersistedFailedDocs(docs);
    const hasTargetFolders = folders.some(
      f => !(f.parentId === null && f.name.trim() === '未分类')
    );

    let eligibleActiveCount = 0;
    let eligibleAutoArchivedCount = 0;
    let skippedManualImportCount = 0;
    let skippedManuallyModifiedCount = 0;

    for (const doc of docs) {
      if (doc.origin === 'manual') {
        skippedManualImportCount += 1;
      } else if (doc.manuallyModified) {
        skippedManuallyModifiedCount += 1;
      } else if (doc.archived) {
        eligibleAutoArchivedCount += 1;
      } else {
        eligibleActiveCount += 1;
      }
    }

    return {
      eligible: {
        eligibleActiveCount,
        eligibleAutoArchivedCount,
        skippedManualImportCount,
        skippedManuallyModifiedCount,
        failedCount: persistedFailed.length,
        hasTargetFolders,
        llmConfigured: isDocClassifierLlmConfigured(this.qaDistiller.getLlmConfig())
      },
      persistedFailed
    };
  }

  async getDocReclassifyStatus(): Promise<DocReclassifyStatus> {
    const { eligible, persistedFailed } = await this.computeReclassifyEligibleSummary();
    this.reclassifyStatus.eligible = eligible;
    if (!this.reclassifyStatus.running) {
      this.reclassifyStatus.failedDocs = persistedFailed;
    }
    return {
      ...this.reclassifyStatus,
      failedDocs: [...this.reclassifyStatus.failedDocs],
      eligible: { ...eligible }
    };
  }

  async startReclassifyAutoDocs(options?: {
    includeAutoArchived?: boolean;
    onlyFailed?: boolean;
    docIds?: string[];
  }): Promise<DocReclassifyStatus> {
    if (this.reclassifyStatus.running) {
      return this.getDocReclassifyStatus();
    }
    if (this.bulkSyncStatus.running) {
      throw new Error('飞书文档同步正在进行中，请等待完成后再执行识别');
    }

    const onlyFailed = Boolean(options?.onlyFailed);
    const explicitDocIds = options?.docIds?.filter(Boolean) ?? [];
    const includeAutoArchived = Boolean(options?.includeAutoArchived);
    const { eligible, persistedFailed } = await this.computeReclassifyEligibleSummary();

    if (!eligible.hasTargetFolders) {
      throw new Error('当前知识库除「未分类」外还没有业务文件夹，请先新建文件夹或点击「推荐分类」');
    }
    if (!eligible.llmConfigured) {
      throw new Error('未配置对话大模型 API（Base URL / API Key / 模型名），请先前往「设置」配置模型后再执行识别');
    }
    if (onlyFailed && persistedFailed.length === 0 && explicitDocIds.length === 0) {
      throw new Error('当前没有待重试的失败文档');
    }

    const targetIdSet =
      explicitDocIds.length > 0
        ? new Set(explicitDocIds)
        : onlyFailed
          ? new Set(persistedFailed.map(d => d.docId))
          : null;

    const totalExpected = targetIdSet
      ? targetIdSet.size
      : includeAutoArchived
        ? eligible.eligibleActiveCount + eligible.eligibleAutoArchivedCount
        : eligible.eligibleActiveCount;

    const mode: 'all_auto' | 'retry_failed' =
      onlyFailed || explicitDocIds.length > 0 ? 'retry_failed' : 'all_auto';

    this.reclassifyStatus = {
      running: true,
      mode,
      phase: 'scanning',
      totalCount: totalExpected,
      processedCount: 0,
      classifiedCount: 0,
      movedCount: 0,
      keptCount: 0,
      archivedCount: 0,
      restoredCount: 0,
      skippedProtectedCount:
        eligible.skippedManualImportCount + eligible.skippedManuallyModifiedCount,
      failedCount: 0,
      failedDocs: persistedFailed,
      includeAutoArchived,
      currentTitle:
        mode === 'retry_failed'
          ? `正在准备重试 ${totalExpected} 篇失败文档…`
          : '正在统计未手动修改的自动存量文档…',
      lastFinishedAt: this.reclassifyStatus.lastFinishedAt,
      lastError: '',
      eligible
    };

    const taskHandle = this.taskManager.createTask({
      kind: 'doc_reclassify',
      title:
        this.reclassifyStatus.mode === 'retry_failed'
          ? '存量文档 AI 再识别（重试失败项）'
          : '存量文档 AI 再识别与归类',
      stage: '扫描文档',
      currentStep: '正在统计待识别的存量自动同步文档…',
      cancellable: false,
      meta: {
        mode: this.reclassifyStatus.mode,
        includeAutoArchived,
        model: this.qaDistiller.getLlmConfig().model
      }
    });

    void this.runReclassifyAutoDocsWorker({
      includeAutoArchived,
      targetDocIds: targetIdSet,
      taskHandle
    });
    return {
      ...this.reclassifyStatus,
      failedDocs: [...this.reclassifyStatus.failedDocs],
      eligible: { ...eligible }
    };
  }

  private async runReclassifyAutoDocsWorker(params: {
    includeAutoArchived: boolean;
    targetDocIds: ReadonlySet<string> | null;
    taskHandle: BackgroundTaskHandle;
  }): Promise<void> {
    const { taskHandle } = params;
    try {
      const [currentFolders, currentTags, allDocs, uncategorizedFolderId] = await Promise.all([
        this.knowledgeRepo.listFolders(),
        this.knowledgeRepo.listTags(),
        this.knowledgeRepo.listDocs({ limit: 5000 }),
        this.knowledgeRepo.ensureUncategorizedFolder()
      ]);

      const hasTargetFolders = currentFolders.some(
        f => f.id !== uncategorizedFolderId && !(f.parentId === null && f.name.trim() === '未分类')
      );
      if (!hasTargetFolders) {
        this.reclassifyStatus.running = false;
        this.reclassifyStatus.phase = 'failed';
        this.reclassifyStatus.currentTitle = '';
        this.reclassifyStatus.lastFinishedAt = new Date().toISOString();
        this.reclassifyStatus.lastError =
          '当前知识库除「未分类」外还没有业务文件夹，无法执行识别';
        taskHandle.fail(this.reclassifyStatus.lastError);
        const refreshed = await this.computeReclassifyEligibleSummary();
        this.reclassifyStatus.eligible = refreshed.eligible;
        this.reclassifyStatus.failedDocs = refreshed.persistedFailed;
        return;
      }

      // INVARIANT: Only auto-synced docs that were NEVER manually imported, moved, edited, or manually archived/restored
      let skippedProtectedCount = 0;
      const targetDocs: KnowledgeDoc[] = [];
      for (const doc of allDocs) {
        if (doc.origin === 'manual' || doc.manuallyModified) {
          skippedProtectedCount += 1;
          continue;
        }
        if (params.targetDocIds) {
          if (params.targetDocIds.has(doc.id)) {
            targetDocs.push(doc);
          }
          continue;
        }
        if (doc.archived && !params.includeAutoArchived) {
          continue;
        }
        targetDocs.push(doc);
      }

      this.reclassifyStatus.totalCount = targetDocs.length;
      this.reclassifyStatus.skippedProtectedCount = skippedProtectedCount;

      if (targetDocs.length === 0) {
        this.reclassifyStatus.running = false;
        this.reclassifyStatus.phase = 'completed';
        this.reclassifyStatus.currentTitle = '';
        this.reclassifyStatus.lastFinishedAt = new Date().toISOString();
        taskHandle.complete('暂无需要再识别的存量自动同步文档');
        const refreshed = await this.computeReclassifyEligibleSummary();
        this.reclassifyStatus.eligible = refreshed.eligible;
        this.reclassifyStatus.failedDocs = refreshed.persistedFailed;
        return;
      }

      this.reclassifyStatus.phase = 'classifying';
      this.reclassifyStatus.currentTitle =
        this.reclassifyStatus.mode === 'retry_failed'
          ? `准备重试 ${targetDocs.length} 篇失败文档…`
          : `准备识别 ${targetDocs.length} 篇存量自动文档…`;
      taskHandle.setProgress({
        stage: 'AI 识别分类',
        currentStep: this.reclassifyStatus.currentTitle,
        completedItems: 0,
        totalItems: targetDocs.length,
        progress: 5
      });
      taskHandle.info(
        'classify',
        `开始 AI 识别 ${targetDocs.length} 篇文档（已保护跳过 ${skippedProtectedCount} 篇人工文档）`
      );

      const targetById = new Map(targetDocs.map(d => [d.id, d]));
      const classificationInputs: DocClassificationInput[] = [];
      for (const doc of targetDocs) {
        const full = await this.knowledgeRepo.getDocById(doc.id);
        classificationInputs.push({
          id: doc.id,
          title: doc.title,
          contentMarkdown: full?.contentMarkdown || doc.summary || ''
        });
      }

      const { assignments, failed } = await classifyDocsIntoFolders({
        llmCfg: this.qaDistiller.getLlmConfig(),
        docs: classificationInputs,
        folders: currentFolders,
        tags: currentTags.map(t => t.name),
        excludedFolderIds: new Set([uncategorizedFolderId]),
        onBatchProgress: (done, total, lastTitle) => {
          this.reclassifyStatus.processedCount = done;
          this.reclassifyStatus.totalCount = total;
          this.reclassifyStatus.currentTitle = `(${done}/${total}) ${lastTitle || '大模型业务筛选中…'}`;
          taskHandle.setProgress({
            stage: 'AI 识别分类',
            currentStep: `识别中 (${done}/${total})：${lastTitle || '处理中…'}`,
            completedItems: done,
            totalItems: total,
            progress: 5 + Math.round((done / Math.max(1, total)) * 85)
          });
        }
      });

      for (const f of failed) {
        taskHandle.error('classify', `识别失败「${f.title}」：${f.error}`);
      }

      const succeededIds = new Set<string>();
      const newlyFailed: FailedDocClassification[] = [...failed];

      for (const [docId, assignment] of assignments.entries()) {
        const doc = targetById.get(docId);
        if (!doc) continue;
        try {
          // Double-check live doc hasn't been manually modified while the LLM batch was running
          const fresh = await this.knowledgeRepo.getDocById(docId);
          if (!fresh || fresh.origin === 'manual' || fresh.manuallyModified) {
            this.reclassifyStatus.skippedProtectedCount += 1;
            succeededIds.add(docId);
            continue;
          }

          if (assignment.decision === 'classify' && assignment.folderId) {
            if (fresh.archived) {
              await this.knowledgeRepo.updateDocMetadata(docId, {
                archived: false,
                folderId: assignment.folderId,
                markManual: false,
                touchAutoClassified: true,
                classificationReason: assignment.reason
              });
              this.reclassifyStatus.restoredCount += 1;
              this.reclassifyStatus.classifiedCount += 1;
            } else if (fresh.folderId !== assignment.folderId) {
              await this.knowledgeRepo.updateDocMetadata(docId, {
                folderId: assignment.folderId,
                markManual: false,
                touchAutoClassified: true,
                classificationReason: assignment.reason
              });
              this.reclassifyStatus.movedCount += 1;
              this.reclassifyStatus.classifiedCount += 1;
            } else {
              await this.knowledgeRepo.updateDocMetadata(docId, {
                markManual: false,
                touchAutoClassified: true,
                classificationReason: assignment.reason
              });
              this.reclassifyStatus.keptCount += 1;
            }
            succeededIds.add(docId);
          } else if (assignment.decision === 'archive') {
            if (!fresh.archived) {
              await this.knowledgeRepo.updateDocMetadata(docId, {
                archived: true,
                markManual: false,
                touchAutoClassified: true,
                classificationReason: assignment.reason
              });
              this.reclassifyStatus.archivedCount += 1;
            } else {
              await this.knowledgeRepo.updateDocMetadata(docId, {
                markManual: false,
                touchAutoClassified: true,
                classificationReason: assignment.reason
              });
              this.reclassifyStatus.keptCount += 1;
            }
            succeededIds.add(docId);
          }
        } catch (err) {
          newlyFailed.push({
            docId,
            title: doc.title,
            error: err instanceof Error ? err.message : '写入分类结果失败'
          });
        }
      }

      const persistedFailed = await this.mergePersistedFailedDocs(succeededIds, newlyFailed);
      this.reclassifyStatus.failedCount = newlyFailed.length;
      this.reclassifyStatus.failedDocs = persistedFailed;
      this.reclassifyStatus.processedCount = targetDocs.length;
      this.reclassifyStatus.running = false;
      this.reclassifyStatus.currentTitle = '';
      this.reclassifyStatus.lastFinishedAt = new Date().toISOString();

      if (newlyFailed.length > 0) {
        const firstErr = newlyFailed[0]?.error || '大模型调用失败';
        this.reclassifyStatus.lastError =
          succeededIds.size === 0
            ? `大模型识别全部失败（${newlyFailed.length} 篇）：${firstErr}`
            : `${newlyFailed.length} 篇文档大模型识别失败（已留在原位，可一键重试）：${firstErr}`;
        this.reclassifyStatus.phase = succeededIds.size === 0 ? 'failed' : 'completed';
      } else {
        this.reclassifyStatus.phase = 'completed';
      }

      const reclassSummary = `归类/移动 ${this.reclassifyStatus.classifiedCount} 篇 · 归档 ${this.reclassifyStatus.archivedCount} 篇 · 维持 ${this.reclassifyStatus.keptCount} 篇 · 失败 ${newlyFailed.length} 篇`;
      if (newlyFailed.length > 0) {
        taskHandle.setRetryState(
          {
            retryable: true,
            failedItemsCount: newlyFailed.length,
            retryLabel: `仅重试失败文档（${newlyFailed.length} 篇）`
          },
          true
        );
      }
      if (this.reclassifyStatus.phase === 'failed') {
        taskHandle.fail(this.reclassifyStatus.lastError || reclassSummary);
      } else {
        taskHandle.complete(reclassSummary);
      }

      // Sync bulkSyncStatus.failedDocs so its banner reflects cleared retries too
      this.bulkSyncStatus.failedDocs = persistedFailed;
      this.bulkSyncStatus.classificationFailedCount = persistedFailed.length;

      const refreshed = await this.computeReclassifyEligibleSummary();
      this.reclassifyStatus.eligible = refreshed.eligible;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '存量自动文档再识别失败';
      this.reclassifyStatus.running = false;
      this.reclassifyStatus.phase = 'failed';
      this.reclassifyStatus.currentTitle = '';
      this.reclassifyStatus.lastFinishedAt = new Date().toISOString();
      this.reclassifyStatus.lastError = errMsg;
      taskHandle.fail(errMsg);
      const refreshed = await this.computeReclassifyEligibleSummary().catch(() => ({
        eligible: this.reclassifyStatus.eligible,
        persistedFailed: this.reclassifyStatus.failedDocs
      }));
      this.reclassifyStatus.eligible = refreshed.eligible;
      this.reclassifyStatus.failedDocs = refreshed.persistedFailed;
    }
  }

  async syncAllEnabledSources(): Promise<void> {
    const autopilot = await this.getQaAutopilotConfig();
    if (autopilot.enabled && autopilot.autoExpireEnabled) {
      await this.sweepExpiredQa().catch(() => {});
    }

    const sources = await this.knowledgeRepo.listSources();
    for (const src of sources) {
      if (!src.enabled || src.sourceType === 'manual') continue;
      if (src.sourceType === 'feishu_chat' && (!autopilot.enabled || !autopilot.autoSyncFeishuChats)) {
        continue;
      }
      await this.syncKnowledgeSource(src.id).catch(() => {});
    }

    const autoAll = await this.readAutoSyncAllConfig();
    if (autoAll.enabled && !this.bulkSyncStatus.running) {
      this.startBulkFeishuDocSync({
        scopeTag: autoAll.scopeTag,
        folderId: autoAll.folderId,
        tags: autoAll.tags,
        force: false,
        autoClassify: autoAll.autoClassify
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

  // ==================== AUTONOMOUS AI Q&A KNOWLEDGE AUTOPILOT ====================

  async getQaAutopilotConfig(): Promise<QaAutopilotConfig> {
    const raw = await this.followupRepo.getCursor(QA_AUTOPILOT_CONFIG_KEY);
    if (!raw) return QaAutopilotConfigSchema.parse({});
    try {
      const parsed = QaAutopilotConfigSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : QaAutopilotConfigSchema.parse({});
    } catch {
      return QaAutopilotConfigSchema.parse({});
    }
  }

  async updateQaAutopilotConfig(
    patch: UpdateQaAutopilotConfigInput
  ): Promise<QaAutopilotConfig> {
    const current = await this.getQaAutopilotConfig();
    const next = QaAutopilotConfigSchema.parse({ ...current, ...patch });
    await this.followupRepo.setCursor(QA_AUTOPILOT_CONFIG_KEY, JSON.stringify(next));
    return next;
  }

  async listFeishuGroupChats(query = ''): Promise<FeishuChatGroupItem[]> {
    const [chats, sources] = await Promise.all([
      this.feishuClient.listGroupChats(query, 50),
      this.knowledgeRepo.listSources()
    ]);
    const chatSources = new Map<string, string>();
    for (const s of sources) {
      if (s.sourceType === 'feishu_chat') {
        chatSources.set(s.externalRef.trim(), s.id);
      }
    }
    return chats.map(c => ({
      ...c,
      alreadyBound: chatSources.has(c.chatId),
      boundSourceId: chatSources.get(c.chatId) ?? null
    }));
  }

  /**
   * Core autonomous curation pipeline:
   * - Filters low-confidence candidates
   * - Semantically compares each candidate with top-5 active Q&As
   * - Executes `ignore` / `add` / `update` / `supersede` under the active autopilot policy
   * - Writes full before/after snapshots to `qa_curation_events` for 1-click rollback
   * - Broadcasts concise Feishu alert for high-risk or superseding auto-changes
   */
  async curateCandidates(params: {
    candidates: ExtractedQaCandidate[];
    sourceKind: QaCurationSourceKind;
    sourceLabel: string;
    sourceRef?: string | null;
    skipFeishuAlert?: boolean;
    taskHandle?: BackgroundTaskHandle;
    progressBase?: number;
    progressSpan?: number;
  }): Promise<QaCurationRunResult> {
    const config = await this.getQaAutopilotConfig();
    const { taskHandle } = params;
    const progressBase = params.progressBase ?? 70;
    const progressSpan = params.progressSpan ?? 28;
    const totalCandidates = params.candidates.length;
    let added = 0;
    let updated = 0;
    let superseded = 0;
    let drafted = 0;
    let ignored = 0;
    const events: QaCurationEvent[] = [];

    if (taskHandle && totalCandidates > 0) {
      taskHandle.info(
        'curate',
        `开始对 ${totalCandidates} 条候选 Q&A 执行语义去重、冲突覆盖与自动入库（模式：${config.mode === 'full_auto' ? '全自动生效' : '高敏守门'}）`
      );
    }

    for (let cIdx = 0; cIdx < totalCandidates; cIdx += 1) {
      if (taskHandle?.isCancelled()) {
        taskHandle.warn('curate', `任务已中止，已处理 ${cIdx}/${totalCandidates} 条候选 Q&A`);
        break;
      }
      const candidate = params.candidates[cIdx]!;
      const shortQ = candidate.question;
      if (taskHandle) {
        taskHandle.setProgress({
          stage: '语义去重入库',
          currentStep: `正在入库判断 (${cIdx + 1}/${totalCandidates})：${shortQ}`,
          completedItems: cIdx,
          totalItems: totalCandidates,
          progress:
            progressBase + Math.round(((cIdx + 1) / Math.max(1, totalCandidates)) * progressSpan)
        });
      }

      if (candidate.confidence < config.minConfidence) {
        ignored += 1;
        taskHandle?.debug(
          'curate',
          `[${cIdx + 1}/${totalCandidates}] 忽略低置信度 (${candidate.confidence} < ${config.minConfidence})：${shortQ}`
        );
        continue;
      }

      const tStart = Date.now();
      const embedText = [candidate.question, ...candidate.altQuestions, candidate.answer].join('\n');
      const embedding = await this.embedder.embedOne(embedText);
      const existingSimilar = await this.knowledgeRepo.searchSimilarQaForCuration({
        query: `${candidate.question} ${candidate.answer.slice(0, 120)}`,
        queryEmbedding: embedding,
        limit: 5
      });

      const topScore = existingSimilar[0]?.score ?? 0;
      const decision = await this.qaDistiller.decideCurationAction({
        candidate,
        existingSimilar
      });

      if (decision.action === 'ignore') {
        ignored += 1;
        taskHandle?.debug(
          'curate',
          `[${cIdx + 1}/${totalCandidates}] 判重忽略 (${((Date.now() - tStart) / 1000).toFixed(1)}s，最高相似度 ${topScore.toFixed(2)})：${shortQ}`,
          decision.reason
        );
        continue;
      }

      const shouldAutoPublish =
        config.mode === 'full_auto' || candidate.riskLevel !== 'high';
      const targetStatus = shouldAutoPublish ? 'approved' : 'draft';
      const expiresAt =
        candidate.expiresAt ??
        computeAnchoredExpiresAt({
          validUntil: null,
          ttlHours: candidate.ttlHours,
          sourceOccurredAt: candidate.sourceOccurredAt,
          combinedText: `${candidate.question}\n${candidate.answer}`
        });

      // Strict temporal gate: never publish an already-expired historical transient notice
      if (isTimestampExpired(expiresAt)) {
        ignored += 1;
        taskHandle?.debug('curate', `[${cIdx + 1}/${totalCandidates}] 跳过已过期时效消息：${shortQ}`);
        continue;
      }

      const attCount = candidate.sourceEvidence.reduce(
        (sum, ev) => sum + (ev.attachments?.length ?? 0),
        0
      );

      if (decision.action === 'update' && decision.targetQaId) {
        const target = await this.knowledgeRepo.getQaById(decision.targetQaId);
        if (target) {
          const beforeSnap = toQaSnapshot(target);
          const mergedQuestion = decision.mergedQuestion || target.question;
          const mergedAlt = decision.mergedAltQuestions ?? target.altQuestions;
          const mergedAnswer = decision.mergedAnswer || candidate.answer;
          const mergedScope = decision.mergedScopeTag || target.scopeTag;
          const mergedOccurredAt = pickNewerIso(target.sourceOccurredAt, candidate.sourceOccurredAt);
          const mergedEvidence = mergeSourceEvidence(target.sourceEvidence, candidate.sourceEvidence);
          const mergedEmbed = await this.embedder.embedOne(
            [mergedQuestion, ...mergedAlt, mergedAnswer].join('\n')
          );
          const nextQa = await this.knowledgeRepo.updateQa(
            target.id,
            {
              question: mergedQuestion,
              altQuestions: mergedAlt,
              answer: mergedAnswer,
              scopeTag: mergedScope,
              status: target.status === 'approved' ? 'approved' : targetStatus,
              riskLevel: candidate.riskLevel,
              confidence: candidate.confidence,
              autoManaged: true,
              expiresAt: expiresAt ?? target.expiresAt,
              sourceOccurredAt: mergedOccurredAt,
              sourceEvidence: mergedEvidence,
              curatedReason: decision.reason,
              sanitizationNotes: candidate.sanitizationNotes
            },
            mergedEmbed
          );
          if (nextQa) {
            updated += 1;
            const ev = await this.knowledgeRepo.recordCurationEvent({
              action: 'update',
              sourceKind: params.sourceKind,
              sourceLabel: params.sourceLabel,
              qaId: nextQa.id,
              previousQaId: target.id,
              riskLevel: candidate.riskLevel,
              summary: `自动合并补充：${nextQa.question}`,
              reason: decision.reason,
              beforeSnapshot: beforeSnap,
              afterSnapshot: toQaSnapshot(nextQa)
            });
            events.push(ev);
            taskHandle?.info(
              'curate',
              `[${cIdx + 1}/${totalCandidates}] 合并更新「${nextQa.question}」（${((Date.now() - tStart) / 1000).toFixed(1)}s${attCount > 0 ? ` · 含 ${attCount} 图` : ''}）`,
              decision.reason
            );
          }
          continue;
        }
      }

      if (decision.action === 'supersede' && decision.targetQaId) {
        const oldTarget = await this.knowledgeRepo.getQaById(decision.targetQaId);
        if (oldTarget) {
          // Chronological invariant: older historical info must NEVER overwrite a newer rule
          const candMs = candidate.sourceOccurredAt ? Date.parse(candidate.sourceOccurredAt) : NaN;
          const oldMs = oldTarget.sourceOccurredAt ? Date.parse(oldTarget.sourceOccurredAt) : NaN;
          if (Number.isFinite(candMs) && Number.isFinite(oldMs) && candMs < oldMs) {
            ignored += 1;
            taskHandle?.debug('curate', `[${cIdx + 1}/${totalCandidates}] 跳过早于现有规则的历史口径：${shortQ}`);
            continue;
          }

          const beforeSnap = toQaSnapshot(oldTarget);
          if (targetStatus === 'approved') {
            await this.knowledgeRepo.updateQa(oldTarget.id, {
              status: 'archived',
              curatedReason: `已被新规则覆盖：${decision.reason}`
            });
          }
          const created = await this.knowledgeRepo.createQa(
            {
              question: candidate.question,
              altQuestions: candidate.altQuestions,
              answer: candidate.answer,
              scopeTag: candidate.scopeTag || oldTarget.scopeTag,
              status: targetStatus,
              sourceFeishuRef: params.sourceRef ?? null,
              sourceLabel: params.sourceLabel,
              sanitizationNotes: candidate.sanitizationNotes,
              riskLevel: candidate.riskLevel,
              confidence: candidate.confidence,
              autoManaged: true,
              expiresAt,
              sourceOccurredAt: candidate.sourceOccurredAt,
              sourceEvidence: candidate.sourceEvidence,
              supersedesQaId: oldTarget.id,
              curatedReason: decision.reason
            },
            embedding
          );
          if (targetStatus === 'approved') {
            superseded += 1;
          } else {
            drafted += 1;
          }
          const ev = await this.knowledgeRepo.recordCurationEvent({
            action: 'supersede',
            sourceKind: params.sourceKind,
            sourceLabel: params.sourceLabel,
            qaId: created.id,
            previousQaId: oldTarget.id,
            riskLevel: candidate.riskLevel,
            summary:
              targetStatus === 'approved'
                ? `覆盖旧规则并生效：${created.question}`
                : `待确认规则变更：${created.question}`,
            reason: decision.reason,
            beforeSnapshot: beforeSnap,
            afterSnapshot: toQaSnapshot(created)
          });
          events.push(ev);
          taskHandle?.info(
            'curate',
            `[${cIdx + 1}/${totalCandidates}] 覆盖旧规则「${created.question}」（${((Date.now() - tStart) / 1000).toFixed(1)}s${attCount > 0 ? ` · 含 ${attCount} 图` : ''}）`,
            decision.reason
          );
          continue;
        }
      }

      // Default: ADD new standalone Q&A
      const created = await this.knowledgeRepo.createQa(
        {
          question: candidate.question,
          altQuestions: candidate.altQuestions,
          answer: candidate.answer,
          scopeTag: candidate.scopeTag || '通用',
          status: targetStatus,
          sourceFeishuRef: params.sourceRef ?? null,
          sourceLabel: params.sourceLabel,
          sanitizationNotes: candidate.sanitizationNotes,
          riskLevel: candidate.riskLevel,
          confidence: candidate.confidence,
          autoManaged: true,
          expiresAt,
          sourceOccurredAt: candidate.sourceOccurredAt,
          sourceEvidence: candidate.sourceEvidence,
          supersedesQaId: null,
          curatedReason: decision.reason
        },
        embedding
      );
      if (targetStatus === 'approved') {
        added += 1;
      } else {
        drafted += 1;
      }
      const ev = await this.knowledgeRepo.recordCurationEvent({
        action: 'add',
        sourceKind: params.sourceKind,
        sourceLabel: params.sourceLabel,
        qaId: created.id,
        previousQaId: null,
        riskLevel: candidate.riskLevel,
        summary:
          targetStatus === 'approved'
            ? `自动新增生效：${created.question}`
            : `待确认高敏草稿：${created.question}`,
        reason: decision.reason,
        beforeSnapshot: null,
        afterSnapshot: toQaSnapshot(created)
      });
      events.push(ev);
      taskHandle?.info(
        'curate',
        `[${cIdx + 1}/${totalCandidates}] ${targetStatus === 'approved' ? '新增生效' : '入草稿待审'}「${created.question}」（${((Date.now() - tStart) / 1000).toFixed(1)}s · 相似度 ${topScore.toFixed(2)}${attCount > 0 ? ` · 含 ${attCount} 图` : ''}）`,
        `标签=${created.scopeTag} · 风险=${candidate.riskLevel} · ${decision.reason}`
      );
    }

    // Feishu ops broadcast for high-risk / superseding updates (or all auto-updates when opted in)
    let notifiedFeishu = false;
    const eventsToNotify = params.skipFeishuAlert
      ? []
      : events.filter(ev => {
          if (config.notifyFeishuOnAllAuto) return true;
          if (config.notifyFeishuOnHighRisk && (ev.riskLevel === 'high' || ev.action === 'supersede')) {
            return true;
          }
          return false;
        });

    if (eventsToNotify.length > 0) {
      const actionLabelMap: Record<QaCurationEvent['action'], string> = {
        add: '新增生效',
        update: '合并补充',
        supersede: '覆盖旧规则',
        auto_expire: '到期下架',
        rollback: '已回滚',
        doc_conflict_archive: '文档冲突归档'
      };
      const lines = [
        `🤖【AI 知识管家自动更新播报】`,
        `来源：${params.sourceLabel}（${config.mode === 'full_auto' ? '全自动生效模式' : '高敏守门模式'}）`,
        ...eventsToNotify.slice(0, 6).map(ev => {
          const riskBadge = ev.riskLevel === 'high' ? '·高敏感' : '';
          return `• [${actionLabelMap[ev.action]}${riskBadge}] ${ev.afterSnapshot?.question ?? ev.summary}\n  说明：${ev.reason || ev.summary}`;
        }),
        `如需撤回或调整，打开中控台「AI 自治 Q&A → AI 自治动态」即可一键回滚。`
      ];
      const alertRes = await this.feishuClient.sendOpsAlert(lines.join('\n')).catch(() => ({
        ok: false
      }));
      if (alertRes.ok) {
        notifiedFeishu = true;
        await this.knowledgeRepo.markCurationEventsNotified(eventsToNotify.map(e => e.id));
        for (const ev of eventsToNotify) ev.notifiedFeishu = true;
      }
    }

    const summary = buildRunSummary({
      added,
      updated,
      superseded,
      drafted,
      ignored,
      expired: 0
    });

    return {
      added,
      updated,
      superseded,
      drafted,
      ignored,
      expired: 0,
      notifiedFeishu,
      events,
      summary
    };
  }

  /**
   * Launches Q&A transcript / rich image-bearing document digestion as a non-blocking
   * background task tracked live in the top-bar Task Center.
   */
  startQaTranscriptIngestTask(
    input: IngestQaTranscriptInput,
    options?: {
      resumeCheckpoint?: QaIngestCheckpoint;
      parentTaskId?: string | null;
      titleOverride?: string;
    }
  ): BackgroundTaskSummary {
    const sourceLabel = input.sourceLabel?.trim() || '聊天记录 / 带图文档';
    const rawTranscript = (input.transcript ?? '').trim();
    const inlineImgCount = (rawTranscript.match(/!\[[^\]]*\]\(\/api\/media\//g) ?? []).length;
    const approxImgCount = Math.max(input.attachments?.length ?? 0, inlineImgCount);

    const handle = this.taskManager.createTask({
      kind: 'qa_ingest',
      title: options?.titleOverride || `投喂消化 · ${sourceLabel}`,
      stage: options?.resumeCheckpoint ? '断点续跑准备' : '准备任务',
      currentStep: options?.resumeCheckpoint
        ? '正在加载上次断点缓存（复用已识图结果与已完成批次）…'
        : `正在读取正文（${rawTranscript.length} 字）与 ${approxImgCount} 张图片…`,
      progress: 2,
      cancellable: true,
      parentTaskId: options?.parentTaskId ?? null,
      meta: {
        sourceLabel,
        scopeTag: input.scopeTag?.trim() || '通用',
        chars: rawTranscript.length,
        images: approxImgCount,
        model: this.qaDistiller.getLlmConfig().model || '离线规则',
        ...(options?.resumeCheckpoint ? { mode: '仅重试失败/未完成项' } : {})
      },
      checkpoint: options?.resumeCheckpoint
    });

    void this.ingestQaTranscript(input, handle, options?.resumeCheckpoint, options?.parentTaskId).catch(
      () => {
        // Errors are already recorded on `handle.fail(...)` inside `ingestQaTranscript`
      }
    );

    return handle.snapshot();
  }

  /**
   * Unified 1-click partial retry / checkpoint resume entry point for the Task Center.
   * Reuses completed results and ONLY retries failed or unfinished items!
   */
  async retryBackgroundTask(taskId: string): Promise<BackgroundTaskSummary> {
    const summary = this.taskManager.getTaskSummary(taskId);
    if (!summary) {
      throw new Error('未找到对应的后台任务记录');
    }
    if (summary.status === 'running' || summary.status === 'queued') {
      throw new Error('该任务仍在运行中，请等待结束或先中止后再重试');
    }

    if (summary.kind === 'qa_ingest') {
      const ckpt = this.taskManager.getCheckpoint<QaIngestCheckpoint>(taskId);
      if (!ckpt || ckpt.version !== 1 || !ckpt.input) {
        throw new Error('该历史任务未保留断点快照，请重新发起投喂');
      }
      const sourceLabel = ckpt.input.sourceLabel?.trim() || '聊天记录 / 带图文档';
      const baseTitle = summary.title.replace(/^补跑失败项 ·\s*/, '');
      return this.startQaTranscriptIngestTask(ckpt.input, {
        resumeCheckpoint: ckpt,
        parentTaskId: taskId,
        titleOverride: `补跑失败项 · ${baseTitle.replace(/^投喂消化 ·\s*/, '') || sourceLabel}`
      });
    }

    if (summary.kind === 'doc_reclassify' || summary.kind === 'feishu_doc_sync') {
      const prevTaskIds = new Set(this.taskManager.listTasks().tasks.map(t => t.id));
      await this.startReclassifyAutoDocs({ onlyFailed: true });
      const created = this.taskManager
        .listTasks()
        .tasks.find(t => !prevTaskIds.has(t.id) && t.kind === 'doc_reclassify');
      if (created) return created;
      const latest = this.taskManager.listTasks().tasks[0];
      if (!latest) throw new Error('未能启动失败文档重试任务');
      return latest;
    }

    if (summary.kind === 'docs_reembed') {
      const ckpt = this.taskManager.getCheckpoint<DocsReembedCheckpoint>(taskId);
      if (!ckpt || ckpt.version !== 1) {
        throw new Error('该向量重算任务没有可续跑的失败项快照');
      }
      const completedSet = new Set(ckpt.completedDocIds);
      const retryDocIds = [
        ...new Set([
          ...ckpt.failedDocIds,
          ...ckpt.targetDocIds.filter(id => !completedSet.has(id))
        ])
      ];
      if (retryDocIds.length === 0) {
        throw new Error('该任务已无待重试文档');
      }
      return this.startReembedDocsTask({
        onlyDocIds: retryDocIds,
        parentTaskId: taskId,
        titleOverride: `补跑失败向量重算（${retryDocIds.length} 篇）`
      });
    }

    throw new Error('当前任务类型暂不支持局部重试，请重新发起');
  }

  /**
   * Ingests any pasted WeChat/WeCom/Feishu chat log, ops note, rich document (with embedded
   * `/api/media/...` images), or uploaded screenshots straight through the multimodal AI Curator.
   * Supports checkpointed incremental saving & 1-click partial retry of failed images/batches!
   */
  async ingestQaTranscript(
    input: IngestQaTranscriptInput,
    externalHandle?: BackgroundTaskHandle,
    resumeCheckpoint?: QaIngestCheckpoint,
    parentTaskId?: string | null
  ): Promise<QaCurationRunResult> {
    const sourceLabel = input.sourceLabel?.trim() || '聊天记录一键投喂';
    const rawTranscript = (input.transcript ?? '').trim();
    const taskHandle =
      externalHandle ??
      this.taskManager.createTask({
        kind: 'qa_ingest',
        title: `投喂消化 · ${sourceLabel}`,
        stage: '准备任务',
        currentStep: `正在读取正文（${rawTranscript.length} 字）…`,
        progress: 2,
        cancellable: true,
        meta: {
          sourceLabel,
          scopeTag: input.scopeTag?.trim() || '通用',
          chars: rawTranscript.length,
          model: this.qaDistiller.getLlmConfig().model || '离线规则'
        }
      });

    // Working checkpoint persisted incrementally after every image and batch
    const visualDescByUrl = new Map<string, string>(
      Object.entries(resumeCheckpoint?.visualDescByUrl ?? {})
    );
    const attemptedImageSet = new Set<string>(resumeCheckpoint?.attemptedImageUrls ?? []);
    const failedImageSet = new Set<string>(resumeCheckpoint?.failedImageUrls ?? []);
    const completedBatchSet = new Set<number>(resumeCheckpoint?.completedBatchIndices ?? []);
    const failedBatchMap = new Map<number, string>(
      (resumeCheckpoint?.failedBatches ?? []).map(b => [b.index, b.error])
    );

    const buildCheckpointSnapshot = (totalBatches: number): QaIngestCheckpoint => ({
      version: 1,
      input: {
        transcript: rawTranscript,
        attachments: input.attachments ?? [],
        sourceLabel,
        scopeTag: input.scopeTag?.trim() || '通用'
      },
      visualDescByUrl: Object.fromEntries(visualDescByUrl.entries()),
      attemptedImageUrls: [...attemptedImageSet],
      failedImageUrls: [...failedImageSet],
      completedBatchIndices: [...completedBatchSet].sort((a, b) => a - b),
      failedBatches: [...failedBatchMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([index, error]) => ({ index, error })),
      totalBatches
    });

    const syncCheckpoint = (
      totalBatches: number,
      opts?: { immediate?: boolean; markRetryableIfPending?: boolean }
    ) => {
      const ckpt = buildCheckpointSnapshot(totalBatches);
      const remainingBatches = Math.max(0, totalBatches - completedBatchSet.size);
      const failedImgs = failedImageSet.size;
      const totalRemaining = remainingBatches + failedImgs;
      let retryLabel: string | null = null;
      if (remainingBatches > 0 && failedImgs > 0) {
        retryLabel = `仅重试失败项（${remainingBatches} 批 · ${failedImgs} 图）`;
      } else if (remainingBatches > 0) {
        retryLabel =
          failedBatchMap.size > 0
            ? `仅重试失败项（${remainingBatches} 批）`
            : `断点续跑（剩余 ${remainingBatches} 批）`;
      } else if (failedImgs > 0) {
        retryLabel = `仅重试失败图片（${failedImgs} 张）`;
      }

      taskHandle.setRetryState(
        {
          checkpoint: ckpt,
          ...(opts?.markRetryableIfPending
            ? {
                retryable: totalRemaining > 0,
                retryLabel: totalRemaining > 0 ? retryLabel : null,
                failedItemsCount: totalRemaining
              }
            : {})
        },
        Boolean(opts?.immediate)
      );
      return { ckpt, remainingBatches, failedImgs, totalRemaining, retryLabel };
    };

    try {
      const tags = (await this.knowledgeRepo.listTags()).map(t => t.name);
      const nowIso = new Date().toISOString();
      const llmCfg = this.qaDistiller.getLlmConfig();

      // Persist initial checkpoint immediately so even an early restart can resume cleanly
      syncCheckpoint(resumeCheckpoint?.totalBatches ?? 0, { immediate: true });

      // 1. Collect deduplicated attachments from explicit uploads AND local `/api/media/<id>` embeds in transcript
      const attByUrl = new Map<string, MessageAttachment>();
      for (const att of input.attachments ?? []) {
        const cleanUrl = att.url?.trim();
        if (!cleanUrl || attByUrl.has(cleanUrl)) continue;
        attByUrl.set(cleanUrl, att);
      }

      const localMediaRe = /!\[([^\]]*)\]\((<[^>]+>|\/api\/media\/[a-zA-Z0-9_-]+(?:#video)?)\)/g;
      if (this.mediaStore && rawTranscript) {
        for (const m of rawTranscript.matchAll(localMediaRe)) {
          const rawUrl = (m[2] ?? '').replace(/^<|>$/g, '').trim();
          const urlWithoutHash = rawUrl.replace(/#.*$/, '');
          if (!urlWithoutHash || attByUrl.has(urlWithoutHash)) continue;
          const stored = await this.mediaStore.resolveLocalUrl(urlWithoutHash).catch(() => null);
          if (stored) {
            attByUrl.set(urlWithoutHash, this.mediaStore.toAttachment(stored));
          }
        }
      }

      const allAttachments = [...attByUrl.values()].slice(0, 60);
      const llmEnabled = this.qaDistiller.isLlmConfigured();
      let llmHost = '';
      if (llmCfg.baseUrl) {
        try {
          llmHost = new URL(llmCfg.baseUrl).host;
        } catch {
          llmHost = llmCfg.baseUrl.slice(0, 40);
        }
      }

      taskHandle.mergeMeta({
        chars: rawTranscript.length,
        images: allAttachments.length,
        model: llmEnabled ? llmCfg.model : '离线规则',
        gateway: llmHost || 'local'
      });
      taskHandle.debug(
        'parse',
        `输入解析完毕：正文 ${rawTranscript.length} 字，关联图片 ${allAttachments.length} 张`,
        `scopeTag=${input.scopeTag?.trim() || '通用'} · LLM=${llmEnabled ? `${llmCfg.model} @ ${llmHost}` : '未配置（离线规则模式）'}`
      );

      // 2. Transcribe attached/embedded images (checkpoint-aware: skips already-analyzed images!)
      const visionTargets = allAttachments.slice(0, 16);
      const pendingVisionTargets = visionTargets.filter(att => !attemptedImageSet.has(att.url));
      const cachedVisionCount = visionTargets.length - pendingVisionTargets.length;
      const newlyDescribedImageUrls = new Set<string>();

      if (resumeCheckpoint && cachedVisionCount > 0) {
        taskHandle.info(
          'vision',
          `[断点复用] 已复用 ${cachedVisionCount}/${visionTargets.length} 张识图缓存，${
            pendingVisionTargets.length > 0
              ? `本次仅补跑失败/未完成的 ${pendingVisionTargets.length} 张`
              : '跳过重复识图阶段'
          }`
        );
      }

      if (this.mediaStore && pendingVisionTargets.length > 0 && llmEnabled) {
        taskHandle.setProgress({
          stage: '多模态识图',
          currentStep: `准备识图 0/${pendingVisionTargets.length} 张（并行度 2）`,
          completedItems: 0,
          totalItems: pendingVisionTargets.length,
          progress: 6
        });
        taskHandle.info(
          'vision',
          `开始多模态识图：待识别 ${pendingVisionTargets.length} 张${allAttachments.length > 16 ? `（文档共 ${allAttachments.length} 张，其余原图仍会完整保留在出处中）` : ''}`
        );

        let nextIdx = 0;
        let finishedVision = 0;
        let consecutiveFailures = 0;
        let circuitBroken = false;
        const concurrency = 2;

        const runWorker = async () => {
          while (!circuitBroken && !taskHandle.isCancelled()) {
            const idx = nextIdx;
            if (idx >= pendingVisionTargets.length) break;
            nextIdx += 1;

            const att = pendingVisionTargets[idx]!;
            const sizeKb = att.sizeBytes ? `${Math.max(1, Math.round(att.sizeBytes / 1024))}KB` : '未知大小';
            taskHandle.setProgress({
              stage: '多模态识图',
              currentStep: `正在识图 (${finishedVision + 1}/${pendingVisionTargets.length})：${att.filename}`,
              completedItems: finishedVision,
              totalItems: pendingVisionTargets.length,
              progress: 6 + Math.round((finishedVision / Math.max(1, pendingVisionTargets.length)) * 28)
            });
            taskHandle.debug(
              'vision',
              `[${idx + 1}/${pendingVisionTargets.length}] 开始调用多模态模型分析「${att.filename}」（${sizeKb}）`
            );

            const t0 = Date.now();
            try {
              const desc = await this.qaDistiller.analyzeMediaForChatMessage(
                this.mediaStore!,
                [att],
                rawTranscript.slice(0, 260) || sourceLabel,
                taskHandle.signal
              );
              const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
              consecutiveFailures = 0;
              attemptedImageSet.add(att.url);
              failedImageSet.delete(att.url);
              if (desc.trim()) {
                visualDescByUrl.set(att.url, desc.trim());
                newlyDescribedImageUrls.add(att.url);
                taskHandle.info(
                  'vision',
                  `[${idx + 1}/${pendingVisionTargets.length}] 识图完成「${att.filename}」（${elapsed}s）`,
                  desc.trim()
                );
              } else {
                taskHandle.debug(
                  'vision',
                  `[${idx + 1}/${pendingVisionTargets.length}]「${att.filename}」无额外文字信息（${elapsed}s），仍保留原图出处`
                );
              }
              syncCheckpoint(resumeCheckpoint?.totalBatches ?? 0, { immediate: false });
            } catch (err) {
              if (taskHandle.isCancelled()) break;
              const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
              const errMsg = formatLlmUpstreamError(err);
              consecutiveFailures += 1;
              failedImageSet.add(att.url);
              console.warn(
                `[ingestQaTranscript] vision analysis skipped for "${att.filename}": ${errMsg}`
              );
              taskHandle.warn(
                'vision',
                `[${idx + 1}/${pendingVisionTargets.length}] 识图跳过「${att.filename}」（${elapsed}s，原图已保留）：${errMsg}`
              );
              if (isNonSplittableUpstreamOutage(err) || consecutiveFailures >= 2) {
                circuitBroken = true;
                for (let rem = nextIdx; rem < pendingVisionTargets.length; rem += 1) {
                  const remAtt = pendingVisionTargets[rem];
                  if (remAtt && !attemptedImageSet.has(remAtt.url)) {
                    failedImageSet.add(remAtt.url);
                  }
                }
                taskHandle.warn(
                  'vision',
                  '触发识图熔断保护：上游多模态接口暂不可用或连续报错，跳过剩余图片识图，直接进入文本提炼（所有原图仍会挂到对应 Q&A 出处中）'
                );
              }
              syncCheckpoint(resumeCheckpoint?.totalBatches ?? 0, { immediate: false });
            } finally {
              finishedVision += 1;
              taskHandle.setProgress({
                stage: '多模态识图',
                currentStep: `识图进度 ${finishedVision}/${pendingVisionTargets.length}`,
                completedItems: finishedVision,
                totalItems: pendingVisionTargets.length,
                progress: 6 + Math.round((finishedVision / Math.max(1, pendingVisionTargets.length)) * 28)
              });
            }
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(concurrency, pendingVisionTargets.length) }, () =>
            runWorker()
          )
        );
      }

      if (taskHandle.isCancelled()) {
        syncCheckpoint(resumeCheckpoint?.totalBatches ?? 0, {
          immediate: true,
          markRetryableIfPending: true
        });
        taskHandle.markCancelled('任务在识图阶段已由用户中止（已保存识图缓存，可随时断点续跑）');
        return {
          added: 0,
          updated: 0,
          superseded: 0,
          drafted: 0,
          ignored: 0,
          expired: 0,
          notifiedFeishu: false,
          events: [],
          summary: '任务已中止'
        };
      }

      // 3. Build structured SourceChatMessage list preserving line-level timestamps, speakers AND image provenance
      const structuredMessages: SourceChatMessage[] = [];
      const referencedUrls = new Set<string>();

      if (rawTranscript) {
        const parsedLines = parseTranscriptToMessages(rawTranscript);

        for (const msg of parsedLines) {
          const lineAttachments: MessageAttachment[] = [];
          const lineVisualNotes: string[] = [];
          const stripped = msg.content.replace(
            localMediaRe,
            (_full, rawAlt: string, rawTarget: string) => {
              const cleanUrl = rawTarget.replace(/^<|>$/g, '').replace(/#.*$/, '').trim();
              const att = attByUrl.get(cleanUrl);
              if (att) {
                referencedUrls.add(cleanUrl);
                if (!lineAttachments.some(a => a.url === att.url)) {
                  lineAttachments.push(att);
                }
                const visual = visualDescByUrl.get(att.url);
                const label = rawAlt.trim() || att.filename || '文档图片';
                if (visual) {
                  const note = `[图片「${label}」识别内容：${visual}]`;
                  lineVisualNotes.push(note);
                  return note;
                }
                return '';
              }
              return '';
            }
          );

          const cleanedContent = stripped.replace(/\n{3,}/g, '\n\n').trim();
          if (cleanedContent) {
            structuredMessages.push({
              ...msg,
              content: cleanedContent,
              ...(lineAttachments.length > 0 ? { attachments: lineAttachments } : {})
            });
          } else if (lineAttachments.length > 0) {
            const prev = structuredMessages[structuredMessages.length - 1];
            if (prev) {
              const merged = [...(prev.attachments ?? [])];
              for (const att of lineAttachments) {
                if (!merged.some(a => a.url === att.url)) merged.push(att);
              }
              prev.attachments = merged;
              if (lineVisualNotes.length > 0) {
                prev.content = `${prev.content}\n${lineVisualNotes.join('\n')}`;
              } else if (llmEnabled) {
                const labels = lineAttachments.map(a => a.filename || '示例图').join('、');
                prev.content = `${prev.content} [附带示例图：${labels}]`;
              }
            } else {
              const labels = lineAttachments.map(a => a.filename || '文档图片').join('、');
              structuredMessages.push({
                ...msg,
                senderName: msg.senderName || sourceLabel,
                sentAt: msg.sentAt ?? nowIso,
                content:
                  lineVisualNotes.length > 0 ? lineVisualNotes.join('\n') : `[附带图片：${labels}]`,
                attachments: lineAttachments
              });
            }
          }
        }
      }

      // Add standalone uploaded/pasted images not already referenced inline in transcript
      let extraImgIdx = 0;
      for (const att of allAttachments) {
        if (referencedUrls.has(att.url)) continue;
        extraImgIdx += 1;
        const visual = visualDescByUrl.get(att.url);
        structuredMessages.push({
          messageId: `ingest_img_${extraImgIdx}`,
          senderName: sourceLabel,
          sentAt: nowIso,
          content: visual
            ? `[图片「${att.filename}」识别内容] ${visual}`
            : `[上传图片：${att.filename}]`,
          attachments: [att]
        });
      }

      // 4. Deterministic batching + checkpointed per-batch extraction AND immediate DB curation!
      const totalChars = structuredMessages.reduce((acc, m) => acc + m.content.length, 0);
      const batches: SourceChatMessage[][] =
        structuredMessages.length === 0
          ? []
          : llmEnabled && (structuredMessages.length > 30 || totalChars > 3800)
            ? splitMessagesIntoDocumentBatches(structuredMessages)
            : [structuredMessages];

      taskHandle.mergeMeta({
        lines: structuredMessages.length,
        batches: batches.length
      });
      syncCheckpoint(batches.length, { immediate: true });

      if (batches.length === 0) {
        const emptySummary =
          allAttachments.length > 0
            ? `已解析 ${allAttachments.length} 张图片，但 AI 未在内容中发现可复用的有效问答（闲聊/无业务信息已过滤）`
            : 'AI 未在这段记录中发现可复用的有效问答（闲聊/个案已自动过滤）';
        const emptyResult: QaCurationRunResult = {
          added: 0,
          updated: 0,
          superseded: 0,
          drafted: 0,
          ignored: 0,
          expired: 0,
          notifiedFeishu: false,
          events: [],
          summary: emptySummary
        };
        taskHandle.complete(emptySummary, emptyResult);
        return emptyResult;
      }

      // If retried images yielded new visual OCR text, re-enable any batch that references those images
      if (resumeCheckpoint && newlyDescribedImageUrls.size > 0) {
        for (let bIdx = 0; bIdx < batches.length; bIdx += 1) {
          if (!completedBatchSet.has(bIdx)) continue;
          const hasNewVisual = batches[bIdx]!.some(m =>
            (m.attachments ?? []).some(a => newlyDescribedImageUrls.has(a.url))
          );
          if (hasNewVisual) {
            completedBatchSet.delete(bIdx);
          }
        }
      }

      const pendingBatchIndices = batches
        .map((_, idx) => idx)
        .filter(idx => !completedBatchSet.has(idx));

      if (resumeCheckpoint && completedBatchSet.size > 0) {
        taskHandle.info(
          'extract',
          `[断点复用] 全文共 ${batches.length} 批，已跳过 ${completedBatchSet.size} 个成功批次，本次仅补跑 ${pendingBatchIndices.length} 批（第 ${pendingBatchIndices.map(i => i + 1).join('、')} 批）`
        );
      } else if (batches.length > 1) {
        taskHandle.info(
          'extract',
          `文档共 ${structuredMessages.length} 行 / ${totalChars} 字，已按章节/问答边界切分为 ${batches.length} 个批次（每批完成即刻入库，失败可局部续跑）`
        );
      }

      let totalAdded = 0;
      let totalUpdated = 0;
      let totalSuperseded = 0;
      let totalDrafted = 0;
      let totalIgnored = 0;
      const allEvents: QaCurationEvent[] = [];
      let firstBatchErr: unknown = null;
      let succeededBatchesThisRun = 0;
      let processedPendingCount = 0;

      for (const bIdx of pendingBatchIndices) {
        if (taskHandle.isCancelled()) {
          const state = syncCheckpoint(batches.length, {
            immediate: true,
            markRetryableIfPending: true
          });
          const partialSummary = buildRunSummary({
            added: totalAdded,
            updated: totalUpdated,
            superseded: totalSuperseded,
            drafted: totalDrafted,
            ignored: totalIgnored,
            expired: 0
          });
          taskHandle.markCancelled(
            `已中止（累计完成 ${completedBatchSet.size}/${batches.length} 批 · ${partialSummary}，可点击「${state.retryLabel || '断点续跑'}」继续）`
          );
          return {
            added: totalAdded,
            updated: totalUpdated,
            superseded: totalSuperseded,
            drafted: totalDrafted,
            ignored: totalIgnored,
            expired: 0,
            notifiedFeishu: false,
            events: allEvents,
            summary: partialSummary
          };
        }

        const batch = batches[bIdx]!;
        const batchChars = batch.reduce((acc, m) => acc + m.content.length, 0);
        const previewLine = batch[0]?.content.trim() ?? '';
        const batchBasePct =
          36 + Math.round((processedPendingCount / Math.max(1, pendingBatchIndices.length)) * 60);
        const batchSpanPct = Math.max(
          2,
          Math.round(60 / Math.max(1, pendingBatchIndices.length))
        );

        taskHandle.setProgress({
          stage: batches.length > 1 ? `AI 提炼入库 (${bIdx + 1}/${batches.length})` : 'AI 提炼 Q&A',
          currentStep:
            batches.length > 1
              ? `正在提炼第 ${bIdx + 1}/${batches.length} 批（${batch.length} 行 · ${batchChars} 字）`
              : `正在提炼通用 Q&A（${batch.length} 行 · ${batchChars} 字）`,
          completedItems: completedBatchSet.size,
          totalItems: batches.length,
          progress: batchBasePct
        });
        taskHandle.info(
          'extract',
          batches.length > 1
            ? `正在提炼第 ${bIdx + 1}/${batches.length} 批（${batch.length} 行 · ${batchChars} 字）`
            : `开始提炼 Q&A（${batch.length} 行 · ${batchChars} 字）`,
          previewLine ? `起始内容：「${previewLine}」 · 模型=${llmEnabled ? llmCfg.model : '离线规则'}` : undefined
        );

        const batchStart = Date.now();
        try {
          const batchTranscript = batch.map(m => m.content).join('\n');
          const batchCandidates = await this.qaDistiller.extractCandidatesFromTranscript({
            transcript: batchTranscript || rawTranscript,
            messages: batch,
            defaultScopeTag: input.scopeTag?.trim() || '通用',
            availableTags: tags,
            sourceLabel,
            maxCandidates: llmEnabled ? 12 : 60,
            processAllMessages: false,
            shouldAbort: () => taskHandle.isCancelled(),
            abortSignal: taskHandle.signal,
            onProgress: ev => {
              taskHandle.log(ev.level, ev.stage, ev.message, ev.detail);
              if (ev.level === 'warn') {
                taskHandle.setProgress({ currentStep: ev.message });
              }
            }
          });

          if (taskHandle.isCancelled()) continue;

          taskHandle.info(
            'extract',
            `第 ${bIdx + 1}/${batches.length} 批提炼完成（${((Date.now() - batchStart) / 1000).toFixed(1)}s），识别出 ${batchCandidates.length} 条候选 Q&A`,
            batchCandidates.length > 0
              ? batchCandidates.map(c => `• ${c.question}`).join('\n')
              : '本批无需要入库的通用 Q&A'
          );

          if (batchCandidates.length > 0) {
            const batchCurated = await this.curateCandidates({
              candidates: batchCandidates,
              sourceKind: 'transcript_paste',
              sourceLabel,
              skipFeishuAlert: true,
              taskHandle,
              progressBase: batchBasePct + Math.round(batchSpanPct * 0.5),
              progressSpan: Math.max(1, Math.round(batchSpanPct * 0.5))
            });
            totalAdded += batchCurated.added;
            totalUpdated += batchCurated.updated;
            totalSuperseded += batchCurated.superseded;
            totalDrafted += batchCurated.drafted;
            totalIgnored += batchCurated.ignored;
            allEvents.push(...batchCurated.events);
          }

          completedBatchSet.add(bIdx);
          failedBatchMap.delete(bIdx);
          succeededBatchesThisRun += 1;
          processedPendingCount += 1;
          syncCheckpoint(batches.length, { immediate: true });
          taskHandle.setProgress({
            completedItems: completedBatchSet.size,
            totalItems: batches.length,
            progress: Math.min(98, batchBasePct + batchSpanPct)
          });
        } catch (err) {
          if (taskHandle.isCancelled()) continue;
          if (!firstBatchErr) firstBatchErr = err;
          const errMsg = formatLlmUpstreamError(err);
          failedBatchMap.set(bIdx, errMsg);
          processedPendingCount += 1;
          taskHandle.error(
            'extract',
            `第 ${bIdx + 1}/${batches.length} 批提炼失败（已记入断点，稍后可一键仅补跑该批）：${errMsg}`
          );
          syncCheckpoint(batches.length, { immediate: true, markRetryableIfPending: true });

          if (isNonSplittableUpstreamOutage(err)) {
            taskHandle.warn(
              'extract',
              '检测到上游账号池或额度不可用，已暂停剩余批次，已成功入库的批次已安全保存，稍后可一键「断点续跑」'
            );
            break;
          }
        }
      }

      // Send one consolidated Feishu ops alert for high-risk/superseding events (if configured)
      let notifiedFeishu = false;
      if (allEvents.length > 0) {
        const config = await this.getQaAutopilotConfig();
        const eventsToNotify = allEvents.filter(ev => {
          if (config.notifyFeishuOnAllAuto) return true;
          if (config.notifyFeishuOnHighRisk && (ev.riskLevel === 'high' || ev.action === 'supersede')) {
            return true;
          }
          return false;
        });
        if (eventsToNotify.length > 0) {
          const actionLabelMap: Record<QaCurationEvent['action'], string> = {
            add: '新增生效',
            update: '合并补充',
            supersede: '覆盖旧规则',
            auto_expire: '到期下架',
            rollback: '已回滚',
            doc_conflict_archive: '文档冲突归档'
          };
          const lines = [
            `🤖【AI 知识管家自动更新播报】`,
            `来源：${sourceLabel}（${config.mode === 'full_auto' ? '全自动生效模式' : '高敏守门模式'}）`,
            ...eventsToNotify.slice(0, 6).map(ev => {
              const riskBadge = ev.riskLevel === 'high' ? '·高敏感' : '';
              return `• [${actionLabelMap[ev.action]}${riskBadge}] ${ev.afterSnapshot?.question ?? ev.summary}\n  说明：${ev.reason || ev.summary}`;
            }),
            `如需撤回或调整，打开中控台「AI 自治 Q&A → AI 自治动态」即可一键回滚。`
          ];
          const alertRes = await this.feishuClient.sendOpsAlert(lines.join('\n')).catch(() => ({
            ok: false
          }));
          if (alertRes.ok) {
            notifiedFeishu = true;
            await this.knowledgeRepo.markCurationEventsNotified(eventsToNotify.map(e => e.id));
            for (const ev of eventsToNotify) ev.notifiedFeishu = true;
          }
        }
      }

      const finalState = syncCheckpoint(batches.length, {
        immediate: true,
        markRetryableIfPending: true
      });
      const baseSummary =
        allEvents.length === 0 && totalIgnored === 0
          ? allAttachments.length > 0
            ? `已解析 ${allAttachments.length} 张图片，但 AI 未在内容中发现可复用的有效问答（闲聊/无业务信息已过滤）`
            : 'AI 未在这段记录中发现可复用的有效问答（闲聊/个案已自动过滤）'
          : buildRunSummary({
              added: totalAdded,
              updated: totalUpdated,
              superseded: totalSuperseded,
              drafted: totalDrafted,
              ignored: totalIgnored,
              expired: 0
            });

      const result: QaCurationRunResult = {
        added: totalAdded,
        updated: totalUpdated,
        superseded: totalSuperseded,
        drafted: totalDrafted,
        ignored: totalIgnored,
        expired: 0,
        notifiedFeishu,
        events: allEvents,
        summary:
          finalState.remainingBatches > 0
            ? `已完成 ${completedBatchSet.size}/${batches.length} 批（${baseSummary}），另有 ${finalState.remainingBatches} 批失败/未完，可点击「${finalState.retryLabel || '仅重试失败项'}」单独补跑`
            : baseSummary
      };

      if (finalState.remainingBatches > 0 && succeededBatchesThisRun === 0 && completedBatchSet.size === 0 && firstBatchErr) {
        const cleanErr = formatLlmUpstreamError(firstBatchErr);
        taskHandle.fail(cleanErr);
        if (!externalHandle) throw firstBatchErr;
        return result;
      }

      if (finalState.totalRemaining === 0) {
        this.taskManager.markParentRetried(parentTaskId, taskHandle.id);
      }
      taskHandle.complete(result.summary, result);
      return result;
    } catch (err) {
      const cleanErr = formatLlmUpstreamError(err);
      const rawDetail =
        err instanceof Error && err.message !== cleanErr ? err.message.slice(0, 600) : null;
      syncCheckpoint(resumeCheckpoint?.totalBatches ?? 0, {
        immediate: true,
        markRetryableIfPending: true
      });
      taskHandle.fail(cleanErr, rawDetail);
      throw err;
    }
  }

  /**
   * Archives expired temporary notices (`expires_at <= NOW()`) and records rollbackable audit events.
   */
  async sweepExpiredQa(): Promise<{ expired: number; events: QaCurationEvent[] }> {
    const archivedList = await this.knowledgeRepo.archiveExpiredQa();
    const events: QaCurationEvent[] = [];
    for (const qa of archivedList) {
      const beforeSnap = toQaSnapshot(qa);
      const afterSnap: QaSnapshot = { ...beforeSnap, status: 'archived' };
      const ev = await this.knowledgeRepo.recordCurationEvent({
        action: 'auto_expire',
        sourceKind: 'scheduler',
        sourceLabel: '时效到期自动巡检',
        qaId: qa.id,
        previousQaId: qa.id,
        riskLevel: qa.riskLevel,
        summary: `临时通知到期已自动下架：${qa.question}`,
        reason: qa.expiresAt
          ? `设定的生效截止时间（${qa.expiresAt.slice(0, 16).replace('T', ' ')}）已到`
          : '临时有效期已结束',
        beforeSnapshot: beforeSnap,
        afterSnapshot: afterSnap
      });
      events.push(ev);
    }
    return { expired: archivedList.length, events };
  }

  /**
   * Triggers immediate patrol: archives expired notices + syncs all enabled `feishu_chat` sources.
   */
  async syncAllFeishuChatsNow(): Promise<QaCurationRunResult> {
    const taskHandle = this.taskManager.createTask({
      kind: 'feishu_chat_sync',
      title: '飞书监控群即时同步',
      stage: '巡检过期规则',
      currentStep: '正在清理过期临时通知并读取已绑定群聊…',
      cancellable: true
    });

    try {
      const expireRes = await this.sweepExpiredQa();
      if (expireRes.expired > 0) {
        taskHandle.info('expire', `已自动下架 ${expireRes.expired} 条过期临时 Q&A`);
      }
      const sources = (await this.knowledgeRepo.listSources()).filter(
        s => s.sourceType === 'feishu_chat' && s.enabled
      );
      taskHandle.setProgress({
        stage: '同步飞书群',
        currentStep: `共 ${sources.length} 个监控群待同步`,
        completedItems: 0,
        totalItems: sources.length,
        progress: sources.length > 0 ? 5 : 100
      });

      let added = 0;
      let updated = 0;
      let superseded = 0;
      let drafted = 0;
      let ignored = 0;
      let notifiedFeishu = false;
      const events: QaCurationEvent[] = [...expireRes.events];

      for (let i = 0; i < sources.length; i += 1) {
        if (taskHandle.isCancelled()) {
          taskHandle.markCancelled(`已在第 ${i}/${sources.length} 个群中止同步`);
          break;
        }
        const src = sources[i]!;
        taskHandle.setProgress({
          stage: '同步飞书群',
          currentStep: `正在同步 (${i + 1}/${sources.length})：${src.name}`,
          completedItems: i,
          totalItems: sources.length,
          progress: 5 + Math.round(((i + 1) / Math.max(1, sources.length)) * 92)
        });
        const t0 = Date.now();
        try {
          const res = await this.syncKnowledgeSource(src.id);
          if (res.curation) {
            added += res.curation.added;
            updated += res.curation.updated;
            superseded += res.curation.superseded;
            drafted += res.curation.drafted;
            ignored += res.curation.ignored;
            notifiedFeishu = notifiedFeishu || res.curation.notifiedFeishu;
            events.push(...res.curation.events);
            taskHandle.info(
              'sync',
              `「${src.name}」同步完成（${((Date.now() - t0) / 1000).toFixed(1)}s）：${res.curation.summary}`
            );
          } else {
            taskHandle.debug(
              'sync',
              `「${src.name}」暂无新消息（${((Date.now() - t0) / 1000).toFixed(1)}s）`
            );
          }
        } catch (err) {
          taskHandle.error('sync', `「${src.name}」同步失败：${formatLlmUpstreamError(err)}`);
          throw err;
        }
      }

      const summary = buildRunSummary({
        added,
        updated,
        superseded,
        drafted,
        ignored,
        expired: expireRes.expired
      });
      const out: QaCurationRunResult = {
        added,
        updated,
        superseded,
        drafted,
        ignored,
        expired: expireRes.expired,
        notifiedFeishu,
        events,
        summary
      };
      if (!taskHandle.isCancelled()) {
        taskHandle.complete(summary, out);
      }
      return out;
    } catch (err) {
      taskHandle.fail(formatLlmUpstreamError(err));
      throw err;
    }
  }

  getFeishuChatBackfillStatus(): FeishuChatBackfillStatus {
    return { ...this.chatBackfillStatus };
  }

  cancelFeishuChatBackfill(): { ok: boolean } {
    if (!this.chatBackfillStatus.running) return { ok: false };
    this.chatBackfillAbort = true;
    return { ok: true };
  }

  /**
   * Starts a non-blocking historical backfill (`full` or `since_date`) for a bound Feishu group.
   * Fetches messages chronologically (oldest -> newest) with pagination and curates them in
   * overlapping batches so newer announcements naturally supersede older rules.
   */
  async startFeishuChatBackfill(
    sourceId: string,
    input: FeishuChatBackfillInput
  ): Promise<FeishuChatBackfillStatus> {
    if (this.chatBackfillStatus.running) {
      throw new Error(
        `当前正在回溯「${this.chatBackfillStatus.sourceName}」，请等待完成或先点击停止`
      );
    }

    const source = await this.knowledgeRepo.getSourceById(sourceId);
    if (!source) throw new Error('知识数据源不存在');
    if (source.sourceType !== 'feishu_chat') {
      throw new Error('仅飞书群聊数据源支持历史消息回溯');
    }

    if (input.mode === 'since_date' && !input.sinceDate?.trim()) {
      throw new Error('请选择回溯起始日期');
    }

    const sinceDate = input.mode === 'since_date' ? (input.sinceDate?.trim() ?? null) : null;
    this.chatBackfillAbort = false;
    this.chatBackfillStatus = {
      running: true,
      sourceId: source.id,
      sourceName: source.name,
      mode: input.mode,
      sinceDate,
      phase: 'fetching',
      fetchedMessages: 0,
      totalBatches: 0,
      processedBatches: 0,
      added: 0,
      updated: 0,
      superseded: 0,
      drafted: 0,
      ignored: 0,
      notifiedFeishu: false,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      lastError: '',
      summary: '正在按时间顺序拉取飞书群历史消息…'
    };

    const taskHandle = this.taskManager.createTask({
      kind: 'feishu_chat_backfill',
      title: `飞书群历史回溯 · ${source.name}`,
      stage: '拉取历史消息',
      currentStep: '正在按时间顺序拉取飞书群历史消息…',
      cancellable: true,
      meta: {
        sourceName: source.name,
        mode: input.mode,
        sinceDate: sinceDate ?? '全部历史',
        model: this.qaDistiller.getLlmConfig().model
      }
    });
    taskHandle.onCancel(() => {
      this.chatBackfillAbort = true;
    });

    void this.runFeishuChatBackfill(
      source.id,
      source.name,
      source.externalRef,
      source.scopeTag,
      source.syncCursor,
      input,
      taskHandle
    );
    return this.getFeishuChatBackfillStatus();
  }

  private async runFeishuChatBackfill(
    sourceId: string,
    sourceName: string,
    chatId: string,
    scopeTag: string,
    existingCursor: string | null,
    input: FeishuChatBackfillInput,
    taskHandle: BackgroundTaskHandle
  ): Promise<void> {
    try {
      const sinceIso = input.mode === 'since_date' ? (input.sinceDate?.trim() || null) : null;
      const untilIso = input.untilDate?.trim() || null;

      const messages = await this.feishuClient.listGroupChatMessagesPaginated({
        chatId,
        sinceIso,
        untilIso,
        maxMessages: input.maxMessages,
        onPage: count => {
          this.chatBackfillStatus.fetchedMessages = count;
          this.chatBackfillStatus.summary = `正在拉取历史消息：已获取 ${count} 条…`;
          taskHandle.setProgress({
            stage: '拉取历史消息',
            currentStep: `正在拉取历史消息：已获取 ${count} 条…`,
            meta: { fetchedMessages: count }
          });
        },
        shouldAbort: () => this.chatBackfillAbort || taskHandle.isCancelled()
      });

      this.chatBackfillStatus.fetchedMessages = messages.length;
      taskHandle.info('fetch', `历史消息拉取完成：共 ${messages.length} 条`);

      if (this.chatBackfillAbort || taskHandle.isCancelled()) {
        this.chatBackfillStatus.running = false;
        this.chatBackfillStatus.phase = 'cancelled';
        this.chatBackfillStatus.finishedAt = new Date().toISOString();
        this.chatBackfillStatus.summary = '已手动停止历史回溯';
        taskHandle.markCancelled('已手动停止历史回溯');
        return;
      }

      if (messages.length === 0) {
        await this.knowledgeRepo.updateSourceSyncState(sourceId, {
          lastError: '',
          touchSynced: true
        });
        this.chatBackfillStatus.running = false;
        this.chatBackfillStatus.phase = 'completed';
        this.chatBackfillStatus.finishedAt = new Date().toISOString();
        this.chatBackfillStatus.summary = '该时间范围内暂无可读取的文本消息';
        taskHandle.complete(this.chatBackfillStatus.summary);
        return;
      }

      // Chunk chronologically (oldest -> newest) with 4-message overlap so Q&A pairs across batch seams aren't lost
      const batchSize = Math.min(Math.max(input.batchSize || 45, 15), 80);
      const overlap = Math.min(4, Math.floor(batchSize / 4));
      const step = Math.max(10, batchSize - overlap);
      const batches: typeof messages[] = [];
      for (let i = 0; i < messages.length; i += step) {
        batches.push(messages.slice(i, i + batchSize));
        if (i + batchSize >= messages.length) break;
      }

      this.chatBackfillStatus.phase = 'curating';
      this.chatBackfillStatus.totalBatches = batches.length;
      this.chatBackfillStatus.processedBatches = 0;
      taskHandle.setProgress({
        stage: '分批提炼入库',
        currentStep: `已切分为 ${batches.length} 批，开始按时间顺序消化…`,
        completedItems: 0,
        totalItems: batches.length,
        progress: 12,
        meta: { batches: batches.length, fetchedMessages: messages.length }
      });

      const tags = (await this.knowledgeRepo.listTags()).map(t => t.name);
      const allEvents: QaCurationEvent[] = [];
      const rangeLabel =
        input.mode === 'full'
          ? '历史全量回溯'
          : `${sinceIso?.slice(0, 10) ?? ''} 起回溯`;
      const sourceLabel = `飞书群 · ${sourceName}`;

      for (let idx = 0; idx < batches.length; idx += 1) {
        if (this.chatBackfillAbort || taskHandle.isCancelled()) {
          this.chatBackfillStatus.running = false;
          this.chatBackfillStatus.phase = 'cancelled';
          this.chatBackfillStatus.finishedAt = new Date().toISOString();
          this.chatBackfillStatus.summary = `已在第 ${idx}/${batches.length} 批停止 · ${buildRunSummary({
            added: this.chatBackfillStatus.added,
            updated: this.chatBackfillStatus.updated,
            superseded: this.chatBackfillStatus.superseded,
            drafted: this.chatBackfillStatus.drafted,
            ignored: this.chatBackfillStatus.ignored,
            expired: 0
          })}`;
          taskHandle.markCancelled(this.chatBackfillStatus.summary);
          return;
        }

        const batch = batches[idx]!;
        taskHandle.setProgress({
          stage: '分批提炼入库',
          currentStep: `正在消化第 ${idx + 1}/${batches.length} 批（${batch.length} 条消息）…`,
          completedItems: idx,
          totalItems: batches.length,
          progress: 12 + Math.round(((idx + 0.5) / Math.max(1, batches.length)) * 84)
        });
        const enrichedBatch = await this.enrichFeishuChatMediaMessages(
          batch,
          { chatId, chatName: sourceName },
          12
        );
        const transcript = this.qaDistiller.formatFeishuMessages(
          enrichedBatch,
          enrichedBatch.length
        );
        const candidates = await this.qaDistiller.extractCandidatesFromTranscript({
          messages: enrichedBatch,
          transcript,
          defaultScopeTag: scopeTag || '通用',
          availableTags: tags,
          sourceLabel,
          maxCandidates: 10,
          shouldAbort: () => this.chatBackfillAbort || taskHandle.isCancelled(),
          onProgress: ev => taskHandle.log(ev.level, ev.stage, ev.message, ev.detail)
        });

        if (candidates.length > 0) {
          const batchResult = await this.curateCandidates({
            candidates,
            sourceKind: 'feishu_chat',
            sourceLabel,
            sourceRef: chatId,
            skipFeishuAlert: true,
            taskHandle,
            progressBase: 12 + Math.round((idx / Math.max(1, batches.length)) * 84),
            progressSpan: Math.max(1, Math.round(84 / Math.max(1, batches.length)))
          });
          this.chatBackfillStatus.added += batchResult.added;
          this.chatBackfillStatus.updated += batchResult.updated;
          this.chatBackfillStatus.superseded += batchResult.superseded;
          this.chatBackfillStatus.drafted += batchResult.drafted;
          this.chatBackfillStatus.ignored += batchResult.ignored;
          allEvents.push(...batchResult.events);
        }

        this.chatBackfillStatus.processedBatches = idx + 1;
        this.chatBackfillStatus.summary = `AI 分批消化中（${idx + 1}/${batches.length} 批）· ${buildRunSummary({
          added: this.chatBackfillStatus.added,
          updated: this.chatBackfillStatus.updated,
          superseded: this.chatBackfillStatus.superseded,
          drafted: this.chatBackfillStatus.drafted,
          ignored: this.chatBackfillStatus.ignored,
          expired: 0
        })}`;
        taskHandle.info(
          'backfill',
          `第 ${idx + 1}/${batches.length} 批完成：${this.chatBackfillStatus.summary}`
        );
      }

      // Advance syncCursor to the newest message so 15-min incremental sync seamlessly continues from here
      const latestSent = messages[messages.length - 1]?.sentAt ?? null;
      const shouldAdvanceCursor =
        latestSent &&
        (!existingCursor || Date.parse(latestSent) >= Date.parse(existingCursor));
      await this.knowledgeRepo.updateSourceSyncState(sourceId, {
        syncCursor: shouldAdvanceCursor ? latestSent : existingCursor,
        lastError: '',
        touchSynced: true
      });

      // Consolidated Feishu broadcast (1 crisp summary instead of per-batch spam!)
      const config = await this.getQaAutopilotConfig();
      const eventsToNotify = allEvents.filter(ev => {
        if (config.notifyFeishuOnAllAuto) return true;
        if (config.notifyFeishuOnHighRisk && (ev.riskLevel === 'high' || ev.action === 'supersede')) {
          return true;
        }
        return false;
      });
      if (eventsToNotify.length > 0) {
        const summaryLine = buildRunSummary({
          added: this.chatBackfillStatus.added,
          updated: this.chatBackfillStatus.updated,
          superseded: this.chatBackfillStatus.superseded,
          drafted: this.chatBackfillStatus.drafted,
          ignored: this.chatBackfillStatus.ignored,
          expired: 0
        });
        const lines = [
          `🤖【AI 知识管家历史回溯完成播报】`,
          `群聊：${sourceName}（${rangeLabel}，共扫描 ${messages.length} 条消息）`,
          `汇总：${summaryLine}`,
          ...eventsToNotify.slice(0, 6).map(
            ev => `• ${ev.summary}（${ev.reason || 'AI 自动入库'}）`
          ),
          `如需撤回或微调，打开中控台「AI 自治 Q&A → AI 自治动态」即可一键回滚。`
        ];
        const alertRes = await this.feishuClient.sendOpsAlert(lines.join('\n')).catch(() => ({
          ok: false
        }));
        if (alertRes.ok) {
          this.chatBackfillStatus.notifiedFeishu = true;
          await this.knowledgeRepo.markCurationEventsNotified(eventsToNotify.map(e => e.id));
        }
      }

      this.chatBackfillStatus.running = false;
      this.chatBackfillStatus.phase = 'completed';
      this.chatBackfillStatus.finishedAt = new Date().toISOString();
      this.chatBackfillStatus.summary = `共消化 ${messages.length} 条历史消息 · ${buildRunSummary({
        added: this.chatBackfillStatus.added,
        updated: this.chatBackfillStatus.updated,
        superseded: this.chatBackfillStatus.superseded,
        drafted: this.chatBackfillStatus.drafted,
        ignored: this.chatBackfillStatus.ignored,
        expired: 0
      })}`;
      taskHandle.complete(this.chatBackfillStatus.summary);
    } catch (err) {
      const msg = formatLlmUpstreamError(err);
      const batchHint =
        this.chatBackfillStatus.totalBatches > 0
          ? `（第 ${Math.min(this.chatBackfillStatus.processedBatches + 1, this.chatBackfillStatus.totalBatches)}/${this.chatBackfillStatus.totalBatches} 批）`
          : '';
      await this.knowledgeRepo
        .updateSourceSyncState(sourceId, { lastError: `${batchHint}${msg}` })
        .catch(() => {});
      this.chatBackfillStatus.running = false;
      this.chatBackfillStatus.phase = 'failed';
      this.chatBackfillStatus.finishedAt = new Date().toISOString();
      this.chatBackfillStatus.lastError = `${batchHint}${msg}`;
      this.chatBackfillStatus.summary = `回溯失败${batchHint}：${msg}`;
      taskHandle.fail(this.chatBackfillStatus.summary);
    }
  }

  /**
   * Learns automatically from a real human agent's reply in a student conversation.
   */
  async learnFromHumanReply(params: {
    conversationId: string;
    humanReply: string;
    sourceKind: 'human_reply' | 'wecom_servicer';
    sourceLabel: string;
    sourceRef?: string | null;
  }): Promise<QaCurationRunResult> {
    const config = await this.getQaAutopilotConfig();
    if (!config.enabled || !config.autoLearnFromHumanReplies) {
      return {
        added: 0,
        updated: 0,
        superseded: 0,
        drafted: 0,
        ignored: 0,
        expired: 0,
        notifiedFeishu: false,
        events: [],
        summary: '人工回复自动偷师已关闭'
      };
    }

    const recent = await this.conversationRepo.listMessages(params.conversationId, 8);
    const lastCustomerMsg = [...recent].reverse().find(m => m.role === 'customer');
    const recentSlice = recent.slice(-5);
    const snippet = recentSlice
      .map(m => `${m.role === 'customer' ? '学员' : '客服'}：${m.content.slice(0, 200)}`)
      .join('\n');
    const sourceMessages = recentSlice.map(m => ({
      messageId: m.id,
      senderName: m.role === 'customer' ? '学员' : m.role === 'human_agent' ? '人工运营' : 'AI 助手',
      sentAt: m.createdAt,
      content: m.content,
      attachments: m.attachments
    }));
    const tags = (await this.knowledgeRepo.listTags()).map(t => t.name);

    const candidate = await this.qaDistiller.extractCandidateFromHumanReply({
      customerQuestion: lastCustomerMsg?.content ?? '',
      humanReply: params.humanReply,
      conversationSnippet: snippet,
      sourceMessages,
      defaultScopeTag: '通用',
      availableTags: tags
    });

    if (!candidate) {
      return {
        added: 0,
        updated: 0,
        superseded: 0,
        drafted: 0,
        ignored: 1,
        expired: 0,
        notifiedFeishu: false,
        events: [],
        summary: '该人工回复为个案或寒暄，已自动忽略'
      };
    }

    return this.curateCandidates({
      candidates: [candidate],
      sourceKind: params.sourceKind,
      sourceLabel: params.sourceLabel,
      sourceRef: params.sourceRef ?? null
    });
  }

  /**
   * Self-healing: checks active Q&As similar to a newly synced official Feishu doc and
   * auto-archives entries that directly contradict the updated official doc.
   */
  async reconcileDocConflictsIfEnabled(doc: KnowledgeDoc): Promise<QaCurationEvent[]> {
    const config = await this.getQaAutopilotConfig();
    if (
      !config.enabled ||
      !config.autoReconcileDocConflicts ||
      !this.qaDistiller.isLlmConfigured()
    ) {
      return [];
    }

    const queryText = `${doc.title}\n${doc.summary || doc.contentMarkdown.slice(0, 400)}`;
    const emb = await this.embedder.embedOne(queryText);
    const similar = await this.knowledgeRepo.searchSimilarQaForCuration({
      query: doc.title,
      queryEmbedding: emb,
      limit: 5
    });
    const approvedCandidates = similar
      .filter(s => s.entry.status === 'approved')
      .map(s => s.entry);
    if (approvedCandidates.length === 0) return [];

    const conflicts = await this.qaDistiller.detectDocConflicts({
      docTitle: doc.title,
      docContent: doc.contentMarkdown,
      relatedQas: approvedCandidates
    });

    const events: QaCurationEvent[] = [];
    for (const conflict of conflicts) {
      const target = approvedCandidates.find(q => q.id === conflict.qaId);
      if (!target) continue;
      const beforeSnap = toQaSnapshot(target);
      const updated = await this.knowledgeRepo.updateQa(target.id, {
        status: 'archived',
        curatedReason: `与最新飞书文档《${doc.title}》口径冲突：${conflict.reason}`
      });
      if (!updated) continue;
      const ev = await this.knowledgeRepo.recordCurationEvent({
        action: 'doc_conflict_archive',
        sourceKind: 'doc_sync',
        sourceLabel: `飞书文档更新 · ${doc.title}`,
        qaId: target.id,
        previousQaId: target.id,
        riskLevel: target.riskLevel,
        summary: `文档冲突自动归档旧 Q&A：${target.question}`,
        reason: conflict.reason,
        beforeSnapshot: beforeSnap,
        afterSnapshot: toQaSnapshot(updated)
      });
      events.push(ev);
    }
    return events;
  }

  /**
   * 1-Click lossless rollback for any AI curation event (`add`, `update`, `supersede`,
   * `auto_expire`, `doc_conflict_archive`).
   */
  async rollbackCurationEvent(eventId: string): Promise<{
    event: QaCurationEvent;
    rollbackEvent: QaCurationEvent;
    revertedQa: QaEntry | null;
    restoredQa: QaEntry | null;
  }> {
    const ev = await this.knowledgeRepo.getCurationEventById(eventId);
    if (!ev) throw new Error('变更记录不存在');
    if (ev.action === 'rollback') throw new Error('回滚记录本身不可再次回滚');
    if (ev.rolledBackAt) throw new Error('该变更已经回滚过');

    let revertedQa: QaEntry | null = null;
    let restoredQa: QaEntry | null = null;

    if (ev.action === 'add') {
      if (ev.qaId) {
        revertedQa = await this.knowledgeRepo.updateQa(ev.qaId, {
          status: 'archived',
          curatedReason: '运营在 AI 自治动态中一键撤回下架'
        });
      }
    } else if (ev.action === 'update') {
      if (ev.qaId && ev.beforeSnapshot) {
        const snap = ev.beforeSnapshot;
        const emb = await this.embedder.embedOne(
          [snap.question, ...snap.altQuestions, snap.answer].join('\n')
        );
        restoredQa = await this.knowledgeRepo.updateQa(
          ev.qaId,
          {
            question: snap.question,
            altQuestions: snap.altQuestions,
            answer: snap.answer,
            scopeTag: snap.scopeTag,
            status: snap.status,
            riskLevel: snap.riskLevel,
            confidence: snap.confidence,
            autoManaged: snap.autoManaged,
            expiresAt: snap.expiresAt,
            sourceOccurredAt: snap.sourceOccurredAt,
            sourceEvidence: snap.sourceEvidence,
            curatedReason: '已由运营一键回滚至合并前版本',
            sanitizationNotes: snap.sanitizationNotes
          },
          emb
        );
      }
    } else if (ev.action === 'supersede') {
      if (ev.qaId) {
        revertedQa = await this.knowledgeRepo.updateQa(ev.qaId, {
          status: 'archived',
          curatedReason: '运营一键回滚：已撤回本次覆盖并恢复旧规则'
        });
      }
      if (ev.previousQaId && ev.beforeSnapshot) {
        const snap = ev.beforeSnapshot;
        const emb = await this.embedder.embedOne(
          [snap.question, ...snap.altQuestions, snap.answer].join('\n')
        );
        restoredQa = await this.knowledgeRepo.updateQa(
          ev.previousQaId,
          {
            question: snap.question,
            altQuestions: snap.altQuestions,
            answer: snap.answer,
            scopeTag: snap.scopeTag,
            status: 'approved',
            riskLevel: snap.riskLevel,
            expiresAt: snap.expiresAt,
            sourceOccurredAt: snap.sourceOccurredAt,
            sourceEvidence: snap.sourceEvidence,
            curatedReason: '已由运营一键回滚重新恢复生效'
          },
          emb
        );
      }
    } else if (ev.action === 'auto_expire' || ev.action === 'doc_conflict_archive') {
      const targetId = ev.qaId ?? ev.previousQaId;
      if (targetId) {
        restoredQa = await this.knowledgeRepo.updateQa(targetId, {
          status: 'approved',
          expiresAt: ev.action === 'auto_expire' ? null : ev.beforeSnapshot?.expiresAt ?? null,
          curatedReason: '运营一键回滚：已取消自动归档并恢复生效'
        });
      }
    }

    const updatedOriginal = (await this.knowledgeRepo.markCurationEventRolledBack(ev.id))!;
    const rollbackEvent = await this.knowledgeRepo.recordCurationEvent({
      action: 'rollback',
      sourceKind: ev.sourceKind,
      sourceLabel: '运营一键回滚',
      qaId: restoredQa?.id ?? revertedQa?.id ?? ev.qaId,
      previousQaId: ev.qaId,
      riskLevel: ev.riskLevel,
      summary: `已回滚：${ev.summary}`,
      reason: `撤回了 ${ev.id} 的 AI 自治变更`,
      beforeSnapshot: ev.afterSnapshot,
      afterSnapshot: restoredQa ? toQaSnapshot(restoredQa) : revertedQa ? toQaSnapshot(revertedQa) : null
    });

    return {
      event: updatedOriginal,
      rollbackEvent,
      revertedQa,
      restoredQa
    };
  }

  startReembedDocsTask(options?: {
    onlyDocIds?: string[];
    parentTaskId?: string | null;
    titleOverride?: string;
  }): BackgroundTaskSummary {
    const taskHandle = this.taskManager.createTask({
      kind: 'docs_reembed',
      title: options?.titleOverride || '全库多模态向量重算',
      stage: '重算文档向量',
      currentStep: options?.onlyDocIds
        ? `准备补跑 ${options.onlyDocIds.length} 篇失败/未完成文档的向量重算…`
        : '准备重算生效文档与 Q&A 向量…',
      cancellable: true,
      parentTaskId: options?.parentTaskId ?? null
    });
    void this.reembedAllActiveDocs({
      onlyDocIds: options?.onlyDocIds,
      externalHandle: taskHandle,
      parentTaskId: options?.parentTaskId
    }).catch(() => {});
    return taskHandle.snapshot();
  }

  async reembedAllActiveDocs(options?: {
    onlyDocIds?: string[];
    externalHandle?: BackgroundTaskHandle;
    parentTaskId?: string | null;
  }): Promise<ReembedDocsResult> {
    const allActiveDocs = await this.knowledgeRepo.listDocs({ archived: false, limit: 1000 });
    const onlySet = options?.onlyDocIds ? new Set(options.onlyDocIds) : null;
    const activeDocs = onlySet
      ? allActiveDocs.filter(d => onlySet.has(d.id))
      : allActiveDocs;
    const qaEntries = onlySet
      ? []
      : (await this.knowledgeRepo.listQa({ limit: 500 })).filter(q => q.status !== 'archived');
    const totalItems = activeDocs.length + qaEntries.length;
    const taskHandle =
      options?.externalHandle ??
      this.taskManager.createTask({
        kind: 'docs_reembed',
        title: '全库多模态向量重算',
        stage: '重算文档向量',
        currentStep: `准备重算 ${activeDocs.length} 篇生效文档与 ${qaEntries.length} 条 Q&A…`,
        totalItems,
        cancellable: true,
        meta: {
          docs: activeDocs.length,
          qas: qaEntries.length,
          multimodal: this.embedder.isMultimodalEmbeddingEnabled(),
          realEmbedding: this.embedder.isEmbeddingApiConfigured()
        }
      });

    const targetDocIds = activeDocs.map(d => d.id);
    const completedDocIds: string[] = [];
    const failedDocIds: string[] = [];

    const syncReembedCheckpoint = (immediate = false) => {
      const completedSet = new Set(completedDocIds);
      const remaining = targetDocIds.filter(id => !completedSet.has(id));
      const retryCount = new Set([...failedDocIds, ...remaining]).size;
      const ckpt: DocsReembedCheckpoint = {
        version: 1,
        targetDocIds,
        completedDocIds: [...completedDocIds],
        failedDocIds: [...failedDocIds]
      };
      taskHandle.setRetryState(
        {
          checkpoint: ckpt,
          retryable: retryCount > 0,
          failedItemsCount: retryCount,
          retryLabel: retryCount > 0 ? `仅重试失败/未完文档（${retryCount} 篇）` : null
        },
        immediate
      );
    };

    let reindexedDocs = 0;
    let totalChunks = 0;
    let failedDocs = 0;
    let reindexedQa = 0;
    let processed = 0;

    try {
      syncReembedCheckpoint(true);
      for (const summary of activeDocs) {
        if (taskHandle.isCancelled()) {
          syncReembedCheckpoint(true);
          taskHandle.markCancelled(
            `已在文档重算阶段中止（已完成 ${reindexedDocs}/${activeDocs.length} 篇文档，可断点续跑）`
          );
          break;
        }
        processed += 1;
        taskHandle.setProgress({
          stage: '重算文档向量',
          currentStep: `正在重算文档 (${processed}/${totalItems})：${summary.title}`,
          completedItems: processed - 1,
          totalItems
        });
        const t0 = Date.now();
        try {
          const full = await this.knowledgeRepo.getDocById(summary.id);
          if (!full || full.archived) {
            completedDocIds.push(summary.id);
            continue;
          }
          const chunkSpecs = chunkMarkdownWithBreadcrumbs(full.title, full.contentMarkdown);
          const embeddings = await this.embedDocChunks(chunkSpecs);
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
          completedDocIds.push(summary.id);
          taskHandle.debug(
            'embed',
            `文档完成「${full.title}」（${chunkSpecs.length} 切片，${((Date.now() - t0) / 1000).toFixed(1)}s）`
          );
        } catch (err) {
          failedDocs += 1;
          failedDocIds.push(summary.id);
          taskHandle.error(
            'embed',
            `文档重算失败「${summary.title}」：${err instanceof Error ? err.message : '未知错误'}`
          );
        }
      }

      if (!taskHandle.isCancelled()) {
        for (const qa of qaEntries) {
          if (taskHandle.isCancelled()) {
            taskHandle.markCancelled(
              `已在 Q&A 重算阶段中止（已完成 ${reindexedDocs} 篇文档 · ${reindexedQa}/${qaEntries.length} 条 Q&A）`
            );
            break;
          }
          processed += 1;
          taskHandle.setProgress({
            stage: '重算 Q&A 向量',
            currentStep: `正在重算 Q&A (${reindexedQa + 1}/${qaEntries.length})：${qa.question}`,
            completedItems: processed - 1,
            totalItems
          });
          try {
            const emb = await this.embedder.embedOne(
              [qa.question, ...qa.altQuestions, qa.answer].join('\n')
            );
            await this.knowledgeRepo.updateQa(qa.id, {}, emb);
            reindexedQa += 1;
          } catch (err) {
            taskHandle.warn(
              'embed',
              `Q&A 重算跳过「${qa.question}」：${err instanceof Error ? err.message : '未知错误'}`
            );
          }
        }
      }

      const result: ReembedDocsResult = {
        reindexedDocs,
        reindexedQa,
        totalChunks,
        usedRealEmbedding: this.embedder.isEmbeddingApiConfigured(),
        failedDocs
      };
      syncReembedCheckpoint(true);
      if (!taskHandle.isCancelled()) {
        if (failedDocs === 0) {
          this.taskManager.markParentRetried(options?.parentTaskId, taskHandle.id);
        }
        taskHandle.complete(
          `完成 ${reindexedDocs} 篇文档（${totalChunks} 切片）与 ${reindexedQa} 条 Q&A 向量重算${failedDocs > 0 ? `，失败 ${failedDocs} 篇（可一键仅重试失败项）` : ''}`,
          result
        );
      }
      return result;
    } catch (err) {
      syncReembedCheckpoint(true);
      taskHandle.fail(err instanceof Error ? err.message : '全库向量重算失败');
      throw err;
    }
  }

  // ==================== CUSTOMER CONVERSATION & WECOM KF FLOW ====================

  private readonly handledWeComFailEventIds = new Set<string>();

  private async deliverWeComTextChunks(params: {
    clientId: string;
    openKfId: string;
    externalUserId: string;
    content: string;
    context: 'ai_reply' | 'human_reply' | 'proactive_followup' | 'safe_retry';
  }): Promise<{
    ok: boolean;
    sentCount: number;
    sentMsgIds: string[];
    quotaExhausted: boolean;
    error?: string;
  }> {
    const chunks = splitWeComTextByUtf8Bytes(params.content);
    if (chunks.length === 0) {
      return { ok: true, sentCount: 0, sentMsgIds: [], quotaExhausted: false };
    }

    let sentCount = 0;
    const sentMsgIds: string[] = [];
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i]!;
      const hasQuota = await this.clientRepo.consumeWeComWindowQuota(params.clientId);
      if (!hasQuota) {
        console.warn(
          `[CompanionOrchestrator] WeCom 48h/5-msg window exhausted during ${params.context} for client ${params.clientId} (sent ${sentCount}/${chunks.length} chunks)`
        );
        return {
          ok: sentCount > 0,
          sentCount,
          sentMsgIds,
          quotaExhausted: true,
          error: '48h 窗口额度不足'
        };
      }

      const sendRes = await this.wecomClient.sendTextMessage({
        openKfId: params.openKfId,
        externalUserId: params.externalUserId,
        content: chunk
      });
      if (!sendRes.ok) {
        console.error(
          `[CompanionOrchestrator] WeCom kf/send_msg failed (${params.context}, chunk ${i + 1}/${chunks.length}, ${Buffer.byteLength(chunk, 'utf8')}B, client=${params.clientId}): ${sendRes.error ?? 'unknown'}`
        );
        return {
          ok: false,
          sentCount,
          sentMsgIds,
          quotaExhausted: false,
          error: sendRes.error ?? '微信客服发送失败'
        };
      }
      sentCount += 1;
      if (sendRes.msgid) sentMsgIds.push(sendRes.msgid);
    }

    return { ok: true, sentCount, sentMsgIds, quotaExhausted: false };
  }

  /**
   * Handles Enterprise WeChat asynchronous `msg_send_fail` receipt events (e.g. `fail_type=13`
   * security restriction). Marks the original bubble as failed in DB and, for AI replies
   * blocked by `fail_type=13`, performs a one-shot URL-free/desensitized rewrite & resend.
   */
  private async handleWeComSendFailEvent(params: {
    openKfId: string;
    externalUserId: string;
    failMsgId: string;
    failType: number | null;
    eventMsgId: string;
  }): Promise<void> {
    if (params.eventMsgId) {
      if (this.handledWeComFailEventIds.has(params.eventMsgId)) return;
      this.handledWeComFailEventIds.add(params.eventMsgId);
      if (this.handledWeComFailEventIds.size > 500) {
        const firstKey = this.handledWeComFailEventIds.values().next().value;
        if (firstKey) this.handledWeComFailEventIds.delete(firstKey);
      }
    }

    const failReason = describeWeComFailType(params.failType);
    const failedAt = new Date().toISOString();
    console.warn(
      `[CompanionOrchestrator] WeCom msg_send_fail received (fail_type=${params.failType ?? 'unknown'}, fail_msgid=${params.failMsgId || 'none'}, openKfId=${params.openKfId}, externalUserId=${params.externalUserId}): ${failReason}`
    );

    let convId: string | undefined;
    let clientId: string | undefined;
    if (params.openKfId && params.externalUserId) {
      const client = await this.clientRepo.findByExternal(params.openKfId, params.externalUserId);
      if (client) {
        clientId = client.id;
        const conv = await this.conversationRepo.getLatestConversationForClient(client.id);
        convId = conv?.id;
      }
    }

    let origMsg = params.failMsgId
      ? await this.conversationRepo.findMessageByWeComMsgId(params.failMsgId, convId)
      : null;
    if (!origMsg && convId) {
      origMsg = await this.conversationRepo.findLatestOutboundMessage(convId, 10);
    }

    if (!origMsg) {
      console.warn(
        `[CompanionOrchestrator] Could not match msg_send_fail fail_msgid=${params.failMsgId} to a stored message`
      );
      return;
    }

    const existingDelivery = origMsg.delivery;
    const conv = await this.conversationRepo.getConversationById(origMsg.conversationId);
    const shouldAutoRetry =
      params.failType === 13 &&
      origMsg.role === 'assistant' &&
      origMsg.modelUsed !== 'wecom-safe-retry' &&
      !existingDelivery?.autoRetried &&
      conv?.mode === 'ai_active' &&
      Boolean(clientId || conv?.clientId) &&
      this.wecomClient.isConfigured();

    const updatedDelivery: MessageDelivery = {
      channel: 'wecom_kf',
      state: 'failed',
      wecomMsgIds: existingDelivery?.wecomMsgIds ?? (params.failMsgId ? [params.failMsgId] : []),
      failType: params.failType,
      failReason,
      failedAt,
      autoRetried: Boolean(existingDelivery?.autoRetried || shouldAutoRetry),
      retryMessageId: existingDelivery?.retryMessageId ?? null
    };

    // Persist failed state (+ autoRetried lock) BEFORE calling LLM so duplicate chunk callbacks cannot double-retry
    await this.conversationRepo.updateMessageDelivery(origMsg.id, updatedDelivery);

    if (!shouldAutoRetry || !conv) {
      return;
    }

    try {
      const safeText = await this.getAgent().rewriteSafeWeComReply(origMsg.content, failReason);
      const { message: retryMsg } = await this.conversationRepo.appendMessage({
        conversationId: conv.id,
        role: 'assistant',
        content: safeText,
        modelUsed: 'wecom-safe-retry',
        delivery: {
          channel: 'wecom_kf',
          state: 'sent',
          wecomMsgIds: [],
          failType: null,
          failReason: null,
          failedAt: null,
          autoRetried: true,
          retryMessageId: null
        }
      });

      const delivered = await this.deliverWeComTextChunks({
        clientId: clientId ?? conv.clientId,
        openKfId: conv.openKfId,
        externalUserId: conv.externalUserId,
        content: safeText,
        context: 'safe_retry'
      });

      await this.conversationRepo.updateMessageDelivery(retryMsg.id, {
        channel: 'wecom_kf',
        state: delivered.ok ? 'sent' : 'failed',
        wecomMsgIds: delivered.sentMsgIds,
        failType: null,
        failReason: delivered.ok ? null : (delivered.error ?? '合规补发失败'),
        failedAt: delivered.ok ? null : new Date().toISOString(),
        autoRetried: true,
        retryMessageId: null
      });

      await this.conversationRepo.updateMessageDelivery(origMsg.id, {
        ...updatedDelivery,
        state: delivered.ok ? 'recovered' : 'failed',
        autoRetried: true,
        retryMessageId: retryMsg.id
      });
    } catch (err) {
      console.error(
        `[CompanionOrchestrator] Failed to auto-retry blocked WeCom message ${origMsg.id}:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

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
        if (item.msgtype === 'event' && item.event?.event_type === 'msg_send_fail') {
          await this.handleWeComSendFailEvent({
            openKfId: item.event.open_kfid || openKfId,
            externalUserId: item.event.external_userid || item.external_userid || '',
            failMsgId: item.event.fail_msgid || '',
            failType: typeof item.event.fail_type === 'number' ? item.event.fail_type : null,
            eventMsgId: item.msgid
          });
          continue;
        }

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

        // Capture human servicer replies made directly in WeCom KF (`origin === 5`)
        // so the conversation timeline stays complete AND AI learns from real human answers automatically!
        if (item.origin === 5 && item.external_userid) {
          if (await this.conversationRepo.hasExternalMessage(item.msgid)) continue;
          const servicerText = item.text?.content?.trim() ?? '';
          const servicerAttachments = await this.downloadWeComSyncedMedia(item);
          if (!servicerText && servicerAttachments.length === 0) continue;

          const targetKfId = item.open_kfid || openKfId || 'wk_default';
          const client = await this.clientRepo.upsertClient({
            openKfId: targetKfId,
            externalUserId: item.external_userid
          });
          const conv = await this.conversationRepo.getOrCreateActiveConversation({
            clientId: client.id,
            openKfId: client.openKfId,
            externalUserId: client.externalUserId
          });
          await this.conversationRepo.appendMessage({
            conversationId: conv.id,
            externalMsgId: item.msgid,
            role: 'human_agent',
            content: servicerText,
            attachments: servicerAttachments
          });
          if (servicerText && this.qaDistiller.isLlmConfigured()) {
            void this.learnFromHumanReply({
              conversationId: conv.id,
              humanReply: servicerText,
              sourceKind: 'wecom_servicer',
              sourceLabel: `企微客服人工回复 · ${item.servicer_userid || '坐席'}`,
              sourceRef: item.msgid
            }).catch(() => {});
          }
          continue;
        }

        // Process inbound customer text, image, and video messages (`origin === 3`)
        if (item.origin !== 3 || !item.external_userid) continue;
        if (await this.conversationRepo.hasExternalMessage(item.msgid)) continue;

        const text = item.text?.content?.trim() ?? '';
        const attachments = await this.downloadWeComSyncedMedia(item);
        if (!text && attachments.length === 0) continue;

        const targetKfId = item.open_kfid || openKfId || 'wk_default';
        // If AI is already replying to this WeCom customer, bypass the debouncer
        // and immediately steer the running turn with this follow-up message.
        if (this.activeTurns.getByWeComKey(targetKfId, item.external_userid)) {
          void this.processCustomerMessageBatch({
            openKfId: targetKfId,
            externalUserId: item.external_userid,
            messages: [{ externalMsgId: item.msgid, content: text, attachments }],
            combinedContent: text,
            attachments,
            deliverViaWeCom: true
          }).catch(err => {
            console.error('[WeCom] mid-turn steer delivery error:', err);
          });
          continue;
        }
        if (this.debouncer) {
          this.debouncer.enqueue(targetKfId, item.external_userid, item.msgid, text, attachments);
        } else {
          await this.processCustomerMessageBatch({
            openKfId: targetKfId,
            externalUserId: item.external_userid,
            messages: [{ externalMsgId: item.msgid, content: text, attachments }],
            combinedContent: text,
            attachments,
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

    // If an AI turn is currently running for this conversation, steer it immediately
    // instead of running a competing parallel reply.
    const runningTurn = this.activeTurns.getByConversationId(conversation.id);
    if (runningTurn) {
      const delivered = await runningTurn.steerAndWaitDelivery({
        id: customerMessage.id,
        content: params.combinedContent,
        attachments: mergedAttachments
      });
      if (delivered) {
        return {
          client,
          conversation,
          customerMessage,
          assistantMessage: null,
          agentOutput: null,
          skippedReason: '已实时引导注入当前回复中的模型'
        };
      }
    }

    const steeringSession = this.activeTurns.begin({
      conversationId: conversation.id,
      openKfId: client.openKfId,
      externalUserId: client.externalUserId,
      mediaStore: this.mediaStore
    });

    let agentOutput: AgentTurnOutput;
    try {
      const recentMessages = await this.conversationRepo.listMessages(conversation.id, 60);
      agentOutput = await this.getAgent().handleCustomerTurn({
        client,
        conversation,
        recentMessages,
        userMessage: params.combinedContent,
        attachments: mergedAttachments,
        steeringSession
      });
    } finally {
      steeringSession.close();
    }

    const { message: assistantMessage } = await this.conversationRepo.appendMessage({
      conversationId: conversation.id,
      role: 'assistant',
      content: agentOutput.replyText,
      reasoningText: agentOutput.reasoningText,
      attachments: agentOutput.attachments,
      toolTraces: agentOutput.toolTraces,
      citations: agentOutput.citations,
      modelUsed: agentOutput.modelUsed
    });
    this.compactor.scheduleAutoCompaction(conversation.id);

    let savedAssistantMessage = assistantMessage;
    if (params.deliverViaWeCom && this.wecomClient.isConfigured()) {
      const delivered = await this.deliverWeComTextChunks({
        clientId: client.id,
        openKfId: client.openKfId,
        externalUserId: client.externalUserId,
        content: agentOutput.replyText,
        context: 'ai_reply'
      });

      const wecomMsgIds = [...delivered.sentMsgIds];
      savedAssistantMessage =
        (await this.conversationRepo.updateMessageDelivery(assistantMessage.id, {
          channel: 'wecom_kf',
          state: delivered.ok ? 'sent' : 'failed',
          wecomMsgIds,
          failType: null,
          failReason: delivered.ok ? null : (delivered.error ?? '微信客服发送失败'),
          failedAt: delivered.ok ? null : new Date().toISOString(),
          autoRetried: false,
          retryMessageId: null
        })) ?? assistantMessage;

      if (agentOutput.attachments.length > 0 && this.mediaStore) {
        let addedMediaMsgId = false;
        for (const att of agentOutput.attachments) {
          const hasMediaQuota = await this.clientRepo.consumeWeComWindowQuota(client.id);
          if (!hasMediaQuota) {
            console.warn(
              `[CompanionOrchestrator] WeCom 48h/5-msg window exhausted for client ${client.id}; skipped remaining outbound media`
            );
            break;
          }
          try {
            const prepared = await this.mediaStore.prepareForWeComUpload(att);
            const uploaded = await this.wecomClient.uploadTempMedia({
              type: prepared.kind,
              buffer: prepared.buffer,
              filename: prepared.filename,
              mediaType: prepared.mediaType
            });
            if (!uploaded.ok || !uploaded.mediaId) {
              console.warn(
                `[CompanionOrchestrator] WeCom temp media upload failed (${att.filename}): ${uploaded.error ?? 'unknown'}`
              );
              continue;
            }
            const sent = await this.wecomClient.sendMediaMessage({
              openKfId: client.openKfId,
              externalUserId: client.externalUserId,
              kind: prepared.kind,
              mediaId: uploaded.mediaId
            });
            if (!sent.ok) {
              console.warn(
                `[CompanionOrchestrator] WeCom send ${prepared.kind} failed (${att.filename}): ${sent.error ?? 'unknown'}`
              );
            } else if (sent.msgid) {
              wecomMsgIds.push(sent.msgid);
              addedMediaMsgId = true;
            }
          } catch (err) {
            console.warn(
              `[CompanionOrchestrator] Failed to deliver outbound media (${att.filename}) via WeCom:`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }
        if (addedMediaMsgId && savedAssistantMessage.delivery) {
          savedAssistantMessage =
            (await this.conversationRepo.updateMessageDelivery(assistantMessage.id, {
              ...savedAssistantMessage.delivery,
              wecomMsgIds
            })) ?? savedAssistantMessage;
        }
      }

      // Now that the AI's farewell reply (and any attachments) have been delivered while
      // service_state is still 0/1, hand the session over to the human servicer in WeCom.
      if (agentOutput.handedOff && isWeComKfChannel(client.openKfId)) {
        const transRes = await this.wecomClient.transitionServiceState({
          openKfId: client.openKfId,
          externalUserId: client.externalUserId,
          targetState: 3,
          servicerUserId: client.assignedServicerId ?? undefined
        });
        if (!transRes.ok) {
          console.warn(
            `[CompanionOrchestrator] WeCom post-reply handoff transition (->3) failed for client ${client.id}: ${transRes.error ?? 'unknown'}`
          );
        }
      }
    }

    const refreshedConv =
      (await this.conversationRepo.getConversationById(conversation.id)) ?? conversation;
    const refreshedClient = (await this.clientRepo.getById(client.id)) ?? client;

    return {
      client: refreshedClient,
      conversation: refreshedConv,
      customerMessage,
      assistantMessage: savedAssistantMessage,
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

    const steeringSession = this.activeTurns.begin({
      conversationId: conversation.id,
      openKfId: client.openKfId,
      externalUserId: client.externalUserId,
      mediaStore: this.mediaStore
    });

    const recentMessages = await this.conversationRepo.listMessages(conversation.id, 60);
    const stream = this.getAgent().streamCustomerTurn({
      client,
      conversation,
      recentMessages,
      userMessage: params.content,
      attachments,
      abortSignal: params.abortSignal,
      steeringSession,
      onComplete: async output => {
        await this.conversationRepo.appendMessage({
          conversationId: conversation.id,
          role: 'assistant',
          content: output.replyText,
          reasoningText: output.reasoningText,
          attachments: output.attachments,
          toolTraces: output.toolTraces,
          citations: output.citations,
          modelUsed: output.modelUsed
        });
        this.compactor.scheduleAutoCompaction(conversation.id);
      }
    });

    return { client, conversation, stream };
  }

  /**
   * Immediately steers an in-flight Simulator SSE turn with a follow-up user message
   * (text + optional image/video attachments). Only persists the steered message to DB
   * when an active turn actually accepts it; otherwise returns `mode: 'idle'` so the
   * caller can submit a normal turn without duplicating messages.
   */
  async steerSimulatorTurn(params: {
    externalUserId: string;
    content: string;
    attachments?: MessageAttachment[];
  }): Promise<{ ok: boolean; mode: 'steered' | 'idle' | 'handoff'; messageId?: string }> {
    const client = await this.clientRepo.findByExternal('sim_kf_default', params.externalUserId);
    if (!client) {
      return { ok: true, mode: 'idle' };
    }
    const conversation = await this.conversationRepo.getLatestConversationForClient(client.id);
    if (!conversation) {
      return { ok: true, mode: 'idle' };
    }
    if (conversation.mode === 'human_handoff') {
      return { ok: true, mode: 'handoff' };
    }

    const activeTurn = this.activeTurns.getByConversationId(conversation.id);
    if (!activeTurn) {
      return { ok: true, mode: 'idle' };
    }

    const attachments = params.attachments ?? [];
    const result = await activeTurn.steerImmediate({
      content: params.content,
      attachments
    });
    if (result !== 'steered') {
      return { ok: true, mode: 'idle' };
    }

    await this.clientRepo.recordCustomerInbound(client.id);
    const { message } = await this.conversationRepo.appendMessage({
      conversationId: conversation.id,
      role: 'customer',
      content: params.content,
      attachments
    });

    return { ok: true, mode: 'steered', messageId: message.id };
  }

  /**
   * Streams an anonymous public web customer-support turn (`open_kfid = 'web_public'`).
   * Persists both customer and assistant messages so conversations appear live in
   * the admin Conversations & Human Handoff console while keeping internal telemetry private.
   */
  async streamPublicWebTurn(params: {
    visitorId: string;
    nickname: string;
    content: string;
    attachments?: MessageAttachment[];
    abortSignal?: AbortSignal;
  }): Promise<{
    client: Client;
    conversation: Conversation;
    customerMessage: ConversationMessage;
    mode: Conversation['mode'];
    stream: ReadableStream<UIMessageChunk> | null;
    completion: Promise<{ assistantMessage: ConversationMessage | null; handedOff: boolean }>;
  }> {
    let client = await this.clientRepo.upsertClient({
      openKfId: PUBLIC_WEB_OPEN_KF_ID,
      externalUserId: params.visitorId,
      nickname: params.nickname,
      tier: 'personal',
      allowedScopes: ['*']
    });
    if (params.nickname && client.nickname !== params.nickname) {
      client =
        (await this.clientRepo.updateClient(client.id, { nickname: params.nickname })) ?? client;
    }

    client = (await this.clientRepo.recordCustomerInbound(client.id)) ?? client;

    const conversation = await this.conversationRepo.getOrCreateActiveConversation({
      clientId: client.id,
      openKfId: client.openKfId,
      externalUserId: client.externalUserId
    });

    const attachments = params.attachments ?? [];
    const { message: customerMessage } = await this.conversationRepo.appendMessage({
      conversationId: conversation.id,
      role: 'customer',
      content: params.content,
      attachments
    });

    if (conversation.mode === 'human_handoff') {
      return {
        client,
        conversation,
        customerMessage,
        mode: 'human_handoff',
        stream: null,
        completion: Promise.resolve({ assistantMessage: null, handedOff: true })
      };
    }

    const steeringSession = this.activeTurns.begin({
      conversationId: conversation.id,
      openKfId: client.openKfId,
      externalUserId: client.externalUserId,
      mediaStore: this.mediaStore
    });

    let resolveCompletion!: (value: {
      assistantMessage: ConversationMessage | null;
      handedOff: boolean;
    }) => void;
    const completion = new Promise<{
      assistantMessage: ConversationMessage | null;
      handedOff: boolean;
    }>(resolve => {
      resolveCompletion = resolve;
    });

    const recentMessages = await this.conversationRepo.listMessages(conversation.id, 60);
    const stream = this.getAgent().streamCustomerTurn({
      client,
      conversation,
      recentMessages,
      userMessage: params.content,
      attachments,
      abortSignal: params.abortSignal,
      steeringSession,
      onComplete: async output => {
        const { message: saved } = await this.conversationRepo.appendMessage({
          conversationId: conversation.id,
          role: 'assistant',
          content: output.replyText,
          reasoningText: output.reasoningText,
          attachments: output.attachments,
          toolTraces: output.toolTraces,
          citations: output.citations,
          modelUsed: output.modelUsed
        });
        this.compactor.scheduleAutoCompaction(conversation.id);
        resolveCompletion({ assistantMessage: saved, handedOff: output.handedOff });
      }
    });

    return {
      client,
      conversation,
      customerMessage,
      mode: 'ai_active',
      stream,
      completion
    };
  }

  /**
   * Explicitly switches a public web visitor's conversation into `human_handoff` mode
   * and alerts ops on Feishu when the visitor clicks "联系人工老师".
   */
  async requestPublicWebHandoff(params: {
    visitorId: string;
    nickname: string;
    reason?: string;
  }): Promise<{
    conversation: Conversation;
    noticeMessage: ConversationMessage;
  }> {
    const client = await this.clientRepo.upsertClient({
      openKfId: PUBLIC_WEB_OPEN_KF_ID,
      externalUserId: params.visitorId,
      nickname: params.nickname,
      tier: 'personal',
      allowedScopes: ['*']
    });
    const conv = await this.conversationRepo.getOrCreateActiveConversation({
      clientId: client.id,
      openKfId: client.openKfId,
      externalUserId: client.externalUserId
    });
    const reason = params.reason?.trim() || '网页访客主动点击转人工';
    const updated =
      (await this.conversationRepo.setConversationMode(conv.id, 'human_handoff', {
        handoffReason: reason
      })) ?? conv;

    const { message: noticeMessage } = await this.conversationRepo.appendMessage({
      conversationId: updated.id,
      role: 'assistant',
      content:
        '好的，已经帮你通知真人运营老师啦！你先把具体问题、账号或截图发在这里，老师看到后会直接在这个页面实时回复你。',
      modelUsed: 'handoff-notice'
    });

    await this.onHumanHandoff({
      client,
      conversation: updated,
      reason,
      urgency: 'normal',
      summary: `匿名网页访客「${client.nickname}」请求人工接待，请前往中控台「会话与人工接管」回复。`
    });

    return { conversation: updated, noticeMessage };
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
    this.compactor.scheduleAutoCompaction(conv.id);

    let finalMessage = message;
    if (this.wecomClient.isConfigured() && isWeComKfChannel(conv.openKfId)) {
      const delivered = await this.deliverWeComTextChunks({
        clientId: conv.clientId,
        openKfId: conv.openKfId,
        externalUserId: conv.externalUserId,
        content,
        context: 'human_reply'
      });
      finalMessage =
        (await this.conversationRepo.updateMessageDelivery(message.id, {
          channel: 'wecom_kf',
          state: delivered.ok ? 'sent' : 'failed',
          wecomMsgIds: delivered.sentMsgIds,
          failType: null,
          failReason: delivered.ok ? null : (delivered.error ?? '微信客服发送失败'),
          failedAt: delivered.ok ? null : new Date().toISOString(),
          autoRetried: false,
          retryMessageId: null
        })) ?? message;
    }

    // Autonomous background learning: observe real human answers and curate reusable Q&A
    if (this.qaDistiller.isLlmConfigured()) {
      void this.learnFromHumanReply({
        conversationId: conv.id,
        humanReply: content,
        sourceKind: 'human_reply',
        sourceLabel: `人工接管回复 · ${servicerUserId || '运营'}`,
        sourceRef: message.id
      }).catch(() => {});
    }

    return finalMessage;
  }

  async releaseConversationToAi(conversationId: string): Promise<Conversation | null> {
    const conv = await this.conversationRepo.getConversationById(conversationId);
    if (!conv) return null;
    if (this.wecomClient.isConfigured() && isWeComKfChannel(conv.openKfId)) {
      const toAiRes = await this.wecomClient.transitionServiceState({
        openKfId: conv.openKfId,
        externalUserId: conv.externalUserId,
        targetState: 1
      });
      // WeCom does not always allow direct 3 -> 1 transition from human servicer mode;
      // fall back to ending the human session (-> 4) so the customer's next message resumes in AI mode.
      if (!toAiRes.ok) {
        const endRes = await this.wecomClient.transitionServiceState({
          openKfId: conv.openKfId,
          externalUserId: conv.externalUserId,
          targetState: 4
        });
        if (!endRes.ok) {
          console.warn(
            `[CompanionOrchestrator] WeCom releaseConversationToAi failed (1: ${toAiRes.error ?? 'unknown'}; 4: ${endRes.error ?? 'unknown'})`
          );
        }
      }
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

      const isNonWeCom = !isWeComKfChannel(client.openKfId);
      const windowValid =
        isNonWeCom ||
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

        let followupDelivery: MessageDelivery | null = null;
        if (!isNonWeCom && this.wecomClient.isConfigured()) {
          const delivered = await this.deliverWeComTextChunks({
            clientId: client.id,
            openKfId: client.openKfId,
            externalUserId: client.externalUserId,
            content: text,
            context: 'proactive_followup'
          });
          if (delivered.quotaExhausted && delivered.sentCount === 0) {
            await this.followupRepo.markJobOutcome(job.id, 'need_human_wakeup', {
              errorMessage: '48h 窗口额度不足'
            });
            needWakeup += 1;
            continue;
          }
          if (!delivered.ok) {
            await this.followupRepo.markJobOutcome(job.id, 'failed', {
              errorMessage: delivered.error ?? '微信客服发送失败'
            });
            failed += 1;
            continue;
          }
          followupDelivery = {
            channel: 'wecom_kf',
            state: 'sent',
            wecomMsgIds: delivered.sentMsgIds,
            failType: null,
            failReason: null,
            failedAt: null,
            autoRetried: false,
            retryMessageId: null
          };
        }

        await this.conversationRepo.appendMessage({
          conversationId: conv.id,
          role: 'assistant',
          content: text,
          modelUsed: 'proactive-followup',
          delivery: followupDelivery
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
