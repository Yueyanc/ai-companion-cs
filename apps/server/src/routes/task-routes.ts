import type { FastifyInstance } from 'fastify';
import type { BackgroundTaskSummary } from '@companion/protocol';
import type { BackgroundTaskManager } from '../services/background-task-manager.js';

export function registerTaskRoutes(
  app: FastifyInstance,
  deps: {
    taskManager: BackgroundTaskManager;
    retryTask?: (taskId: string) => Promise<BackgroundTaskSummary>;
  }
): void {
  app.get('/api/tasks', async () => {
    return deps.taskManager.listTasks();
  });

  /**
   * Real-time Server-Sent Events stream for the top-bar Task Center:
   * pushes initial snapshot, live task progress updates, and detailed debug log lines.
   */
  app.get('/api/tasks/stream', async (request, reply) => {
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    const writeEvent = (eventName: string, data: unknown) => {
      if (raw.writableEnded || raw.destroyed) return;
      try {
        raw.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // Ignore broken pipe on disconnect
      }
    };

    // Send initial full list immediately
    writeEvent('snapshot', deps.taskManager.listTasks());

    const unsubscribe = deps.taskManager.subscribe(ev => {
      writeEvent(ev.type, ev);
    });

    const heartbeat = setInterval(() => {
      if (raw.writableEnded || raw.destroyed) return;
      try {
        raw.write(': keepalive\n\n');
      } catch {
        // ignore
      }
    }, 15_000);

    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
      if (!raw.writableEnded && !raw.destroyed) {
        try {
          raw.end();
        } catch {
          // ignore
        }
      }
    };

    request.raw.on('close', cleanup);
    request.raw.on('error', cleanup);
  });

  app.delete('/api/tasks/finished', async () => {
    return deps.taskManager.clearFinished();
  });

  app.get('/api/tasks/:taskId', async (request, reply) => {
    const { taskId } = request.params as { taskId: string };
    const q = request.query as { afterSeq?: string };
    const afterSeq = q.afterSeq ? Number(q.afterSeq) : undefined;
    const task = deps.taskManager.getTaskDetail(taskId, afterSeq);
    if (!task) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '未找到对应的后台任务记录' });
    }
    return { task };
  });

  app.post('/api/tasks/:taskId/cancel', async (request, reply) => {
    const { taskId } = request.params as { taskId: string };
    try {
      const task = deps.taskManager.cancelTask(taskId);
      if (!task) {
        return reply.code(404).send({ error: 'NOT_FOUND', message: '未找到对应的后台任务记录' });
      }
      return { task };
    } catch (err) {
      return reply.code(400).send({
        error: 'CANCEL_FAILED',
        message: err instanceof Error ? err.message : '中止任务失败'
      });
    }
  });

  app.post('/api/tasks/:taskId/retry', async (request, reply) => {
    const { taskId } = request.params as { taskId: string };
    if (!deps.retryTask) {
      return reply.code(400).send({ error: 'RETRY_UNSUPPORTED', message: '当前环境未启用任务重试' });
    }
    try {
      const task = await deps.retryTask(taskId);
      return reply.code(202).send({ task });
    } catch (err) {
      return reply.code(400).send({
        error: 'RETRY_FAILED',
        message: err instanceof Error ? err.message : '重试失败项失败'
      });
    }
  });
}
