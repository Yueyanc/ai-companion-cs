import { z } from 'zod';
import { MessageAttachmentSchema } from './conversation.js';

export const KnowledgeSourceTypeSchema = z.enum([
  'feishu_wiki',
  'feishu_folder',
  'feishu_doc',
  'feishu_chat',
  'manual'
]);
export type KnowledgeSourceType = z.infer<typeof KnowledgeSourceTypeSchema>;

export const KnowledgeTagColorSchema = z.enum([
  'indigo',
  'emerald',
  'amber',
  'rose',
  'sky',
  'violet',
  'slate'
]);
export type KnowledgeTagColor = z.infer<typeof KnowledgeTagColorSchema>;

export const KnowledgeFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable().default(null),
  sourceRef: z.string().nullable().default(null),
  sortOrder: z.number().int().default(0),
  docCount: z.number().int().min(0).default(0),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type KnowledgeFolder = z.infer<typeof KnowledgeFolderSchema>;

export const CreateKnowledgeFolderInputSchema = z.object({
  name: z.string().trim().min(1, '请输入文件夹名称').max(100),
  parentId: z.string().nullable().optional().default(null),
  sourceRef: z.string().nullable().optional()
});
export type CreateKnowledgeFolderInput = z.infer<typeof CreateKnowledgeFolderInputSchema>;

export const UpdateKnowledgeFolderInputSchema = z.object({
  name: z.string().trim().min(1, '文件夹名称不能为空').max(100).optional(),
  parentId: z.string().nullable().optional(),
  sortOrder: z.number().int().optional()
});
export type UpdateKnowledgeFolderInput = z.infer<typeof UpdateKnowledgeFolderInputSchema>;

export const KnowledgeTagSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: KnowledgeTagColorSchema.default('indigo'),
  docCount: z.number().int().min(0).default(0),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type KnowledgeTag = z.infer<typeof KnowledgeTagSchema>;

export const CreateKnowledgeTagInputSchema = z.object({
  name: z.string().trim().min(1, '请输入标签名称').max(64),
  color: KnowledgeTagColorSchema.default('indigo')
});
export type CreateKnowledgeTagInput = z.infer<typeof CreateKnowledgeTagInputSchema>;

export const UpdateKnowledgeTagInputSchema = z.object({
  name: z.string().trim().min(1, '标签名称不能为空').max(64).optional(),
  color: KnowledgeTagColorSchema.optional()
});
export type UpdateKnowledgeTagInput = z.infer<typeof UpdateKnowledgeTagInputSchema>;

export const KnowledgeSourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  sourceType: KnowledgeSourceTypeSchema,
  externalRef: z.string(),
  scopeTag: z.string().default('general'),
  folderId: z.string().nullable().default(null),
  tags: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
  syncCursor: z.string().nullable().default(null),
  lastSyncedAt: z.string().nullable().default(null),
  lastError: z.string().default(''),
  docCount: z.number().int().min(0).default(0),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type KnowledgeSource = z.infer<typeof KnowledgeSourceSchema>;

export const CreateKnowledgeSourceInputSchema = z.object({
  name: z.string().trim().min(1, '请输入数据源名称').max(120),
  sourceType: KnowledgeSourceTypeSchema,
  externalRef: z.string().trim().min(1, '请输入飞书链接、Wiki 空间 ID、文件夹 Token 或群 ID').max(500),
  scopeTag: z.string().trim().min(1).max(64).default('general'),
  folderId: z.string().nullable().optional().default(null),
  tags: z.array(z.string().trim().min(1).max(64)).max(20).optional().default([]),
  enabled: z.boolean().default(true)
});
export type CreateKnowledgeSourceInput = z.infer<typeof CreateKnowledgeSourceInputSchema>;

export const UpdateKnowledgeSourceInputSchema = z.object({
  name: z.string().trim().min(1, '数据源名称不能为空').max(120).optional(),
  scopeTag: z.string().trim().min(1).max(64).optional(),
  enabled: z.boolean().optional()
});
export type UpdateKnowledgeSourceInput = z.infer<typeof UpdateKnowledgeSourceInputSchema>;

