import type { FastifyInstance } from 'fastify';
import {
  ClientTierSchema,
  CreateActivationCodeInputSchema,
  CreateFollowupJobInputSchema,
  FollowupJobStatusSchema,
  UpdateClientInputSchema
} from '@companion/protocol';
import type { ClientRepository, FollowupRepository } from '@companion/db';
import type { CompanionOrchestrator } from '../services/companion-orchestrator.js';

export function registerClientRoutes(
  app: FastifyInstance,
  deps: {
    clientRepo: ClientRepository;
    followupRepo: FollowupRepository;
    orchestrator: CompanionOrchestrator;
  }
): void {
  app.get('/api/clients', async (request, reply) => {
    const q = request.query as { tier?: string; q?: string };
    let tier: 'agency' | 'personal' | undefined;
    if (q.tier) {
      const parsed = ClientTierSchema.safeParse(q.tier);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '无效客户分层' });
      }
      tier = parsed.data;
    }
    const clients = await deps.clientRepo.listClients({
      tier,
      query: q.q?.trim() || undefined
    });
    return { clients };
  });

  app.get('/api/clients/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const client = await deps.clientRepo.getById(id);
    if (!client) return reply.code(404).send({ error: 'NOT_FOUND', message: '客户不存在' });
    const [memories, followups] = await Promise.all([
      deps.clientRepo.listActiveMemories(id, 40),
      deps.followupRepo.listJobs({ clientId: id, limit: 30 })
    ]);
    return { client, memories, followups };
  });

  app.patch('/api/clients/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = UpdateClientInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '更新客户参数有误'
      });
    }
    const client = await deps.clientRepo.updateClient(id, parsed.data);
    if (!client) return reply.code(404).send({ error: 'NOT_FOUND', message: '客户不存在' });
    return { client };
  });

  app.delete('/api/clients/:clientId/memories/:memoryId', async request => {
    const { clientId, memoryId } = request.params as { clientId: string; memoryId: string };
    const ok = await deps.clientRepo.supersedeMemory(memoryId, clientId);
    return { ok };
  });

  app.get('/api/followups', async (request, reply) => {
    const q = request.query as { status?: string; clientId?: string };
    let status: 'pending' | 'sent' | 'need_human_wakeup' | 'cancelled' | 'failed' | undefined;
    if (q.status) {
      const parsed = FollowupJobStatusSchema.safeParse(q.status);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '无效状态' });
      }
      status = parsed.data;
    }
    const jobs = await deps.followupRepo.listJobs({
      status,
      clientId: q.clientId?.trim() || undefined
    });
    return { jobs };
  });

  app.post('/api/followups', async (request, reply) => {
    const parsed = CreateFollowupJobInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '预约跟进参数有误'
      });
    }
    const job = await deps.followupRepo.createJob(parsed.data);
    return reply.code(201).send({ job });
  });

  app.post('/api/followups/dispatch-due', async () => {
    const outcome = await deps.orchestrator.processDueFollowups();
    return { outcome };
  });

  app.post('/api/followups/:id/cancel', async request => {
    const { id } = request.params as { id: string };
    const job = await deps.followupRepo.markJobOutcome(id, 'cancelled');
    return { job };
  });

  app.get('/api/activation-codes', async () => {
    const codes = await deps.clientRepo.listActivationCodes();
    return { codes };
  });

  app.post('/api/activation-codes', async (request, reply) => {
    const parsed = CreateActivationCodeInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '激活码参数有误'
      });
    }
    const code = await deps.clientRepo.createActivationCode(parsed.data);
    return reply.code(201).send({ code });
  });
}
