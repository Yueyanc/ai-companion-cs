import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCompanionServer, type CompanionRuntime } from '../app.js';
import { qaDistillerRuntime } from '../channels/qa-distiller.js';
import type { ServerConfig } from '../config.js';
import { BackgroundTaskManager, type TaskCenterStreamEvent } from './background-task-manager.js';

function createTestConfig(opsDataDir: string): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    webDistDir: null,
    adminUsername: 'admin',
    adminPassword: '',
    sessionSecret: 'test-secret',
    databaseUrl: ':memory:',
    embeddingDimensions: 16,
    llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat' },
    embedding: { baseUrl: '', apiKey: '', model: 'test-emb', dimensions: 16 },
    rerank: { baseUrl: '', apiKey: '', model: 'test-rerank' },
    feishu: { mode: 'disabled', larkCliProfile: '', appId: '', appSecret: '', alertChatId: '' },
    wecom: {
      corpId: '',
      kfSecret: '',
      token: '',
      encodingAesKey: '',
      defaultOpenKfId: 'wk_test',
      defaultServicerUserId: 'servicer_1',
      debounceMs: 0
    },
    langfuse: { publicKey: '', secretKey: '', baseUrl: '' },
    agent: { brandName: '绘唐 / 漫像工坊', customSystemPrompt: '', extraHandoffKeywords: '' },
    build: {
      version: 'v1.8.5-test',
      commitSha: 'test',
      buildDate: '',
      buildType: 'source',
      githubRepo: 'Yueyanc/ai-companion-cs',
      opsDataDir
    }
  };
}