export const KnowledgeDocOriginSchema = z.enum(['manual', 'feishu_sync']);
export type KnowledgeDocOrigin = z.infer<typeof KnowledgeDocOriginSchema>;

export const KnowledgeDocSchema = z.object({
  id: z.string(),
  sourceId: z.string().nullable().default(null),
  folderId: z.string().nullable().default(null),
  docToken: z.string(),
  docType: z.string().default('docx'),
  origin: KnowledgeDocOriginSchema.default('feishu_sync'),
  manuallyModified: z.boolean().default(false),
  autoClassifiedAt: z.string().nullable().default(null),
  classificationReason: z.string().default(''),
  title: z.string(),
  url: z.string().default(''),
  scopeTag: z.string().default('general'),
  tags: z.array(z.string()).default([]),
  archived: z.boolean().default(false),
  revisionId: z.string().nullable().default(null),
  remoteUpdatedAt: z.string().nullable().default(null),
  contentMarkdown: z.string().default(''),
  summary: z.string().default(''),
  chunkCount: z.number().int().min(0).default(0),
  syncedAt: z.string(),
  updatedAt: z.string()
});
export type KnowledgeDoc = z.infer<typeof KnowledgeDocSchema>;

export const CreateManualDocInputSchema = z.object({
  title: z.string().trim().min(1, '请输入文档标题').max(200),
  contentMarkdown: z.string().trim().min(1, '请输入文档正文（支持 Markdown）'),
  scopeTag: z.string().trim().min(1).max(64).default('general'),
  folderId: z.string().nullable().optional().default(null),
  tags: z.array(z.string().trim().min(1).max(64)).max(20).optional().default([]),
  url: z.string().default('')
});
export type CreateManualDocInput = z.infer<typeof CreateManualDocInputSchema>;

export const UpdateKnowledgeDocInputSchema = z.object({
  title: z.string().trim().min(1, '文档标题不能为空').max(200).optional(),
  folderId: z.string().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  archived: z.boolean().optional(),
  contentMarkdown: z.string().trim().min(1, '文档正文不能为空').optional()
});
export type UpdateKnowledgeDocInput = z.infer<typeof UpdateKnowledgeDocInputSchema>;

export const BatchUpdateDocsInputSchema = z.object({
  docIds: z.array(z.string().min(1)).min(1, '请至少选择一篇文档').max(200),
  folderId: z.string().nullable().optional(),
  archived: z.boolean().optional(),
  addTags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  removeTags: z.array(z.string().trim().min(1).max(64)).max(20).optional()
});
export type BatchUpdateDocsInput = z.infer<typeof BatchUpdateDocsInputSchema>;

export const KnowledgeChunkHitSchema = z.object({
  chunkId: z.string(),
  docId: z.string(),
  docTitle: z.string(),
  docUrl: z.string().default(''),
  scopeTag: z.string(),
  tags: z.array(z.string()).default([]),
  headingPath: z.string(),
  content: z.string(),
  score: z.number()
});
export type KnowledgeChunkHit = z.infer<typeof KnowledgeChunkHitSchema>;

export const QaStatusSchema = z.enum(['draft', 'approved', 'archived']);
export type QaStatus = z.infer<typeof QaStatusSchema>;

export const QaRiskLevelSchema = z.enum(['low', 'medium', 'high']);
export type QaRiskLevel = z.infer<typeof QaRiskLevelSchema>;

export const QaSourceEvidenceSchema = z.object({
  messageId: z.string().default(''),
  senderName: z.string().default(''),
  sentAt: z.string().nullable().default(null),
  content: z.string(),
  chatId: z.string().optional(),
  chatName: z.string().optional(),
  attachments: z.array(MessageAttachmentSchema).default([])
});
export type QaSourceEvidence = z.infer<typeof QaSourceEvidenceSchema>;

