import type { FastifyInstance } from 'fastify';
import { TriggerRollbackInputSchema, TriggerUpgradeInputSchema } from '@companion/protocol';
import type { VersionService } from '../system/version-service.js';

export function registerSystemRoutes(
  app: FastifyInstance,
  deps: { versionService: VersionService }
): void {
  app.get('/api/system/version', async request => {
    const force = (request.query as { force?: string }).force === 'true';
    const info = await deps.versionService.getVersionInfo(force);
    return { info };
  });

  app.post('/api/system/backup', async (_request, reply) => {
    try {
      const action = await deps.versionService.queueBackup();
      return reply.code(202).send({ action });
    } catch (err) {
      return reply.code(409).send({
        error: 'BACKUP_REJECTED',
        message: err instanceof Error ? err.message : '无法触发数据库备份'
      });
    }
  });

  app.post('/api/system/upgrade', async (request, reply) => {
    const parsed = TriggerUpgradeInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '升级版本号格式有误'
      });
    }
    try {
      const action = await deps.versionService.queueUpgrade(parsed.data.targetVersion);
      return reply.code(202).send({ action });
    } catch (err) {
      return reply.code(409).send({
        error: 'UPGRADE_REJECTED',
        message: err instanceof Error ? err.message : '无法触发升级'
      });
    }
  });

  app.post('/api/system/rollback', async (request, reply) => {
    const parsed = TriggerRollbackInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? '回退参数格式有误'
      });
    }
    try {
      const action = await deps.versionService.queueRollback(parsed.data);
      return reply.code(202).send({ action });
    } catch (err) {
      return reply.code(409).send({
        error: 'ROLLBACK_REJECTED',
        message: err instanceof Error ? err.message : '无法触发回退'
      });
    }
  });
}
