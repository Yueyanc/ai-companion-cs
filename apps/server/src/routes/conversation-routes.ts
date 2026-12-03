import { randomUUID } from 'node:crypto';
import { pipeUIMessageStreamToResponse } from 'ai';
import type { FastifyInstance } from 'fastify';
import {
  ClientTierSchema,
  ConversationModeSchema,
  CreateSimulatorTesterInputSchema,
  HumanReplyInputSchema,
  MessageAttachmentSchema,
  PromoteReplyToQaInputSchema,
  SimulatorSendInputSchema,
  SimulatorSteerInputSchema,
  type MessageAttachment
} from '@companion/protocol';
import type {
  ClientRepository,
  CompanionDatabase,
  ConversationRepository,
  FollowupRepository,
  KnowledgeRepository
} from '@companion/db';
import type { CompanionAgent } from '../ai/companion-agent.js';
import type { EmbeddingAndRerankClient } from '../ai/embedding-rerank.js';
import type { FeishuSyncClient } from '../channels/feishu-sync-client.js';
import type { WeComKfClient } from '../channels/wecom-kf-client.js';
import type { CompanionOrchestrator } from '../services/companion-orchestrator.js';
import type { MediaStore } from '../services/media-store.js';

export function registerConversationRoutes(
  app: FastifyInstance,
  deps: {
    db: CompanionDatabase;
    knowledgeRepo: KnowledgeRepository;
    clientRepo: ClientRepository;
    conversationRepo: ConversationRepository;
    followupRepo: FollowupRepository;
    agent: CompanionAgent;
    embedder: EmbeddingAndRerankClient;
    wecomClient: WeComKfClient;
    feishuClient: FeishuSyncClient;
    orchestrator: CompanionOrchestrator;
    mediaStore?: MediaStore;
    getLlmModel: () => string;
  }
): void {
  app.get('/api/overview', async () => {
    const [kbCounts, clientCount, activeHandoffs, pendingFollowups] = await Promise.all([
      deps.knowledgeRepo.getCounts(),
      deps.clientRepo.countClients(),
      deps.conversationRepo.countActiveHandoffs(),
      deps.followupRepo.countPending()
    ]);

    const feishuDriver = deps.feishuClient.resolveDriver();
    return {
      stats: {
        databaseDriver: deps.db.driver,
        llmConfigured: deps.agent.isLlmConfigured(),
        llmModel: deps.getLlmModel(),
        embeddingConfigured: deps.embedder.isEmbeddingApiConfigured(),
        rerankConfigured: deps.embedder.isRerankApiConfigured(),
        wecomKfConfigured: deps.wecomClient.isConfigured(),
        feishuConfigured: feishuDriver !== 'disabled',
        feishuDriver,
        counts: {
          ...kbCounts,
          clients: clientCount,
          activeHandoffs,
          pendingFollowups
        }
      }
    };
  });

  app.get('/api/conversations', async (request, reply) => {
    const q = request.query as { mode?: string };
    let mode: 'ai_active' | 'human_handoff' | 'closed' | undefined;
    if (q.mode) {
      const parsed = ConversationModeSchema.safeParse(q.mode);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '无效会话状态' });
      }
      mode = parsed.data;
    }
    const conversations = await deps.conversationRepo.listConversations({ mode });
    return { conversations };
  });

  app.get('/api/conversations/:id/messages', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conversation = await deps.conversationRepo.getConversationById(id);
    if (!conversation) return reply.code(404).send({ error: 'NOT_FOUND', message: '会话不存在' });
    const [messages, memories] = await Promise.all([
      deps.conversationRepo.listMessages(id, 80),
      deps.clientRepo.listActiveMemories(conversation.clientId, 30)
    ]);
    return { conversation, messages, memories };
  });

  app.post('/api/conversations/:id/human-reply', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = HumanReplyInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '请输入回复内容'
      });
    }
    try {
      const message = await deps.orchestrator.sendHumanReply(
        id,
        parsed.data.content,
        parsed.data.servicerUserId
      );
      const conversation = await deps.conversationRepo.getConversationById(id);
      return { message, conversation };
    } catch (err) {
      return reply.code(404).send({
        error: 'NOT_FOUND',
        message: err instanceof Error ? err.message : '会话不存在'
      });
    }
  });

  app.post('/api/conversations/:id/takeover', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = await deps.conversationRepo.setConversationMode(id, 'human_handoff', {
      handoffReason: '运营手动接管'
    });
    if (!conv) return reply.code(404).send({ error: 'NOT_FOUND', message: '会话不存在' });
    return { conversation: conv };
  });

  app.post('/api/conversations/:id/release-ai', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = await deps.orchestrator.releaseConversationToAi(id);
    if (!conv) return reply.code(404).send({ error: 'NOT_FOUND', message: '会话不存在' });
    return { conversation: conv };
  });

  app.post('/api/conversations/:id/compact', async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const outcome = await deps.orchestrator.compactConversation(id, { force: true });
      if (outcome.reason === 'not_found') {
        return reply.code(404).send({ error: 'NOT_FOUND', message: '会话不存在' });
      }
      return outcome;
    } catch (err) {
      return reply.code(502).send({
        error: 'COMPACTION_FAILED',
        message: err instanceof Error ? err.message : '上下文压缩失败，请检查模型配置后重试'
      });
    }
  });

  app.post('/api/messages/:messageId/promote-qa', async (request, reply) => {
    const { messageId } = request.params as { messageId: string };
    const parsed = PromoteReplyToQaInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '参数有误' });
    }
    try {
      const item = await deps.orchestrator.promoteMessageToQaDraft(messageId, parsed.data);
      return reply.code(201).send({ item });
    } catch (err) {
      return reply.code(404).send({
        error: 'NOT_FOUND',
        message: err instanceof Error ? err.message : '消息不存在'
      });
    }
  });

  // Built-in interactive WeCom KF simulator so team can tune prompts/knowledge BEFORE WeCom KF approval
  app.get('/api/simulator/testers', async () => {
    const simClients = await deps.clientRepo.listSimulatorClients(100);
    const testers = await Promise.all(
      simClients.map(async client => {
        const [conversation, memories] = await Promise.all([
          deps.conversationRepo.getLatestConversationForClient(client.id),
          deps.clientRepo.listActiveMemories(client.id, 50)
        ]);
        const messageCount = conversation
          ? await deps.conversationRepo.countMessages(conversation.id)
          : 0;
        return {
          client,
          conversation,
          messageCount,
          memoryCount: memories.length
        };
      })
    );
    return { testers };
  });

  app.post('/api/simulator/testers', async (request, reply) => {
    const parsed = CreateSimulatorTesterInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '测试员参数有误'
      });
    }
    const extId =
      parsed.data.externalUserId?.trim() ||
      `sim_${randomUUID().replace(/-/g, '').slice(0, 8)}`;

    let client = await deps.clientRepo.upsertClient({
      openKfId: 'sim_kf_default',
      externalUserId: extId,
      nickname: parsed.data.nickname,
      tier: parsed.data.tier,
      allowedScopes: parsed.data.allowedScopes
    });
    if (parsed.data.stage || parsed.data.industry || parsed.data.allowedScopes.length > 0) {
      client =
        (await deps.clientRepo.updateClient(client.id, {
          nickname: parsed.data.nickname,
          tier: parsed.data.tier,
          stage: parsed.data.stage || undefined,
          industry: parsed.data.industry || undefined,
          allowedScopes: parsed.data.allowedScopes
        })) ?? client;
    }

    const conversation = await deps.conversationRepo.getOrCreateActiveConversation({
      clientId: client.id,
      openKfId: client.openKfId,
      externalUserId: client.externalUserId
    });
    const [messageCount, memories] = await Promise.all([
      deps.conversationRepo.countMessages(conversation.id),
      deps.clientRepo.listActiveMemories(client.id, 50)
    ]);

    return reply.code(201).send({
      tester: {
        client,
        conversation,
        messageCount,
        memoryCount: memories.length
      }
    });
  });

  app.get('/api/simulator/testers/:clientId', async (request, reply) => {
    const { clientId } = request.params as { clientId: string };
    const client = await deps.clientRepo.getById(clientId);
    if (!client || !client.openKfId.startsWith('sim_')) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '测试员不存在' });
    }
    const conversation = await deps.conversationRepo.getLatestConversationForClient(client.id);
    const [messages, memories] = await Promise.all([
      conversation ? deps.conversationRepo.listMessages(conversation.id, 120) : Promise.resolve([]),
      deps.clientRepo.listActiveMemories(client.id, 40)
    ]);
    return { client, conversation, messages, memories };
  });

  app.post('/api/simulator/testers/:clientId/clear', async (request, reply) => {
    const { clientId } = request.params as { clientId: string };
    const client = await deps.clientRepo.getById(clientId);
    if (!client || !client.openKfId.startsWith('sim_')) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '测试员不存在' });
    }
    const existing = await deps.conversationRepo.getLatestConversationForClient(client.id);
    const conversation = existing
      ? await deps.conversationRepo.clearConversationMessages(existing.id)
      : null;
    return { ok: true, conversation };
  });

  app.delete('/api/simulator/testers/:clientId', async (request, reply) => {
    const { clientId } = request.params as { clientId: string };
    const deleted = await deps.clientRepo.deleteSimulatorClient(clientId);
    if (!deleted) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '测试员不存在' });
    }
    return { ok: true };
  });

  const normalizeMediaAttachment = async (
    raw: {
      kind?: unknown;
      url?: unknown;
      mediaType?: unknown;
      filename?: unknown;
      posterUrl?: unknown;
      durationSec?: unknown;
      sizeBytes?: unknown;
    },
    index: number
  ): Promise<MessageAttachment | null> => {
    const url = typeof raw.url === 'string' ? raw.url.trim() : '';
    if (
      !url ||
      (!url.startsWith('/api/media/') &&
        !url.startsWith('data:image/') &&
        !url.startsWith('data:video/') &&
        !/^https?:\/\//i.test(url))
    ) {
      return null;
    }

    const posterUrl =
      typeof raw.posterUrl === 'string' &&
      (raw.posterUrl.startsWith('/api/media/') ||
        raw.posterUrl.startsWith('data:image/') ||
        /^https?:\/\//i.test(raw.posterUrl))
        ? raw.posterUrl
        : undefined;
    const durationSec =
      typeof raw.durationSec === 'number' &&
      Number.isFinite(raw.durationSec) &&
      raw.durationSec >= 0
        ? raw.durationSec
        : undefined;

    // 1. Persist inline data URLs onto local disk MediaStore so DB remains compact
    if (url.startsWith('data:') && deps.mediaStore) {
      try {
        const saved = await deps.mediaStore.saveFromDataUrl({
          dataUrl: url,
          filename: typeof raw.filename === 'string' ? raw.filename : undefined,
          mediaType: typeof raw.mediaType === 'string' ? raw.mediaType : undefined
        });
        return deps.mediaStore.toAttachment(saved, { posterUrl, durationSec });
      } catch {
        // Fall through to inline validation
      }
    }

    // 2. Enrich already-uploaded local `/api/media/:id` (or full-origin `/api/media/:id`) URLs
    if (deps.mediaStore) {
      const stored = await deps.mediaStore.resolveLocalUrl(url);
      if (stored) {
        return deps.mediaStore.toAttachment(stored, {
          filename:
            typeof raw.filename === 'string' && raw.filename.trim()
              ? raw.filename.trim().slice(0, 120)
              : stored.filename,
          posterUrl,
          durationSec
        });
      }
    }

    const rawMime = typeof raw.mediaType === 'string' ? raw.mediaType.trim().toLowerCase() : '';
    const dataMime = url.match(/^data:((?:image|video)\/[a-zA-Z0-9.+-]+);/)?.[1]?.toLowerCase() ?? '';
    const rawName = typeof raw.filename === 'string' ? raw.filename.trim().slice(0, 120) : '';
    const looksLikeVideo =
      raw.kind === 'video' ||
      rawMime.startsWith('video/') ||
      dataMime.startsWith('video/') ||
      /\.(mp4|mov|webm|m4v|mkv|avi)(?:$|\?)/i.test(rawName || url);

    const kind: 'image' | 'video' = looksLikeVideo ? 'video' : 'image';
    const mediaType =
      rawMime.startsWith(`${kind}/`)
        ? rawMime
        : dataMime.startsWith(`${kind}/`)
          ? dataMime
          : kind === 'video'
            ? 'video/mp4'
            : 'image/jpeg';
    const filename =
      rawName || (kind === 'video' ? `video-${index + 1}.mp4` : `screenshot-${index + 1}.jpg`);
    const sizeBytes =
      typeof raw.sizeBytes === 'number' && Number.isFinite(raw.sizeBytes) && raw.sizeBytes >= 0
        ? Math.floor(raw.sizeBytes)
        : undefined;

    return {
      kind,
      url,
      mediaType,
      filename,
      ...(posterUrl ? { posterUrl } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {})
    };
  };

  // SSE streaming endpoint for `assistant-ui` + `@ai-sdk/react` useChat (supports text + images + videos)
  app.post('/api/simulator/stream', async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;

    const extractLatestUserTurn = async (): Promise<{
      content: string;
      attachments: MessageAttachment[];
    }> => {
      const attachments: MessageAttachment[] = [];

      const pushMediaIfValid = async (raw: {
        kind?: unknown;
        url?: unknown;
        mediaType?: unknown;
        filename?: unknown;
        posterUrl?: unknown;
        durationSec?: unknown;
        sizeBytes?: unknown;
      }) => {
        if (attachments.length >= 6) return;
        const normalized = await normalizeMediaAttachment(raw, attachments.length);
        if (normalized) attachments.push(normalized);
      };

      if (Array.isArray(body.attachments)) {
        for (const item of body.attachments) {
          const parsed = MessageAttachmentSchema.safeParse(item);
          if (parsed.success) await pushMediaIfValid(parsed.data);
        }
      }

      if (typeof body.content === 'string' && body.content.trim()) {
        return { content: body.content.trim(), attachments };
      }

      if (!Array.isArray(body.messages)) {
        return { content: '', attachments };
      }

      for (let i = body.messages.length - 1; i >= 0; i -= 1) {
        const msg = body.messages[i] as Record<string, unknown> | undefined;
        if (!msg || msg.role !== 'user') continue;
        let text = '';
        if (typeof msg.content === 'string' && msg.content.trim()) {
          text = msg.content.trim();
        }
        if (Array.isArray(msg.parts)) {
          const textParts: string[] = [];
          for (const rawPart of msg.parts) {
            if (!rawPart || typeof rawPart !== 'object') continue;
            const part = rawPart as Record<string, unknown>;
            if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
              textParts.push(part.text.trim());
            } else if (part.type === 'file') {
              await pushMediaIfValid({
                url: part.url ?? part.data,
                mediaType: part.mediaType ?? part.mimeType,
                filename: part.filename
              });
            } else if (part.type === 'image') {
              await pushMediaIfValid({
                kind: 'image',
                url: part.image ?? part.url,
                mediaType: part.mediaType,
                filename: part.filename
              });
            } else if (part.type === 'video') {
              await pushMediaIfValid({
                kind: 'video',
                url: part.video ?? part.url ?? part.data,
                mediaType: part.mediaType ?? part.mimeType,
                filename: part.filename
              });
            }
          }
          if (textParts.length > 0) text = textParts.join('\n').trim();
        }
        if (text || attachments.length > 0) {
          return { content: text, attachments };
        }
      }
      return { content: '', attachments };
    };

    const { content, attachments } = await extractLatestUserTurn();
    if (!content && attachments.length === 0) {
      return reply
        .code(400)
        .send({ error: 'VALIDATION_ERROR', message: '请输入消息内容或上传图片/视频' });
    }

    const externalUserId =
      typeof body.externalUserId === 'string' && body.externalUserId.trim()
        ? body.externalUserId.trim().slice(0, 128)
        : 'sim_creator_001';
    const nickname =
      typeof body.nickname === 'string' && body.nickname.trim()
        ? body.nickname.trim().slice(0, 100)
        : '测试学员';
    const tierParsed = ClientTierSchema.safeParse(body.tier);
    const tier = tierParsed.success ? tierParsed.data : 'personal';
    const allowedScopes = Array.isArray(body.allowedScopes)
      ? body.allowedScopes
          .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
          .map(s => s.trim())
      : undefined;

    const abortController = new AbortController();
    request.raw.on('close', () => {
      if (!reply.raw.writableEnded) {
        abortController.abort();
      }
    });

    const { stream } = await deps.orchestrator.streamSimulatorTurn({
      externalUserId,
      nickname,
      tier,
      allowedScopes,
      content,
      attachments,
      abortSignal: abortController.signal
    });

    reply.hijack();
    await pipeUIMessageStreamToResponse({
      response: reply.raw,
      stream,
      headers: {
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        Connection: 'keep-alive'
      }
    });
  });

  app.post('/api/simulator/steer', async (request, reply) => {
    const parsed = SimulatorSteerInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '引导消息参数有误'
      });
    }

    const normalizedAttachments: MessageAttachment[] = [];
    for (let i = 0; i < parsed.data.attachments.length; i += 1) {
      const normalized = await normalizeMediaAttachment(parsed.data.attachments[i]!, i);
      if (normalized) normalizedAttachments.push(normalized);
    }

    const result = await deps.orchestrator.steerSimulatorTurn({
      externalUserId: parsed.data.externalUserId,
      content: parsed.data.content,
      attachments: normalizedAttachments
    });
    return result;
  });

  app.post('/api/simulator/send', async (request, reply) => {
    const parsed = SimulatorSendInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '模拟消息参数有误'
      });
    }

    const normalizedAttachments: MessageAttachment[] = [];
    for (let i = 0; i < parsed.data.attachments.length; i += 1) {
      const normalized = await normalizeMediaAttachment(parsed.data.attachments[i]!, i);
      if (normalized) normalizedAttachments.push(normalized);
    }

    const result = await deps.orchestrator.processCustomerMessageBatch({
      openKfId: 'sim_kf_default',
      externalUserId: parsed.data.externalUserId,
      nickname: parsed.data.nickname,
      tier: parsed.data.tier,
      allowedScopes: parsed.data.allowedScopes,
      messages: [{ content: parsed.data.content, attachments: normalizedAttachments }],
      combinedContent: parsed.data.content,
      attachments: normalizedAttachments,
      deliverViaWeCom: false
    });

    const memories = await deps.clientRepo.listActiveMemories(result.client.id, 30);
    return { ...result, memories };
  });
}