export const QaEntrySchema = z.object({
  id: z.string(),
  question: z.string(),
  altQuestions: z.array(z.string()).default([]),
  answer: z.string(),
  scopeTag: z.string().default('general'),
  status: QaStatusSchema.default('draft'),
  sourceFeishuRef: z.string().nullable().default(null),
  sourceLabel: z.string().default(''),
  sanitizationNotes: z.string().default(''),
  riskLevel: QaRiskLevelSchema.default('low'),
  confidence: z.number().min(0).max(1).default(1),
  autoManaged: z.boolean().default(false),
  expiresAt: z.string().nullable().default(null),
  supersedesQaId: z.string().nullable().default(null),
  curatedReason: z.string().default(''),
  sourceOccurredAt: z.string().nullable().default(null),
  sourceEvidence: z.array(QaSourceEvidenceSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type QaEntry = z.infer<typeof QaEntrySchema>;

export const CreateQaInputSchema = z.object({
  question: z.string().trim().min(1, '请输入标准问题').max(500),
  altQuestions: z.array(z.string().trim().min(1).max(300)).max(10).default([]),
  answer: z.string().trim().min(1, '请输入标准答复').max(6000),
  scopeTag: z.string().trim().min(1).max(64).default('general'),
  status: QaStatusSchema.default('approved'),
  sourceFeishuRef: z.string().nullable().optional(),
  sourceLabel: z.string().max(120).default('人工录入'),
  sanitizationNotes: z.string().max(500).default(''),
  riskLevel: QaRiskLevelSchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  autoManaged: z.boolean().optional(),
  expiresAt: z.string().nullable().optional(),
  supersedesQaId: z.string().nullable().optional(),
  curatedReason: z.string().max(500).optional(),
  sourceOccurredAt: z.string().nullable().optional(),
  sourceEvidence: z.array(QaSourceEvidenceSchema).max(20).optional()
});
export type CreateQaInput = z.infer<typeof CreateQaInputSchema>;

export const UpdateQaInputSchema = z.object({
  question: z.string().trim().min(1).max(500).optional(),
  altQuestions: z.array(z.string().trim().min(1).max(300)).max(10).optional(),
  answer: z.string().trim().min(1).max(6000).optional(),
  scopeTag: z.string().trim().min(1).max(64).optional(),
  status: QaStatusSchema.optional(),
  riskLevel: QaRiskLevelSchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  autoManaged: z.boolean().optional(),
  expiresAt: z.string().nullable().optional(),
  curatedReason: z.string().max(500).optional(),
  sanitizationNotes: z.string().max(500).optional(),
  sourceOccurredAt: z.string().nullable().optional(),
  sourceEvidence: z.array(QaSourceEvidenceSchema).max(20).optional()
});
export type UpdateQaInput = z.infer<typeof UpdateQaInputSchema>;

export const QaAutopilotModeSchema = z.enum(['full_auto', 'guard_high_risk']);
export type QaAutopilotMode = z.infer<typeof QaAutopilotModeSchema>;

export const QaAutopilotConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: QaAutopilotModeSchema.default('full_auto'),
  autoLearnFromHumanReplies: z.boolean().default(true),
  autoSyncFeishuChats: z.boolean().default(true),
  autoExpireEnabled: z.boolean().default(true),
  autoReconcileDocConflicts: z.boolean().default(true),
  notifyFeishuOnHighRisk: z.boolean().default(true),
  notifyFeishuOnAllAuto: z.boolean().default(false),
  minConfidence: z.number().min(0.4).max(0.99).default(0.72)
});
export type QaAutopilotConfig = z.infer<typeof QaAutopilotConfigSchema>;

export const UpdateQaAutopilotConfigInputSchema = QaAutopilotConfigSchema.partial();
export type UpdateQaAutopilotConfigInput = z.infer<typeof UpdateQaAutopilotConfigInputSchema>;

export const QaCurationActionSchema = z.enum([
  'add',
  'update',
  'supersede',
  'auto_expire',
  'rollback',
  'doc_conflict_archive'
]);
export type QaCurationAction = z.infer<typeof QaCurationActionSchema>;

export const QaCurationSourceKindSchema = z.enum([
  'feishu_chat',
  'human_reply',
  'wecom_servicer',
  'transcript_paste',
  'doc_sync',
  'scheduler'
]);
export type QaCurationSourceKind = z.infer<typeof QaCurationSourceKindSchema>;

export const QaSnapshotSchema = z.object({
  id: z.string(),
  question: z.string(),
  altQuestions: z.array(z.string()).default([]),
  answer: z.string(),
  scopeTag: z.string().default('general'),
  status: QaStatusSchema,
  riskLevel: QaRiskLevelSchema.default('low'),
  confidence: z.number().default(1),
  autoManaged: z.boolean().default(false),
  expiresAt: z.string().nullable().default(null),
  supersedesQaId: z.string().nullable().default(null),
  curatedReason: z.string().default(''),
  sanitizationNotes: z.string().default(''),
  sourceOccurredAt: z.string().nullable().default(null),
  sourceEvidence: z.array(QaSourceEvidenceSchema).default([])
});
export type QaSnapshot = z.infer<typeof QaSnapshotSchema>;

export const QaCurationEventSchema = z.object({
  id: z.string(),
  action: QaCurationActionSchema,
  sourceKind: QaCurationSourceKindSchema,
  sourceLabel: z.string().default(''),
  qaId: z.string().nullable().default(null),
  previousQaId: z.string().nullable().default(null),
  riskLevel: QaRiskLevelSchema.default('low'),
  summary: z.string(),
  reason: z.string().default(''),
  beforeSnapshot: QaSnapshotSchema.nullable().default(null),
  afterSnapshot: QaSnapshotSchema.nullable().default(null),
  notifiedFeishu: z.boolean().default(false),
  rolledBackAt: z.string().nullable().default(null),
  createdAt: z.string()
});
export type QaCurationEvent = z.infer<typeof QaCurationEventSchema>;

export const IngestQaTranscriptInputSchema = z
  .object({
    transcript: z.string().trim().max(150_000, '单次投喂文本最多 15 万字').default(''),
    attachments: z.array(MessageAttachmentSchema).max(20).optional().default([]),
    sourceLabel: z.string().trim().max(120).optional(),
    scopeTag: z.string().trim().max(64).optional()
  })
  .refine(data => data.transcript.length >= 4 || data.attachments.length > 0, {
    message: '请粘贴聊天记录、导入文档，或上传/粘贴至少一张图片'
  });
export type IngestQaTranscriptInput = z.infer<typeof IngestQaTranscriptInputSchema>;

export const ParsedDocumentFileFormatSchema = z.enum([
  'docx',
  'pdf',
  'zip',
  'markdown',
  'html',
  'text',
  'image'
]);
export type ParsedDocumentFileFormat = z.infer<typeof ParsedDocumentFileFormatSchema>;

export const ParsedDocumentFileResultSchema = z.object({
  title: z.string(),
  format: ParsedDocumentFileFormatSchema,
  markdown: z.string(),
  attachments: z.array(MessageAttachmentSchema).default([]),
  imageCount: z.number().int().min(0).default(0),
  warnings: z.array(z.string()).default([])
});
export type ParsedDocumentFileResult = z.infer<typeof ParsedDocumentFileResultSchema>;

export const QaCurationRunResultSchema = z.object({
  added: z.number().int().min(0),
  updated: z.number().int().min(0),
  superseded: z.number().int().min(0),
  drafted: z.number().int().min(0),
  ignored: z.number().int().min(0),
  expired: z.number().int().min(0),
  notifiedFeishu: z.boolean().default(false),
  events: z.array(QaCurationEventSchema).default([]),
  summary: z.string()
});
export type QaCurationRunResult = z.infer<typeof QaCurationRunResultSchema>;

export const FeishuChatGroupItemSchema = z.object({
  chatId: z.string(),
  name: z.string(),
  description: z.string().default(''),
  external: z.boolean().default(false),
  chatMode: z.string().default('group'),
  alreadyBound: z.boolean().default(false),
  boundSourceId: z.string().nullable().default(null)
});
export type FeishuChatGroupItem = z.infer<typeof FeishuChatGroupItemSchema>;

export const FeishuChatBackfillModeSchema = z.enum(['since_date', 'full']);
export type FeishuChatBackfillMode = z.infer<typeof FeishuChatBackfillModeSchema>;

export const FeishuChatBackfillInputSchema = z.object({
  mode: FeishuChatBackfillModeSchema.default('since_date'),
  sinceDate: z.string().trim().max(64).optional(),
  untilDate: z.string().trim().max(64).optional(),
  maxMessages: z.number().int().min(20).max(3000).default(500),
  batchSize: z.number().int().min(15).max(80).default(45)
});
export type FeishuChatBackfillInput = z.infer<typeof FeishuChatBackfillInputSchema>;

export const FeishuChatBackfillStatusSchema = z.object({
  running: z.boolean(),
  sourceId: z.string().nullable().default(null),
  sourceName: z.string().default(''),
  mode: FeishuChatBackfillModeSchema.default('since_date'),
  sinceDate: z.string().nullable().default(null),
  phase: z.enum(['idle', 'fetching', 'curating', 'completed', 'failed', 'cancelled']).default('idle'),
  fetchedMessages: z.number().int().min(0).default(0),
  totalBatches: z.number().int().min(0).default(0),
  processedBatches: z.number().int().min(0).default(0),
  added: z.number().int().min(0).default(0),
  updated: z.number().int().min(0).default(0),
  superseded: z.number().int().min(0).default(0),
  drafted: z.number().int().min(0).default(0),
  ignored: z.number().int().min(0).default(0),
  notifiedFeishu: z.boolean().default(false),
  startedAt: z.string().nullable().default(null),
  finishedAt: z.string().nullable().default(null),
  lastError: z.string().default(''),
  summary: z.string().default('')
});
export type FeishuChatBackfillStatus = z.infer<typeof FeishuChatBackfillStatusSchema>;

export const QaHitSchema = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string(),
  scopeTag: z.string(),
  score: z.number()
});
export type QaHit = z.infer<typeof QaHitSchema>;

