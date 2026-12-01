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

  // SSE streaming endpoint for `assistant-ui` + `@ai-sdk/react` useChat (supports text + images)
  app.post('/api/simulator/stream', async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;

    const extractLatestUserTurn = (): { content: string; attachments: MessageAttachment[] } => {
      const attachments: MessageAttachment[] = [];

      const pushImageIfValid = (raw: { url?: unknown; mediaType?: unknown; filename?: unknown }) => {
        if (attachments.length >= 6) return;
        const url = typeof raw.url === 'string' ? raw.url.trim() : '';
        if (!url || (!url.startsWith('data:image/') && !/^https?:\/\//i.test(url))) return;
        const mediaType =
          typeof raw.mediaType === 'string' && raw.mediaType.startsWith('image/')
            ? raw.mediaType
            : url.match(/^data:(image\/[a-zA-Z0-9.+-]+);/)?.[1] ?? 'image/jpeg';
        const filename =
          typeof raw.filename === 'string' && raw.filename.trim()
            ? raw.filename.trim().slice(0, 120)
            : `screenshot-${attachments.length + 1}.jpg`;
        attachments.push({ kind: 'image', url, mediaType, filename });
      };

      if (Array.isArray(body.attachments)) {
        for (const item of body.attachments) {
          const parsed = MessageAttachmentSchema.safeParse(item);
          if (parsed.success) pushImageIfValid(parsed.data);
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
              pushImageIfValid({
                url: part.url,
                mediaType: part.mediaType,
                filename: part.filename
              });
            } else if (part.type === 'image') {
              pushImageIfValid({
                url: part.image ?? part.url,
                mediaType: part.mediaType,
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

    const { content, attachments } = extractLatestUserTurn();
    if (!content && attachments.length === 0) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '请输入消息内容或上传图片' });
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

  app.post('/api/simulator/send', async (request, reply) => {
    const parsed = SimulatorSendInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '模拟消息参数有误'
      });
    }

    const result = await deps.orchestrator.processCustomerMessageBatch({
      openKfId: 'sim_kf_default',
      externalUserId: parsed.data.externalUserId,
      nickname: parsed.data.nickname,
      tier: parsed.data.tier,
      allowedScopes: parsed.data.allowedScopes,
      messages: [{ content: parsed.data.content, attachments: parsed.data.attachments }],
      combinedContent: parsed.data.content,
      attachments: parsed.data.attachments,
      deliverViaWeCom: false
    });

    const memories = await deps.clientRepo.listActiveMemories(result.client.id, 30);
    return { ...result, memories };
  });
}
