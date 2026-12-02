import {
  FetchModelsInputSchema,
  SettingsTestInputSchema,
  UpdateRuntimeSettingsInputSchema
} from '@companion/protocol';
import type { FastifyInstance } from 'fastify';
import type { CompanionOrchestrator } from '../services/companion-orchestrator.js';
import type { SettingsManager } from '../services/settings-manager.js';

export function registerSettingsRoutes(
  app: FastifyInstance,
  deps: {
    settingsManager: SettingsManager;
    orchestrator: CompanionOrchestrator;
  }
): void {
  app.get('/api/settings', async () => ({
    settings: deps.settingsManager.getMaskedView()
  }));

  app.put('/api/settings', async (request, reply) => {
    const parsed = UpdateRuntimeSettingsInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '设置参数格式有误'
      });
    }
    const settings = await deps.settingsManager.updateSettings(parsed.data);
    return { settings };
  });

  app.post('/api/settings/test', async (request, reply) => {
    const parsed = SettingsTestInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '请指定测试项'
      });
    }
    const result = await deps.settingsManager.testConnection(parsed.data);
    return { result };
  });

  app.post('/api/settings/models/fetch', async (request, reply) => {
    const parsed = FetchModelsInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '请填写有效的接口地址'
      });
    }
    const result = await deps.settingsManager.fetchRemoteModels(parsed.data);
    return { result };
  });

  app.post('/api/settings/reembed-docs', async () => {
    const result = await deps.orchestrator.reembedAllActiveDocs();
    return { result };
  });
}