export const HybridSearchInputSchema = z.object({
  query: z.string().trim().min(1).max(500),
  allowedScopes: z.array(z.string()).default(['general']),
  limit: z.number().int().min(1).max(20).default(5)
});
export type HybridSearchInput = z.infer<typeof HybridSearchInputSchema>;

export const FeishuQrScopePresetSchema = z.enum(['docs_and_groups', 'docs_only', 'groups_only']);
export type FeishuQrScopePreset = z.infer<typeof FeishuQrScopePresetSchema>;

export const StartFeishuQrAuthInputSchema = z.object({
  scopePreset: FeishuQrScopePresetSchema.optional().default('docs_and_groups')
});
export type StartFeishuQrAuthInput = z.infer<typeof StartFeishuQrAuthInputSchema>;

export const SwitchFeishuAccountInputSchema = z.object({
  accountId: z.string().trim().min(1, '请选择要切换的飞书账号').max(120)
});
export type SwitchFeishuAccountInput = z.infer<typeof SwitchFeishuAccountInputSchema>;

export const FeishuAccountSummarySchema = z.object({
  id: z.string(),
  driver: z.enum(['openapi', 'lark-cli']),
  openId: z.string().default(''),
  userName: z.string().default(''),
  avatarUrl: z.string().default(''),
  profile: z.string().default(''),
  active: z.boolean().default(false),
  valid: z.boolean().default(true),
  hasDocsScopes: z.boolean().default(false),
  hasGroupMsgScope: z.boolean().default(false),
  scopesCount: z.number().int().min(0).default(0),
  expiresAt: z.string().nullable().default(null),
  authorizedAt: z.string().nullable().default(null)
});
export type FeishuAccountSummary = z.infer<typeof FeishuAccountSummarySchema>;