describe('BackgroundTaskManager & /api/tasks Task Center', () => {
  const tempDirs: string[] = [];
  const runtimes: CompanionRuntime[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'companion-task-center-test-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()?.close();
    }
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('tracks live progress, structured debug/warn/error logs, SSE events, cancellation, and cleanup', () => {
    const mgr = new BackgroundTaskManager();
    const events: TaskCenterStreamEvent[] = [];
    const unsubscribe = mgr.subscribe(ev => events.push(ev));

    const handle = mgr.createTask({
      kind: 'qa_ingest',
      title: '投喂消化 · 测试文档',
      totalItems: 4,
      meta: { model: 'test-model', images: 2 }
    });

    handle.setProgress({ stage: '多模态识图', currentStep: '识图 1/2', completedItems: 1, totalItems: 4 });
    handle.debug('vision', '分析 image1.png', 'size=42KB');
    handle.warn('vision', '上游抖动重试一次');
    handle.error('extract', '第 2 批报 503');

    const detail = mgr.getTaskDetail(handle.id)!;
    expect(detail.status).toBe('running');
    expect(detail.progress).toBe(25);
    expect(detail.warnCount).toBe(1);
    expect(detail.errorCount).toBe(1);
    expect(detail.logs.length).toBeGreaterThanOrEqual(4);

    // Incremental log fetch via afterSeq
    const tail = mgr.getTaskDetail(handle.id, detail.logs[1]!.seq)!;
    expect(tail.logs.every(l => l.seq > detail.logs[1]!.seq)).toBe(true);

    // Cancellation fires hooks and sets aborted signal
    let cancelHookCalled = false;
    handle.onCancel(() => {
      cancelHookCalled = true;
    });
    mgr.cancelTask(handle.id);
    expect(cancelHookCalled).toBe(true);
    expect(handle.isCancelled()).toBe(true);
    handle.markCancelled('测试中止');

    const afterCancel = mgr.getTaskDetail(handle.id)!;
    expect(afterCancel.status).toBe('cancelled');
    expect(afterCancel.cancellable).toBe(false);

    // Clear finished removes cancelled task
    const cleared = mgr.clearFinished();
    expect(cleared.removedCount).toBe(1);
    expect(mgr.listTasks().tasks).toHaveLength(0);
    expect(events.some(e => e.type === 'log')).toBe(true);
    expect(events.some(e => e.type === 'cleared')).toBe(true);
    unsubscribe();
  });

  it('launches async Q&A transcript ingest (202) and exposes live task progress & debug logs over HTTP', async () => {
    const dir = await makeTempDir();
    const runtime = await createCompanionServer({ config: createTestConfig(dir), logger: false });
    runtimes.push(runtime);

    const startRes = await runtime.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa/ingest-transcript/async',
      payload: {
        sourceLabel: '出海项目FAQ测试',
        scopeTag: 'Dreamina',
        transcript: [
          '问：Dreamina 作品需要回填吗？',
          '答：需要电脑端打开回填链接，填写页面左上角信息提交即可。'
        ].join('\n')
      }
    });
    expect(startRes.statusCode).toBe(202);
    const { task } = startRes.json() as { task: { id: string; kind: string; title: string } };
    expect(task.id).toMatch(/^task_/);
    expect(task.kind).toBe('qa_ingest');
    expect(task.title).toContain('出海项目FAQ测试');

    // Wait briefly for the in-memory background worker to finish
    let detailStatus = 'running';
    let detailLogs: Array<{ level: string; stage: string; message: string }> = [];
    for (let i = 0; i < 40; i += 1) {
      const detailRes = await runtime.app.inject({
        method: 'GET',
        url: `/api/tasks/${encodeURIComponent(task.id)}`
      });
      expect(detailRes.statusCode).toBe(200);
      const body = detailRes.json() as {
        task: {
          status: string;
          progress: number;
          logs: Array<{ level: string; stage: string; message: string }>;
        };
      };
      detailStatus = body.task.status;
      detailLogs = body.task.logs;
      if (detailStatus === 'completed' || detailStatus === 'failed') break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    expect(detailStatus).toBe('completed');
    expect(detailLogs.some(l => l.stage === 'parse' && l.level === 'debug')).toBe(true);
    expect(detailLogs.some(l => l.stage === 'curate')).toBe(true);

    // List endpoint includes the finished task
    const listRes = await runtime.app.inject({ method: 'GET', url: '/api/tasks' });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json() as { tasks: Array<{ id: string }>; runningCount: number };
    expect(listBody.tasks.some(t => t.id === task.id)).toBe(true);
    expect(listBody.runningCount).toBe(0);

    // Clear finished removes it
    const clearRes = await runtime.app.inject({ method: 'DELETE', url: '/api/tasks/finished' });
    expect(clearRes.statusCode).toBe(200);
    expect((clearRes.json() as { removedCount: number }).removedCount).toBeGreaterThanOrEqual(1);
  });

  it('persists tasks & debug logs across restarts and reconciles interrupted running tasks', async () => {
    const kv = new Map<string, string>();
    const store = {
      async getCursor(key: string) {
        return kv.get(key) ?? null;
      },
      async setCursor(key: string, value: string) {
        kv.set(key, value);
      }
    };

    const mgr1 = new BackgroundTaskManager(store);
    const doneTask = mgr1.createTask({ kind: 'qa_ingest', title: '已完成任务' });
    doneTask.debug('vision', '识图详细日志');
    doneTask.complete('新增 3 条');

    const interruptedTask = mgr1.createTask({ kind: 'feishu_doc_sync', title: '重启中断任务' });
    interruptedTask.info('fetch', '正在拉取第 2 篇文档');
    await mgr1.close();

    // Simulate process restart with a fresh BackgroundTaskManager reading the same DB cursor
    const mgr2 = new BackgroundTaskManager(store);
    await mgr2.hydrateFromDb();

    const list = mgr2.listTasks();
    expect(list.tasks).toHaveLength(2);
    expect(list.runningCount).toBe(0);

    const restoredDone = mgr2.getTaskDetail(doneTask.id)!;
    expect(restoredDone.status).toBe('completed');
    expect(restoredDone.logs.some(l => l.message === '识图详细日志')).toBe(true);

    const restoredInterrupted = mgr2.getTaskDetail(interruptedTask.id)!;
    expect(restoredInterrupted.status).toBe('failed');
    expect(restoredInterrupted.error).toContain('服务进程已重启');
    expect(restoredInterrupted.logs.some(l => l.message === '正在拉取第 2 篇文档')).toBe(true);
  });

  it('supports checkpointed partial retry for qa_ingest: skips completed batches and retries ONLY failed ones', async () => {
    const dir = await makeTempDir();
    const cfg = createTestConfig(dir);
    cfg.llm.apiKey = 'mock-key';
    const origDelays = qaDistillerRuntime.retryDelaysMs;
    qaDistillerRuntime.retryDelaysMs = [0];

    const runtime = await createCompanionServer({ config: cfg, logger: false });
    runtimes.push(runtime);

    // Build a >30-line multi-section doc so it splits cleanly into 2 batches
    const lines = [
      '## 一、第一章规则',
      'Q：第一章怎么开白？',
      'A：在后台点第一章开白按钮即可。',
      ...Array.from({ length: 28 }, (_, i) => `补充说明行 ${i + 1}：普通背景介绍`),
      '## 二、第二章规则',
      'Q：第二章需要回填吗？',
      'A：第二章不需要回填，直接发关键词即可。'
    ];

    const seenPrompts: string[] = [];
    let batch2Attempts = 0;
    const spy = vi.spyOn(qaDistillerRuntime, 'generateText').mockImplementation(async ({ prompt }) => {
      seenPrompts.push(prompt);
      if (prompt.includes('第一章怎么开白')) {
        return JSON.stringify([
          {
            question: '第一章怎么开白？',
            altQuestions: [],
            answer: '在后台点第一章开白按钮即可。',
            scopeTag: '通用',
            riskLevel: 'low',
            confidence: 0.92,
            validUntil: null,
            ttlHours: null,
            evidenceIds: ['M2', 'M3'],
            sanitizationNotes: '',
            reason: '第一章问答'
          }
        ]);
      }
      if (prompt.includes('第二章需要回填吗')) {
        batch2Attempts += 1;
        // Fail the first 2 attempts (initial run + its 1 retry), then succeed on partial retry!
        if (batch2Attempts <= 2) {
          throw new Error('Cannot connect to API: other side closed');
        }
        return JSON.stringify([
          {
            question: '第二章需要回填吗？',
            altQuestions: [],
            answer: '第二章不需要回填，直接发关键词即可。',
            scopeTag: '通用',
            riskLevel: 'low',
            confidence: 0.92,
            validUntil: null,
            ttlHours: null,
            evidenceIds: ['M2', 'M3'],
            sanitizationNotes: '',
            reason: '第二章问答'
          }
        ]);
      }
      return '[]';
    });

    try {
      // 1. Initial async run: Batch 1 succeeds & saves immediately; Batch 2 fails -> retryable=true
      const startRes = await runtime.app.inject({
        method: 'POST',
        url: '/api/knowledge/qa/ingest-transcript/async',
        payload: {
          sourceLabel: '双章节FAQ测试',
          scopeTag: '通用',
          transcript: lines.join('\n')
        }
      });
      expect(startRes.statusCode).toBe(202);
      const task1Id = (startRes.json() as { task: { id: string } }).task.id;

      let task1: { status: string; retryable: boolean; failedItemsCount: number; retryLabel: string | null } = {
        status: 'running',
        retryable: false,
        failedItemsCount: 0,
        retryLabel: null
      };
      for (let i = 0; i < 60; i += 1) {
        const res = await runtime.app.inject({ method: 'GET', url: `/api/tasks/${task1Id}` });
        task1 = (res.json() as { task: typeof task1 }).task;
        if (task1.status !== 'running') break;
        await new Promise(r => setTimeout(r, 40));
      }

      expect(task1.status).toBe('completed');
      expect(task1.retryable).toBe(true);
      expect(task1.failedItemsCount).toBe(1);
      expect(task1.retryLabel).toContain('1 批');

      // Batch 1 Q&A is ALREADY saved in DB before retry!
      const qaBefore = (await runtime.app.inject({ method: 'GET', url: '/api/knowledge/qa' })).json() as {
        items: Array<{ question: string }>;
      };
      expect(qaBefore.items.map(q => q.question)).toContain('第一章怎么开白？');
      expect(qaBefore.items.map(q => q.question)).not.toContain('第二章需要回填吗？');

      const promptCountBeforeRetry = seenPrompts.length;

      // 2. Click "仅重试失败项": MUST NOT re-run Batch 1, ONLY run Batch 2!
      const retryRes = await runtime.app.inject({
        method: 'POST',
        url: `/api/tasks/${task1Id}/retry`
      });
      expect(retryRes.statusCode).toBe(202);
      const task2Id = (retryRes.json() as { task: { id: string } }).task.id;

      let task2: { status: string; retryable: boolean; parentTaskId: string | null } = {
        status: 'running',
        retryable: false,
        parentTaskId: null
      };
      for (let i = 0; i < 60; i += 1) {
        const res = await runtime.app.inject({ method: 'GET', url: `/api/tasks/${task2Id}` });
        task2 = (res.json() as { task: typeof task2 }).task;
        if (task2.status !== 'running') break;
        await new Promise(r => setTimeout(r, 40));
      }

      expect(task2.status).toBe('completed');
      expect(task2.retryable).toBe(false);
      expect(task2.parentTaskId).toBe(task1Id);

      // Verify ZERO extraction prompts for Batch 1 were sent during the retry run!
      const retryExtractPrompts = seenPrompts
        .slice(promptCountBeforeRetry)
        .filter(p => p.includes('原始编号消息'));
      expect(retryExtractPrompts).toHaveLength(1);
      expect(retryExtractPrompts[0]).not.toContain('第一章怎么开白');
      expect(retryExtractPrompts[0]).toContain('第二章需要回填吗');

      // Both Batch 1 and Batch 2 Q&As now exist in DB, and parent task is marked resolved!
      const qaAfter = (await runtime.app.inject({ method: 'GET', url: '/api/knowledge/qa' })).json() as {
        items: Array<{ question: string }>;
      };
      expect(qaAfter.items.map(q => q.question)).toContain('第一章怎么开白？');
      expect(qaAfter.items.map(q => q.question)).toContain('第二章需要回填吗？');

      const parentAfter = (
        await runtime.app.inject({ method: 'GET', url: `/api/tasks/${task1Id}` })
      ).json() as { task: { retryable: boolean } };
      expect(parentAfter.task.retryable).toBe(false);
    } finally {
      spy.mockRestore();
      qaDistillerRuntime.retryDelaysMs = origDelays;
    }
  });
});
