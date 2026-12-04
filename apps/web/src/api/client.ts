import type {
  ActivationCode,
  AdminUserSummary,
  AuthStatus,
  BackgroundTaskDetail,
  BackgroundTaskListResponse,
  BackgroundTaskSummary,
  BatchUpdateDocsInput,
  Client,
  ClientMemory,
  ClientTier,
  Conversation,
  ConversationMessage,
  ConversationMode,
  CreateActivationCodeInput,
  CreateAdminUserInput,
  CreateFollowupJobInput,
  CreateKnowledgeFolderInput,
  CreateKnowledgeSourceInput,
  CreateKnowledgeTagInput,
  CreateManualDocInput,
  CreateQaInput,
  CreateSimulatorTesterInput,
  DocReclassifyStatus,
  FeishuAuthStatus,
  FeishuBulkDocSyncStatus,
  FeishuChatBackfillInput,
  FeishuChatBackfillStatus,
  FeishuChatGroupItem,
  FeishuDiscoverableDoc,
  FeishuQrAuthSession,
  FeishuQrScopePreset,
  FetchModelsInput,
  FetchModelsResult,
  FollowupJob,
  IngestQaTranscriptInput,
  KnowledgeChunkHit,
  KnowledgeDoc,
  KnowledgeFolder,
  KnowledgeSource,
  KnowledgeTag,
  MessageAttachment,
  OpsActionRecord,
  ParsedDocumentFileResult,
  QaAutopilotConfig,
  QaCurationEvent,
  QaCurationRunResult,
  QaEntry,
  QaHit,
  QaStatus,
  ReembedDocsResult,
  RuntimeSettingsView,
  SettingsTestInput,
  SettingsTestKind,
  SettingsTestResult,
  SimulatorSendInput,
  SimulatorSteerInput,
  SimulatorSteerResult,
  SimulatorTesterSummary,
  StartDocReclassifyInput,
  StartFeishuBulkSyncInput,
  SystemOverviewStats,
  TriggerRollbackInput,
  UpdateAdminUserInput,
  UpdateClientInput,
  UpdateFeishuAutoSyncInput,
  UpdateKnowledgeDocInput,
  UpdateKnowledgeFolderInput,
  UpdateKnowledgeSourceInput,
  UpdateKnowledgeTagInput,
  UpdateQaAutopilotConfigInput,
  UpdateQaInput,
  UpdateRuntimeSettingsInput,
  UserRole,
  VersionInfo
} from '@companion/protocol';

export interface QaAutopilotStats {
  approvedCount: number;
  draftCount: number;
  archivedCount: number;
  autoManagedCount: number;
  temporaryCount: number;
  highRiskCount: number;
  recentAutoActions7d: number;
  totalEventsCount: number;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: { ...headers, ...(init?.headers ?? {}) }
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // ignore non-json
    }
  }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      unauthorizedHandler?.();
    }
    throw new ApiError(res.status, String(json.message || `请求失败 (${res.status})`));
  }
  return json as T;
}