export const FeishuAuthStatusSchema = z.object({
  driver: z.enum(['openapi', 'lark-cli', 'disabled']),
  connected: z.boolean(),
  userAuthorized: z.boolean(),
  userName: z.string().default(''),
  openId: z.string().default(''),
  grantedScopes: z.array(z.string()).default([]),
  hasDocsScopes: z.boolean().default(false),
  hasImScopes: z.boolean().default(false),
  hasGroupMsgScope: z.boolean().default(false),
  activeAccountId: z.string().nullable().default(null),
  supportsMultiAccount: z.boolean().default(false),
  accounts: z.array(FeishuAccountSummarySchema).default([]),
  error: z.string().default('')
});
export type FeishuAuthStatus = z.infer<typeof FeishuAuthStatusSchema>;

export const FeishuQrAuthSessionSchema = z.object({
  sessionId: z.string(),
  driver: z.enum(['openapi', 'lark-cli']),
  status: z.enum(['pending', 'authorized', 'expired', 'failed']),
  verificationUrl: z.string(),
  userCode: z.string().default(''),
  qrCodeDataUrl: z.string(),
  expiresAt: z.string(),
  message: z.string().default(''),
  userName: z.string().default('')
});
export type FeishuQrAuthSession = z.infer<typeof FeishuQrAuthSessionSchema>;

export const FailedDocClassificationSchema = z.object({
  docId: z.string(),
  title: z.string(),
  error: z.string().default('')
});
export type FailedDocClassification = z.infer<typeof FailedDocClassificationSchema>;

export const FeishuDiscoverableDocSchema = z.object({
  docToken: z.string(),
  docRef: z.string(),
  docType: z.string(),
  title: z.string(),
  url: z.string().default(''),
  remoteUpdatedAt: z.string().nullable().default(null),
  folderPath: z.array(z.string()).default([]),
  alreadySynced: z.boolean().default(false),
  archived: z.boolean().default(false)
});
export type FeishuDiscoverableDoc = z.infer<typeof FeishuDiscoverableDocSchema>;

export const FeishuBulkDocSyncStatusSchema = z.object({
  running: z.boolean(),
  mode: z.enum(['all', 'selected']).default('all'),
  phase: z.enum([
    'idle',
    'discovering',
    'fetching',
    'syncing',
    'embedding',
    'classifying',
    'completed',
    'failed'
  ]),
  discoveredCount: z.number().int().min(0),
  // Step 1: Fetch docs + embedded images/whiteboards/videos
  fetchedCount: z.number().int().min(0).default(0),
  skippedCount: z.number().int().min(0),
  fetchFailedCount: z.number().int().min(0).default(0),
  mediaTotalCount: z.number().int().min(0).default(0),
  mediaDownloadedCount: z.number().int().min(0).default(0),
  mediaCachedCount: z.number().int().min(0).default(0),
  mediaSkippedOverLimitCount: z.number().int().min(0).default(0),
  mediaFailedCount: z.number().int().min(0).default(0),
  // Step 3: Embedding (native multimodal or text) for active non-archived docs only
  embedTotalDocs: z.number().int().min(0).default(0),
  embedSkippedArchivedCount: z.number().int().min(0).default(0),
  embeddedDocsCount: z.number().int().min(0).default(0),
  embeddedChunksCount: z.number().int().min(0).default(0),
  multimodalChunksCount: z.number().int().min(0).default(0),
  embeddedImagesCount: z.number().int().min(0).default(0),
  embeddedVideosCount: z.number().int().min(0).default(0),
  embedFailedCount: z.number().int().min(0).default(0),
  multimodalEnabled: z.boolean().default(false),
  // Backwards-compatible summary counters
  syncedCount: z.number().int().min(0),
  failedCount: z.number().int().min(0),
  // Step 3: LLM folder classification & useless doc archiving
  classifyTotalDocs: z.number().int().min(0).default(0),
  classifyProcessedCount: z.number().int().min(0).default(0),
  classifiedCount: z.number().int().min(0).default(0),
  archivedCount: z.number().int().min(0).default(0),
  classificationFailedCount: z.number().int().min(0).default(0),
  failedDocs: z.array(FailedDocClassificationSchema).default([]),
  currentTitle: z.string().default(''),
  lastFinishedAt: z.string().nullable().default(null),
  lastError: z.string().default(''),
  autoSyncAllDocsEnabled: z.boolean().default(false),
  autoClassifyEnabled: z.boolean().default(true),
  defaultScopeTag: z.string().default('general'),
  defaultFolderId: z.string().nullable().default(null),
  defaultTags: z.array(z.string()).default([])
});
export type FeishuBulkDocSyncStatus = z.infer<typeof FeishuBulkDocSyncStatusSchema>;