export const companionApi = {
  getAuthStatus(): Promise<AuthStatus> {
    return req('/api/auth/status');
  },
  login(
    username: string,
    password: string
  ): Promise<{
    ok: boolean;
    authenticated: boolean;
    username: string | null;
    role: UserRole | null;
    displayName: string | null;
  }> {
    return req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
  },
  changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
    return req('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword })
    });
  },
  logout(): Promise<{ ok: boolean }> {
    return req('/api/auth/logout', { method: 'POST', body: '{}' });
  },
  async listAdminUsers(): Promise<{ users: AdminUserSummary[]; authRequired: boolean }> {
    return req('/api/admin/users');
  },
  async createAdminUser(input: CreateAdminUserInput): Promise<AdminUserSummary> {
    const data = await req<{ user: AdminUserSummary }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.user;
  },
  async updateAdminUser(id: string, patch: UpdateAdminUserInput): Promise<AdminUserSummary> {
    const data = await req<{ user: AdminUserSummary }>(
      `/api/admin/users/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch)
      }
    );
    return data.user;
  },
  deleteAdminUser(id: string): Promise<{ ok: boolean }> {
    return req(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async getOverview(): Promise<SystemOverviewStats> {
    const data = await req<{ stats: SystemOverviewStats }>('/api/overview');
    return data.stats;
  },

  // Feishu In-Web QR Auth & Bulk All-Docs Sync
  async getFeishuAuthStatus(): Promise<FeishuAuthStatus> {
    const data = await req<{ status: FeishuAuthStatus }>('/api/feishu/auth/status');
    return data.status;
  },
  async startFeishuQrAuth(
    scopePreset: FeishuQrScopePreset = 'docs_and_groups'
  ): Promise<FeishuQrAuthSession> {
    const data = await req<{ session: FeishuQrAuthSession }>('/api/feishu/auth/qr/start', {
      method: 'POST',
      body: JSON.stringify({ scopePreset })
    });
    return data.session;
  },
  async switchFeishuAccount(accountId: string): Promise<FeishuAuthStatus> {
    const data = await req<{ status: FeishuAuthStatus }>('/api/feishu/auth/accounts/switch', {
      method: 'POST',
      body: JSON.stringify({ accountId })
    });
    return data.status;
  },
  async removeFeishuAccount(accountId: string): Promise<FeishuAuthStatus> {
    const data = await req<{ status: FeishuAuthStatus }>(
      `/api/feishu/auth/accounts/${encodeURIComponent(accountId)}`,
      { method: 'DELETE' }
    );
    return data.status;
  },
  async pollFeishuQrAuth(sessionId: string): Promise<FeishuQrAuthSession> {
    const data = await req<{ session: FeishuQrAuthSession }>(
      `/api/feishu/auth/qr/${encodeURIComponent(sessionId)}`
    );
    return data.session;
  },
  cancelFeishuQrAuth(sessionId: string): Promise<{ ok: boolean }> {
    return req(`/api/feishu/auth/qr/${encodeURIComponent(sessionId)}/cancel`, {
      method: 'POST',
      body: '{}'
    });
  },
  async discoverFeishuDocs(
    options: { limit?: number; refresh?: boolean } = {}
  ): Promise<{
    docs: FeishuDiscoverableDoc[];
    cachedAt: string | null;
    fromCache: boolean;
    refreshing: boolean;
  }> {
    const params = new URLSearchParams();
    params.set('limit', String(options.limit ?? 300));
    if (options.refresh) params.set('refresh', 'true');
    return req<{
      docs: FeishuDiscoverableDoc[];
      cachedAt: string | null;
      fromCache: boolean;
      refreshing: boolean;
    }>(`/api/knowledge/feishu/discover?${params.toString()}`);
  },
  async getFeishuBulkSyncStatus(): Promise<FeishuBulkDocSyncStatus> {
    const data = await req<{ status: FeishuBulkDocSyncStatus }>(
      '/api/knowledge/feishu/sync-all/status'
    );
    return data.status;
  },
  async startFeishuBulkSync(
    input: Partial<StartFeishuBulkSyncInput> = {}
  ): Promise<FeishuBulkDocSyncStatus> {
    const data = await req<{ status: FeishuBulkDocSyncStatus }>(
      '/api/knowledge/feishu/sync-all/start',
      {
        method: 'POST',
        body: JSON.stringify(input)
      }
    );
    return data.status;
  },
  async updateFeishuAutoSyncConfig(
    input: UpdateFeishuAutoSyncInput
  ): Promise<FeishuBulkDocSyncStatus> {
    const data = await req<{ status: FeishuBulkDocSyncStatus }>(
      '/api/knowledge/feishu/sync-all/config',
      {
        method: 'PUT',
        body: JSON.stringify(input)
      }
    );
    return data.status;
  },
  async getDocReclassifyStatus(): Promise<DocReclassifyStatus> {
    const data = await req<{ status: DocReclassifyStatus }>(
      '/api/knowledge/docs/reclassify/status'
    );
    return data.status;
  },
  async startDocReclassify(
    input: Partial<StartDocReclassifyInput> = {}
  ): Promise<DocReclassifyStatus> {
    const data = await req<{ status: DocReclassifyStatus }>(
      '/api/knowledge/docs/reclassify/start',
      {
        method: 'POST',
        body: JSON.stringify(input)
      }
    );
    return data.status;
  },

  // Folders & Tags (Windows File Explorer taxonomy)
  async listFolders(): Promise<KnowledgeFolder[]> {
    const data = await req<{ folders: KnowledgeFolder[] }>('/api/knowledge/folders');
    return data.folders;
  },
  async createFolder(input: CreateKnowledgeFolderInput): Promise<KnowledgeFolder> {
    const data = await req<{ folder: KnowledgeFolder }>('/api/knowledge/folders', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.folder;
  },
  async updateFolder(id: string, patch: UpdateKnowledgeFolderInput): Promise<KnowledgeFolder> {
    const data = await req<{ folder: KnowledgeFolder }>(
      `/api/knowledge/folders/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch)
      }
    );
    return data.folder;
  },
  deleteFolder(id: string): Promise<{ ok: boolean }> {
    return req(`/api/knowledge/folders/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async listTags(): Promise<KnowledgeTag[]> {
    const data = await req<{ tags: KnowledgeTag[] }>('/api/knowledge/tags');
    return data.tags;
  },
  async createTag(input: CreateKnowledgeTagInput): Promise<KnowledgeTag> {
    const data = await req<{ tag: KnowledgeTag }>('/api/knowledge/tags', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.tag;
  },
  async updateTag(id: string, patch: UpdateKnowledgeTagInput): Promise<KnowledgeTag> {
    const data = await req<{ tag: KnowledgeTag }>(
      `/api/knowledge/tags/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch)
      }
    );
    return data.tag;
  },
  deleteTag(id: string): Promise<{ ok: boolean }> {
    return req(`/api/knowledge/tags/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  initPresetTaxonomy(): Promise<{
    result: {
      createdFolders: number;
      createdTags: number;
      totalFolders: number;
      totalTags: number;
    };
    folders: KnowledgeFolder[];
    tags: KnowledgeTag[];
  }> {
    return req('/api/knowledge/taxonomy/init-preset', { method: 'POST', body: '{}' });
  },

  // Knowledge sources & docs
  async listSources(): Promise<KnowledgeSource[]> {
    const data = await req<{ sources: KnowledgeSource[] }>('/api/knowledge/sources');
    return data.sources;
  },
  async createSource(input: CreateKnowledgeSourceInput): Promise<KnowledgeSource> {
    const data = await req<{ source: KnowledgeSource }>('/api/knowledge/sources', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.source;
  },
  async updateSource(id: string, patch: UpdateKnowledgeSourceInput): Promise<KnowledgeSource> {
    const data = await req<{ source: KnowledgeSource }>(
      `/api/knowledge/sources/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch)
      }
    );
    return data.source;
  },
  async listFeishuChats(query = ''): Promise<FeishuChatGroupItem[]> {
    const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
    const data = await req<{ chats: FeishuChatGroupItem[] }>(`/api/knowledge/feishu/chats${qs}`);
    return data.chats;
  },
  syncSource(id: string): Promise<{
    result: {
      syncedDocs: number;
      draftedQas: number;
      curation?: QaCurationRunResult;
      error?: string;
    };
    source: KnowledgeSource | null;
  }> {
    return req(`/api/knowledge/sources/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
      body: '{}'
    });
  },
  deleteSource(id: string): Promise<{ ok: boolean }> {
    return req(`/api/knowledge/sources/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async listDocs(query = ''): Promise<KnowledgeDoc[]> {
    const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
    const data = await req<{ docs: KnowledgeDoc[] }>(`/api/knowledge/docs${qs}`);
    return data.docs;
  },
  async getDoc(id: string): Promise<KnowledgeDoc> {
    const data = await req<{ doc: KnowledgeDoc }>(`/api/knowledge/docs/${encodeURIComponent(id)}`);
    return data.doc;
  },
  async createManualDoc(input: CreateManualDocInput): Promise<KnowledgeDoc> {
    const data = await req<{ doc: KnowledgeDoc }>('/api/knowledge/docs/manual', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.doc;
  },
  async parseKnowledgeFile(file: File): Promise<ParsedDocumentFileResult> {
    const res = await fetch('/api/knowledge/parse-file', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/octet-stream',
        'x-filename': encodeURIComponent(file.name || 'document'),
        'x-mime-type': file.type || ''
      },
      body: file
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    if (text) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // ignore non-json
      }
    }
    if (!res.ok) {
      if (res.status === 401) unauthorizedHandler?.();
      throw new ApiError(res.status, String(json.message || `解析文件失败 (${res.status})`));
    }
    return json.parsed as ParsedDocumentFileResult;
  },
  async uploadMediaFile(
    file: Blob,
    filename: string,
    mediaType?: string
  ): Promise<MessageAttachment> {
    const resolvedType = mediaType || file.type || 'image/png';
    const res = await fetch('/api/media/upload', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': resolvedType,
        'x-filename': encodeURIComponent(filename || 'upload.png')
      },
      body: file
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    if (text) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // ignore non-json
      }
    }
    if (!res.ok) {
      if (res.status === 401) unauthorizedHandler?.();
      throw new ApiError(res.status, String(json.message || `上传图片/视频失败 (${res.status})`));
    }
    return json.attachment as MessageAttachment;
  },
  async updateDoc(id: string, patch: UpdateKnowledgeDocInput): Promise<KnowledgeDoc> {
    const data = await req<{ doc: KnowledgeDoc }>(
      `/api/knowledge/docs/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch)
      }
    );
    return data.doc;
  },
  batchUpdateDocs(input: BatchUpdateDocsInput): Promise<{ updatedCount: number }> {
    return req('/api/knowledge/docs/batch', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  },
  deleteDoc(id: string): Promise<{ ok: boolean }> {
    return req(`/api/knowledge/docs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  searchKnowledge(input: {
    query: string;
    allowedScopes: string[];
    limit?: number;
  }): Promise<{ qaHits: QaHit[]; docHits: KnowledgeChunkHit[] }> {
    return req('/api/knowledge/search', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  },

  // Q&A Autopilot & Library
  getQaAutopilot(): Promise<{ config: QaAutopilotConfig; stats: QaAutopilotStats }> {
    return req('/api/knowledge/qa/autopilot');
  },
  async updateQaAutopilot(patch: UpdateQaAutopilotConfigInput): Promise<QaAutopilotConfig> {
    const data = await req<{ config: QaAutopilotConfig }>('/api/knowledge/qa/autopilot', {
      method: 'PUT',
      body: JSON.stringify(patch)
    });
    return data.config;
  },
  async listQaEvents(limit = 80): Promise<QaCurationEvent[]> {
    const data = await req<{ events: QaCurationEvent[] }>(
      `/api/knowledge/qa/events?limit=${encodeURIComponent(String(limit))}`
    );
    return data.events;
  },
  rollbackQaEvent(eventId: string): Promise<{
    event: QaCurationEvent;
    rollbackEvent: QaCurationEvent;
    revertedQa: QaEntry | null;
    restoredQa: QaEntry | null;
  }> {
    return req(`/api/knowledge/qa/events/${encodeURIComponent(eventId)}/rollback`, {
      method: 'POST',
      body: '{}'
    });
  },
  async ingestQaTranscript(input: IngestQaTranscriptInput): Promise<QaCurationRunResult> {
    const data = await req<{ result: QaCurationRunResult }>(
      '/api/knowledge/qa/ingest-transcript',
      {
        method: 'POST',
        body: JSON.stringify(input)
      }
    );
    return data.result;
  },
  async startQaTranscriptIngestAsync(input: IngestQaTranscriptInput): Promise<BackgroundTaskSummary> {
    const data = await req<{ task: BackgroundTaskSummary }>(
      '/api/knowledge/qa/ingest-transcript/async',
      {
        method: 'POST',
        body: JSON.stringify(input)
      }
    );
    return data.task;
  },

  // Unified Background Task Center
  listBackgroundTasks(): Promise<BackgroundTaskListResponse> {
    return req('/api/tasks');
  },
  async getBackgroundTaskDetail(taskId: string, afterSeq?: number): Promise<BackgroundTaskDetail> {
    const qs = afterSeq ? `?afterSeq=${encodeURIComponent(String(afterSeq))}` : '';
    const data = await req<{ task: BackgroundTaskDetail }>(
      `/api/tasks/${encodeURIComponent(taskId)}${qs}`
    );
    return data.task;
  },
  async cancelBackgroundTask(taskId: string): Promise<BackgroundTaskSummary> {
    const data = await req<{ task: BackgroundTaskSummary }>(
      `/api/tasks/${encodeURIComponent(taskId)}/cancel`,
      { method: 'POST', body: '{}' }
    );
    return data.task;
  },
  async retryBackgroundTask(taskId: string): Promise<BackgroundTaskSummary> {
    const data = await req<{ task: BackgroundTaskSummary }>(
      `/api/tasks/${encodeURIComponent(taskId)}/retry`,
      { method: 'POST', body: '{}' }
    );
    return data.task;
  },
  clearFinishedBackgroundTasks(): Promise<{ removedCount: number; removedIds: string[] }> {
    return req('/api/tasks/finished', { method: 'DELETE' });
  },
  async syncQaFeishuChatsNow(): Promise<QaCurationRunResult> {
    const data = await req<{ result: QaCurationRunResult }>('/api/knowledge/qa/sync-chats', {
      method: 'POST',
      body: '{}'
    });
    return data.result;
  },
  async startFeishuChatBackfill(
    sourceId: string,
    input: Partial<FeishuChatBackfillInput>
  ): Promise<FeishuChatBackfillStatus> {
    const data = await req<{ status: FeishuChatBackfillStatus }>(
      `/api/knowledge/sources/${encodeURIComponent(sourceId)}/backfill`,
      {
        method: 'POST',
        body: JSON.stringify(input)
      }
    );
    return data.status;
  },
  async getFeishuChatBackfillStatus(): Promise<FeishuChatBackfillStatus> {
    const data = await req<{ status: FeishuChatBackfillStatus }>(
      '/api/knowledge/qa/backfill/status'
    );
    return data.status;
  },
  cancelFeishuChatBackfill(): Promise<{ ok: boolean }> {
    return req('/api/knowledge/qa/backfill/cancel', { method: 'POST', body: '{}' });
  },
  async listQa(status?: QaStatus, query = ''): Promise<QaEntry[]> {
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    if (query.trim()) qs.set('q', query.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const data = await req<{ items: QaEntry[] }>(`/api/knowledge/qa${suffix}`);
    return data.items;
  },
  async createQa(input: CreateQaInput): Promise<QaEntry> {
    const data = await req<{ item: QaEntry }>('/api/knowledge/qa', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.item;
  },
  async updateQa(id: string, patch: UpdateQaInput): Promise<QaEntry> {
    const data = await req<{ item: QaEntry }>(`/api/knowledge/qa/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    });
    return data.item;
  },
  deleteQa(id: string): Promise<{ ok: boolean }> {
    return req(`/api/knowledge/qa/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // Conversations & Simulator
  async listConversations(mode?: ConversationMode): Promise<Conversation[]> {
    const qs = mode ? `?mode=${encodeURIComponent(mode)}` : '';
    const data = await req<{ conversations: Conversation[] }>(`/api/conversations${qs}`);
    return data.conversations;
  },
  getConversationDetail(id: string): Promise<{
    conversation: Conversation;
    messages: ConversationMessage[];
    memories: ClientMemory[];
  }> {
    return req(`/api/conversations/${encodeURIComponent(id)}/messages`);
  },
  sendHumanReply(id: string, content: string): Promise<{
    message: ConversationMessage;
    conversation: Conversation;
  }> {
    return req(`/api/conversations/${encodeURIComponent(id)}/human-reply`, {
      method: 'POST',
      body: JSON.stringify({ content })
    });
  },
  takeoverConversation(id: string): Promise<{ conversation: Conversation }> {
    return req(`/api/conversations/${encodeURIComponent(id)}/takeover`, {
      method: 'POST',
      body: '{}'
    });
  },
  releaseConversationToAi(id: string): Promise<{ conversation: Conversation }> {
    return req(`/api/conversations/${encodeURIComponent(id)}/release-ai`, {
      method: 'POST',
      body: '{}'
    });
  },
  compactConversation(id: string): Promise<{
    compacted: boolean;
    reason: string;
    compactedBatchCount: number;
    keptRecentCount: number;
    conversation: Conversation | null;
    message?: string;
  }> {
    return req(`/api/conversations/${encodeURIComponent(id)}/compact`, {
      method: 'POST',
      body: '{}'
    });
  },
  async promoteMessageToQa(messageId: string, scopeTag = 'general'): Promise<QaEntry> {
    const data = await req<{ item: QaEntry }>(
      `/api/messages/${encodeURIComponent(messageId)}/promote-qa`,
      { method: 'POST', body: JSON.stringify({ scopeTag }) }
    );
    return data.item;
  },
  sendSimulatorMessage(input: SimulatorSendInput): Promise<{
    client: Client;
    conversation: Conversation;
    customerMessage: ConversationMessage;
    assistantMessage: ConversationMessage | null;
    memories: ClientMemory[];
    skippedReason?: string;
  }> {
    return req('/api/simulator/send', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  },
  steerSimulatorMessage(input: SimulatorSteerInput): Promise<SimulatorSteerResult> {
    return req('/api/simulator/steer', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  },
  async listSimulatorTesters(): Promise<SimulatorTesterSummary[]> {
    const data = await req<{ testers: SimulatorTesterSummary[] }>('/api/simulator/testers');
    return data.testers;
  },
  async createSimulatorTester(
    input: CreateSimulatorTesterInput
  ): Promise<SimulatorTesterSummary> {
    const data = await req<{ tester: SimulatorTesterSummary }>('/api/simulator/testers', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.tester;
  },
  getSimulatorTesterDetail(clientId: string): Promise<{
    client: Client;
    conversation: Conversation | null;
    messages: ConversationMessage[];
    memories: ClientMemory[];
  }> {
    return req(`/api/simulator/testers/${encodeURIComponent(clientId)}`);
  },
  clearSimulatorTesterHistory(clientId: string): Promise<{
    ok: boolean;
    conversation: Conversation | null;
  }> {
    return req(`/api/simulator/testers/${encodeURIComponent(clientId)}/clear`, {
      method: 'POST',
      body: '{}'
    });
  },
  deleteSimulatorTester(clientId: string): Promise<{ ok: boolean }> {
    return req(`/api/simulator/testers/${encodeURIComponent(clientId)}`, {
      method: 'DELETE'
    });
  },

  // Clients, Followups & Activation Codes
  async listClients(tier?: ClientTier): Promise<Client[]> {
    const qs = tier ? `?tier=${encodeURIComponent(tier)}` : '';
    const data = await req<{ clients: Client[] }>(`/api/clients${qs}`);
    return data.clients;
  },
  getClientDetail(id: string): Promise<{
    client: Client;
    memories: ClientMemory[];
    followups: FollowupJob[];
  }> {
    return req(`/api/clients/${encodeURIComponent(id)}`);
  },
  async updateClient(id: string, patch: UpdateClientInput): Promise<Client> {
    const data = await req<{ client: Client }>(`/api/clients/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    });
    return data.client;
  },
  deleteClientMemory(clientId: string, memoryId: string): Promise<{ ok: boolean }> {
    return req(
      `/api/clients/${encodeURIComponent(clientId)}/memories/${encodeURIComponent(memoryId)}`,
      { method: 'DELETE' }
    );
  },

  async listFollowups(): Promise<FollowupJob[]> {
    const data = await req<{ jobs: FollowupJob[] }>('/api/followups');
    return data.jobs;
  },
  async createFollowup(input: CreateFollowupJobInput): Promise<FollowupJob> {
    const data = await req<{ job: FollowupJob }>('/api/followups', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.job;
  },
  dispatchDueFollowups(): Promise<{
    outcome: { sent: number; needWakeup: number; failed: number };
  }> {
    return req('/api/followups/dispatch-due', { method: 'POST', body: '{}' });
  },
  cancelFollowup(id: string): Promise<{ job: FollowupJob }> {
    return req(`/api/followups/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' });
  },

  async listActivationCodes(): Promise<ActivationCode[]> {
    const data = await req<{ codes: ActivationCode[] }>('/api/activation-codes');
    return data.codes;
  },
  async createActivationCode(input: CreateActivationCodeInput): Promise<ActivationCode> {
    const data = await req<{ code: ActivationCode }>('/api/activation-codes', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.code;
  },

  // Runtime Settings & Connectivity Tests
  async getSettings(): Promise<RuntimeSettingsView> {
    const data = await req<{ settings: RuntimeSettingsView }>('/api/settings');
    return data.settings;
  },
  async updateSettings(input: UpdateRuntimeSettingsInput): Promise<RuntimeSettingsView> {
    const data = await req<{ settings: RuntimeSettingsView }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(input)
    });
    return data.settings;
  },
  async testSetting(
    kindOrInput: SettingsTestKind | SettingsTestInput
  ): Promise<SettingsTestResult> {
    const payload: SettingsTestInput =
      typeof kindOrInput === 'string' ? { kind: kindOrInput } : kindOrInput;
    const data = await req<{ result: SettingsTestResult }>('/api/settings/test', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    return data.result;
  },
  async fetchRemoteModels(input: FetchModelsInput): Promise<FetchModelsResult> {
    const data = await req<{ result: FetchModelsResult }>('/api/settings/models/fetch', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.result;
  },
  async reembedAllDocs(): Promise<ReembedDocsResult> {
    const data = await req<{ result: ReembedDocsResult }>('/api/settings/reembed-docs', {
      method: 'POST',
      body: '{}'
    });
    return data.result;
  },

  // System Version, Remote Upgrade & Safe Rollback
  async getSystemVersion(force = false): Promise<VersionInfo> {
    const qs = force ? '?force=true' : '';
    const data = await req<{ info: VersionInfo }>(`/api/system/version${qs}`);
    return data.info;
  },
  async triggerSystemBackup(): Promise<OpsActionRecord> {
    const data = await req<{ action: OpsActionRecord }>('/api/system/backup', {
      method: 'POST',
      body: '{}'
    });
    return data.action;
  },
  async triggerSystemUpgrade(targetVersion?: string): Promise<OpsActionRecord> {
    const data = await req<{ action: OpsActionRecord }>('/api/system/upgrade', {
      method: 'POST',
      body: JSON.stringify(targetVersion ? { targetVersion } : {})
    });
    return data.action;
  },
  async triggerSystemRollback(input: TriggerRollbackInput): Promise<OpsActionRecord> {
    const data = await req<{ action: OpsActionRecord }>('/api/system/rollback', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.action;
  }
};