export const StartFeishuBulkSyncInputSchema = z.object({
  mode: z.enum(['all', 'selected']).default('all'),
  docRefs: z.array(z.string().trim().min(1).max(500)).max(300).optional().default([]),
  scopeTag: z.string().trim().min(1).max(64).optional(),
  folderId: z.string().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(20).optional().default([]),
  force: z.boolean().default(false),
  autoClassify: z.boolean().default(true)
});
export type StartFeishuBulkSyncInput = z.infer<typeof StartFeishuBulkSyncInputSchema>;

export const UpdateFeishuAutoSyncInputSchema = z.object({
  enabled: z.boolean(),
  scopeTag: z.string().trim().min(1).max(64).optional(),
  folderId: z.string().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  autoClassify: z.boolean().optional()
});
export type UpdateFeishuAutoSyncInput = z.infer<typeof UpdateFeishuAutoSyncInputSchema>;

export const StartDocReclassifyInputSchema = z.object({
  includeAutoArchived: z.boolean().default(false),
  onlyFailed: z.boolean().default(false),
  docIds: z.array(z.string().min(1)).max(500).optional()
});
export type StartDocReclassifyInput = z.infer<typeof StartDocReclassifyInputSchema>;

export const DocReclassifyEligibleSummarySchema = z.object({
  eligibleActiveCount: z.number().int().min(0).default(0),
  eligibleAutoArchivedCount: z.number().int().min(0).default(0),
  skippedManualImportCount: z.number().int().min(0).default(0),
  skippedManuallyModifiedCount: z.number().int().min(0).default(0),
  failedCount: z.number().int().min(0).default(0),
  hasTargetFolders: z.boolean().default(false),
  llmConfigured: z.boolean().default(false)
});
export type DocReclassifyEligibleSummary = z.infer<typeof DocReclassifyEligibleSummarySchema>;

export const DocReclassifyStatusSchema = z.object({
  running: z.boolean(),
  mode: z.enum(['all_auto', 'retry_failed']).default('all_auto'),
  phase: z.enum(['idle', 'scanning', 'classifying', 'completed', 'failed']),
  totalCount: z.number().int().min(0).default(0),
  processedCount: z.number().int().min(0).default(0),
  classifiedCount: z.number().int().min(0).default(0),
  movedCount: z.number().int().min(0).default(0),
  keptCount: z.number().int().min(0).default(0),
  archivedCount: z.number().int().min(0).default(0),
  restoredCount: z.number().int().min(0).default(0),
  skippedProtectedCount: z.number().int().min(0).default(0),
  failedCount: z.number().int().min(0).default(0),
  failedDocs: z.array(FailedDocClassificationSchema).default([]),
  includeAutoArchived: z.boolean().default(false),
  currentTitle: z.string().default(''),
  lastFinishedAt: z.string().nullable().default(null),
  lastError: z.string().default(''),
  eligible: DocReclassifyEligibleSummarySchema.default({
    eligibleActiveCount: 0,
    eligibleAutoArchivedCount: 0,
    skippedManualImportCount: 0,
    skippedManuallyModifiedCount: 0,
    failedCount: 0,
    hasTargetFolders: false,
    llmConfigured: false
  })
});
export type DocReclassifyStatus = z.infer<typeof DocReclassifyStatusSchema>;
