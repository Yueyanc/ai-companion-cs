import { randomUUID } from 'node:crypto';
import type {
  BackgroundTaskDetail,
  BackgroundTaskKind,
  BackgroundTaskLogEntry,
  BackgroundTaskLogLevel,
  BackgroundTaskStatus,
  BackgroundTaskSummary
} from '@companion/protocol';

const MAX_RETAINED_TASKS = 50;
const MAX_PERSISTED_TASKS = 35;
const MAX_PERSISTED_CHECKPOINTS = 8;
const MAX_LOGS_PER_TASK = 600;
const MAX_PERSISTED_LOGS_PER_TASK = 250;
const MAX_DETAIL_CHARS = 8000;
const PERSIST_CURSOR_KEY = 'system:background_tasks_v1';

export interface TaskPersistenceStore {
  getCursor(key: string): Promise<string | null>;
  setCursor(key: string, value: string): Promise<void>;
}

interface PersistedTaskSnapshot {
  id: string;
  kind: BackgroundTaskKind;
  title: string;
  status: BackgroundTaskStatus;
  stage: string;
  currentStep: string;
  progress: number;
  completedItems: number;
  totalItems: number;
  startedAt: string;
  startedAtMs: number;
  updatedAt: string;
  finishedAt: string | null;
  finishedAtMs: number | null;
  summary: string;
  error: string | null;
  warnCount: number;
  errorCount: number;
  cancellable: boolean;
  retryable: boolean;
  retryLabel: string | null;
  failedItemsCount: number;
  parentTaskId: string | null;
  meta: MetaRecord;
  checkpoint?: unknown;
  nextSeq: number;
  logs: BackgroundTaskLogEntry[];
}

export type TaskCenterStreamEvent =
  | { type: 'task'; task: BackgroundTaskSummary }
  | { type: 'log'; taskId: string; entry: BackgroundTaskLogEntry }
  | { type: 'cleared'; removedIds: string[] };

export type TaskCenterListener = (event: TaskCenterStreamEvent) => void;

type MetaRecord = Record<string, string | number | boolean | null>;

interface InternalTaskRecord {
  id: string;
  kind: BackgroundTaskKind;
  title: string;
  status: BackgroundTaskStatus;
  stage: string;
  currentStep: string;
  progress: number;
  completedItems: number;
  totalItems: number;
  startedAt: string;
  startedAtMs: number;
  updatedAt: string;
  finishedAt: string | null;
  finishedAtMs: number | null;
  summary: string;
  error: string | null;
  warnCount: number;
  errorCount: number;
  cancellable: boolean;
  retryable: boolean;
  retryLabel: string | null;
  failedItemsCount: number;
  parentTaskId: string | null;
  meta: MetaRecord;
  checkpoint?: unknown;
  result?: unknown;
  nextSeq: number;
  logs: BackgroundTaskLogEntry[];
  abortController: AbortController;
  cancelHooks: Array<() => void>;
}

export interface BackgroundTaskRetryStatePatch {
  retryable?: boolean;
  retryLabel?: string | null;
  failedItemsCount?: number;
  checkpoint?: unknown;
}

export interface BackgroundTaskProgressPatch {
  stage?: string;
  currentStep?: string;
  progress?: number;
  completedItems?: number;
  totalItems?: number;
  summary?: string;
  meta?: MetaRecord;
}

export class BackgroundTaskHandle {
  constructor(
    private readonly manager: BackgroundTaskManager,
    private readonly record: InternalTaskRecord
  ) {}

  get id(): string {
    return this.record.id;
  }

  get signal(): AbortSignal {
    return this.record.abortController.signal;
  }

  isCancelled(): boolean {
    return this.record.abortController.signal.aborted || this.record.status === 'cancelled';
  }

  onCancel(fn: () => void): void {
    if (this.isCancelled()) {
      try {
        fn();
      } catch {
        // ignore
      }
      return;
    }
    this.record.cancelHooks.push(fn);
  }

  snapshot(): BackgroundTaskSummary {
    return this.manager.toSummary(this.record);
  }

  setProgress(patch: BackgroundTaskProgressPatch): void {
    this.manager.updateProgress(this.record, patch);
  }

  mergeMeta(meta: MetaRecord): void {
    this.manager.updateProgress(this.record, { meta });
  }

  setRetryState(patch: BackgroundTaskRetryStatePatch, persistImmediately = false): void {
    this.manager.updateRetryState(this.record, patch, persistImmediately);
  }

  log(
    level: BackgroundTaskLogLevel,
    stage: string,
    message: string,
    detail?: string | null
  ): void {
    this.manager.appendLog(this.record, level, stage, message, detail);
  }

  debug(stage: string, message: string, detail?: string | null): void {
    this.log('debug', stage, message, detail);
  }

  info(stage: string, message: string, detail?: string | null): void {
    this.log('info', stage, message, detail);
  }

  warn(stage: string, message: string, detail?: string | null): void {
    this.log('warn', stage, message, detail);
  }

  error(stage: string, message: string, detail?: string | null): void {
    this.log('error', stage, message, detail);
  }

  complete(summary: string, result?: unknown): void {
    this.manager.finishTask(this.record, 'completed', summary, null, result);
  }

  fail(errorMessage: string, detail?: string | null): void {
    this.manager.finishTask(this.record, 'failed', errorMessage, errorMessage, undefined, detail);
  }

  markCancelled(summary = '任务已被用户手动中止'): void {
    this.manager.finishTask(this.record, 'cancelled', summary, null);
  }
}

export class BackgroundTaskManager {
  private readonly tasks = new Map<string, InternalTaskRecord>();
  private readonly order: string[] = []; // newest first
  private readonly listeners = new Set<TaskCenterListener>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private persistInFlight: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly store?: TaskPersistenceStore) {}

  /**
   * Restores recent background tasks & their debug logs from persistent storage (`kv_cursors`).
   * Any task that was still marked `running` / `queued` when the previous process stopped
   * is cleanly marked as `failed` (interrupted by server restart) so no ghost spinners remain.
   */
  async hydrateFromDb(): Promise<void> {
    if (!this.store) return;
    try {
      const raw = await this.store.getCursor(PERSIST_CURSOR_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      let reconciledAny = false;

      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const snap = item as Partial<PersistedTaskSnapshot>;
        if (!snap.id || !snap.kind || !snap.title || !snap.startedAt) continue;
        if (this.tasks.has(snap.id)) continue;

        const logs = Array.isArray(snap.logs) ? [...snap.logs] : [];
        let status: BackgroundTaskStatus = snap.status ?? 'completed';
        let stage = snap.stage ?? '已完成';
        let currentStep = snap.currentStep ?? '';
        let finishedAt = snap.finishedAt ?? null;
        let finishedAtMs =
          typeof snap.finishedAtMs === 'number'
            ? snap.finishedAtMs
            : finishedAt
              ? Date.parse(finishedAt)
              : null;
        let error = snap.error ?? null;
        let summary = snap.summary ?? '';
        let errorCount = typeof snap.errorCount === 'number' ? snap.errorCount : 0;
        let nextSeq =
          typeof snap.nextSeq === 'number' && snap.nextSeq > 0
            ? snap.nextSeq
            : logs.length > 0
              ? logs[logs.length - 1]!.seq + 1
              : 1;

        let retryable = Boolean(snap.retryable);
        let retryLabel = typeof snap.retryLabel === 'string' ? snap.retryLabel : null;
        const failedItemsCount =
          typeof snap.failedItemsCount === 'number' ? snap.failedItemsCount : 0;

        if (status === 'running' || status === 'queued') {
          reconciledAny = true;
          status = 'failed';
          stage = '已中断';
          error = '服务进程已重启，该进行中任务被中断（可点击断点续跑）';
          currentStep = error;
          summary = error;
          finishedAt = nowIso;
          finishedAtMs = nowMs;
          errorCount += 1;
          if (snap.checkpoint !== undefined) {
            retryable = true;
            retryLabel = retryLabel || '断点续跑（跳过已完成）';
          }
          logs.push({
            seq: nextSeq,
            ts: nowIso,
            level: 'error',
            stage: 'system',
            message: error
          });
          nextSeq += 1;
        }

        const startedAtMs =
          typeof snap.startedAtMs === 'number' && Number.isFinite(snap.startedAtMs)
            ? snap.startedAtMs
            : Date.parse(snap.startedAt) || nowMs;

        const record: InternalTaskRecord = {
          id: snap.id,
          kind: snap.kind,
          title: snap.title,
          status,
          stage,
          currentStep,
          progress: typeof snap.progress === 'number' ? snap.progress : status === 'completed' ? 100 : 0,
          completedItems: typeof snap.completedItems === 'number' ? snap.completedItems : 0,
          totalItems: typeof snap.totalItems === 'number' ? snap.totalItems : 0,
          startedAt: snap.startedAt,
          startedAtMs,
          updatedAt: snap.updatedAt ?? finishedAt ?? snap.startedAt,
          finishedAt,
          finishedAtMs: finishedAtMs && Number.isFinite(finishedAtMs) ? finishedAtMs : null,
          summary,
          error,
          warnCount: typeof snap.warnCount === 'number' ? snap.warnCount : 0,
          errorCount,
          cancellable: false,
          retryable,
          retryLabel,
          failedItemsCount,
          parentTaskId: typeof snap.parentTaskId === 'string' ? snap.parentTaskId : null,
          meta: snap.meta && typeof snap.meta === 'object' ? { ...snap.meta } : {},
          ...(snap.checkpoint !== undefined ? { checkpoint: snap.checkpoint } : {}),
          nextSeq,
          logs,
          abortController: new AbortController(),
          cancelHooks: []
        };

        this.tasks.set(record.id, record);
        this.order.push(record.id);
      }

      if (reconciledAny) {
        this.schedulePersist(true);
      }
    } catch {
      // Non-fatal: corrupt cursor should never block server startup
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    await this.flushPersistNow().catch(() => {});
  }

  private schedulePersist(immediate = false): void {
    if (!this.store || this.closed) return;
    if (immediate) {
      if (this.persistTimer) {
        clearTimeout(this.persistTimer);
        this.persistTimer = null;
      }
      void this.flushPersistNow();
      return;
    }
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flushPersistNow();
    }, 600);
  }

  private flushPersistNow(): Promise<void> {
    if (!this.store) return Promise.resolve();
    const snapshots: PersistedTaskSnapshot[] = [];
    let persistedCheckpointCount = 0;
    for (const id of this.order.slice(0, MAX_PERSISTED_TASKS)) {
      const rec = this.tasks.get(id);
      if (!rec) continue;
      const keepCheckpoint =
        rec.checkpoint !== undefined && persistedCheckpointCount < MAX_PERSISTED_CHECKPOINTS;
      if (keepCheckpoint) persistedCheckpointCount += 1;
      snapshots.push({
        id: rec.id,
        kind: rec.kind,
        title: rec.title,
        status: rec.status,
        stage: rec.stage,
        currentStep: rec.currentStep,
        progress: rec.progress,
        completedItems: rec.completedItems,
        totalItems: rec.totalItems,
        startedAt: rec.startedAt,
        startedAtMs: rec.startedAtMs,
        updatedAt: rec.updatedAt,
        finishedAt: rec.finishedAt,
        finishedAtMs: rec.finishedAtMs,
        summary: rec.summary,
        error: rec.error,
        warnCount: rec.warnCount,
        errorCount: rec.errorCount,
        cancellable: rec.cancellable,
        retryable: rec.retryable,
        retryLabel: rec.retryLabel,
        failedItemsCount: rec.failedItemsCount,
        parentTaskId: rec.parentTaskId,
        meta: { ...rec.meta },
        ...(keepCheckpoint ? { checkpoint: rec.checkpoint } : {}),
        nextSeq: rec.nextSeq,
        logs: rec.logs.slice(-MAX_PERSISTED_LOGS_PER_TASK)
      });
    }
    const payload = JSON.stringify(snapshots);
    this.persistInFlight = this.persistInFlight
      .then(() => this.store!.setCursor(PERSIST_CURSOR_KEY, payload))
      .catch(() => {});
    return this.persistInFlight;
  }

  createTask(params: {
    kind: BackgroundTaskKind;
    title: string;
    stage?: string;
    currentStep?: string;
    progress?: number;
    totalItems?: number;
    cancellable?: boolean;
    parentTaskId?: string | null;
    meta?: MetaRecord;
    checkpoint?: unknown;
  }): BackgroundTaskHandle {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const id = `task_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

    const record: InternalTaskRecord = {
      id,
      kind: params.kind,
      title: params.title.trim() || '后台任务',
      status: 'running',
      stage: params.stage?.trim() || '初始化',
      currentStep: params.currentStep?.trim() || '正在启动任务…',
      progress:
        params.progress !== undefined
          ? params.progress < 0
            ? -1
            : Math.min(100, Math.max(0, Math.round(params.progress)))
          : params.totalItems && params.totalItems > 0
            ? 0
            : -1,
      completedItems: 0,
      totalItems: Math.max(0, Math.floor(params.totalItems ?? 0)),
      startedAt: nowIso,
      startedAtMs: nowMs,
      updatedAt: nowIso,
      finishedAt: null,
      finishedAtMs: null,
      summary: '',
      error: null,
      warnCount: 0,
      errorCount: 0,
      cancellable: params.cancellable ?? true,
      retryable: false,
      retryLabel: null,
      failedItemsCount: 0,
      parentTaskId: params.parentTaskId ?? null,
      meta: { ...(params.meta ?? {}) },
      ...(params.checkpoint !== undefined ? { checkpoint: params.checkpoint } : {}),
      nextSeq: 1,
      logs: [],
      abortController: new AbortController(),
      cancelHooks: []
    };

    this.tasks.set(id, record);
    this.order.unshift(id);
    this.pruneOldFinished();

    const handle = new BackgroundTaskHandle(this, record);
    this.appendLog(record, 'info', 'system', `任务已启动：${record.title}`);
    this.emit({ type: 'task', task: this.toSummary(record) });
    this.schedulePersist(true);
    return handle;
  }

  listTasks(): {
    tasks: BackgroundTaskSummary[];
    runningCount: number;
    failedCount: number;
  } {
    const tasks: BackgroundTaskSummary[] = [];
    let runningCount = 0;
    let failedCount = 0;

    for (const id of this.order) {
      const rec = this.tasks.get(id);
      if (!rec) continue;
      const summary = this.toSummary(rec);
      tasks.push(summary);
      if (summary.status === 'running' || summary.status === 'queued') {
        runningCount += 1;
      } else if (summary.status === 'failed') {
        failedCount += 1;
      }
    }

    return { tasks, runningCount, failedCount };
  }

  getTaskDetail(taskId: string, afterSeq?: number): BackgroundTaskDetail | null {
    const rec = this.tasks.get(taskId);
    if (!rec) return null;
    const logs =
      typeof afterSeq === 'number' && Number.isFinite(afterSeq) && afterSeq > 0
        ? rec.logs.filter(entry => entry.seq > afterSeq)
        : [...rec.logs];
    return {
      ...this.toSummary(rec),
      logs,
      ...(rec.result !== undefined ? { result: rec.result } : {})
    };
  }

  cancelTask(taskId: string): BackgroundTaskSummary | null {
    const rec = this.tasks.get(taskId);
    if (!rec) return null;
    if (rec.status !== 'running' && rec.status !== 'queued') {
      return this.toSummary(rec);
    }
    if (!rec.cancellable) {
      throw new Error('当前任务不支持手动中止');
    }
    if (!rec.abortController.signal.aborted) {
      rec.abortController.abort(new Error('用户手动中止了该后台任务'));
      this.appendLog(rec, 'warn', 'system', '已收到用户取消指令，正在安全中止当前步骤…');
      rec.currentStep = '正在中止…';
      rec.updatedAt = new Date().toISOString();
      for (const hook of rec.cancelHooks) {
        try {
          hook();
        } catch {
          // ignore hook error
        }
      }
      this.emit({ type: 'task', task: this.toSummary(rec) });
    }
    return this.toSummary(rec);
  }

  clearFinished(): { removedCount: number; removedIds: string[] } {
    const removedIds: string[] = [];
    for (let i = this.order.length - 1; i >= 0; i -= 1) {
      const id = this.order[i]!;
      const rec = this.tasks.get(id);
      if (!rec) {
        this.order.splice(i, 1);
        continue;
      }
      if (rec.status !== 'running' && rec.status !== 'queued') {
        this.tasks.delete(id);
        this.order.splice(i, 1);
        removedIds.push(id);
      }
    }
    if (removedIds.length > 0) {
      this.emit({ type: 'cleared', removedIds });
      this.schedulePersist(true);
    }
    return { removedCount: removedIds.length, removedIds };
  }

  subscribe(listener: TaskCenterListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getTaskSummary(taskId: string): BackgroundTaskSummary | null {
    const rec = this.tasks.get(taskId);
    return rec ? this.toSummary(rec) : null;
  }

  getCheckpoint<T = unknown>(taskId: string): T | null {
    const rec = this.tasks.get(taskId);
    if (!rec || rec.checkpoint === undefined) return null;
    return rec.checkpoint as T;
  }

  markParentRetried(parentTaskId: string | null | undefined, childTaskId: string): void {
    if (!parentTaskId) return;
    const parent = this.tasks.get(parentTaskId);
    if (!parent) return;
    parent.retryable = false;
    parent.retryLabel = null;
    parent.updatedAt = new Date().toISOString();
    this.appendLog(
      parent,
      'info',
      'system',
      `已通过断点重试任务 ${childTaskId} 补全所有剩余/失败项`
    );
    this.emit({ type: 'task', task: this.toSummary(parent) });
    this.schedulePersist(true);
  }

  updateRetryState(
    rec: InternalTaskRecord,
    patch: BackgroundTaskRetryStatePatch,
    persistImmediately = false
  ): void {
    if (patch.retryable !== undefined) rec.retryable = patch.retryable;
    if (patch.retryLabel !== undefined) rec.retryLabel = patch.retryLabel;
    if (patch.failedItemsCount !== undefined) {
      rec.failedItemsCount = Math.max(0, Math.floor(patch.failedItemsCount));
    }
    if (patch.checkpoint !== undefined) rec.checkpoint = patch.checkpoint;
    rec.updatedAt = new Date().toISOString();
    this.emit({ type: 'task', task: this.toSummary(rec) });
    this.schedulePersist(persistImmediately);
  }

  toSummary(rec: InternalTaskRecord): BackgroundTaskSummary {
    const endMs = rec.finishedAtMs ?? Date.now();
    const durationMs = Math.max(0, endMs - rec.startedAtMs);
    const isTerminal =
      rec.status === 'completed' || rec.status === 'failed' || rec.status === 'cancelled';
    return {
      id: rec.id,
      kind: rec.kind,
      title: rec.title,
      status: rec.status,
      stage: rec.stage,
      currentStep: rec.currentStep,
      progress: rec.progress,
      completedItems: rec.completedItems,
      totalItems: rec.totalItems,
      startedAt: rec.startedAt,
      updatedAt: rec.updatedAt,
      finishedAt: rec.finishedAt,
      durationMs,
      summary: rec.summary,
      error: rec.error,
      warnCount: rec.warnCount,
      errorCount: rec.errorCount,
      cancellable: rec.cancellable && !isTerminal,
      retryable: isTerminal && rec.retryable,
      retryLabel: isTerminal && rec.retryable ? rec.retryLabel : null,
      failedItemsCount: rec.failedItemsCount,
      parentTaskId: rec.parentTaskId,
      logCount: rec.logs.length,
      meta: { ...rec.meta }
    };
  }

  updateProgress(rec: InternalTaskRecord, patch: BackgroundTaskProgressPatch): void {
    if (rec.status === 'completed' || rec.status === 'failed' || rec.status === 'cancelled') {
      return;
    }
    if (patch.stage !== undefined) rec.stage = patch.stage;
    if (patch.currentStep !== undefined) rec.currentStep = patch.currentStep;
    if (patch.completedItems !== undefined) rec.completedItems = Math.max(0, Math.floor(patch.completedItems));
    if (patch.totalItems !== undefined) rec.totalItems = Math.max(0, Math.floor(patch.totalItems));
    if (patch.progress !== undefined) {
      rec.progress = patch.progress < 0 ? -1 : Math.min(100, Math.max(0, Math.round(patch.progress)));
    } else if (rec.totalItems > 0) {
      rec.progress = Math.min(99, Math.max(0, Math.round((rec.completedItems / rec.totalItems) * 100)));
    }
    if (patch.summary !== undefined) rec.summary = patch.summary;
    if (patch.meta) {
      rec.meta = { ...rec.meta, ...patch.meta };
    }
    rec.updatedAt = new Date().toISOString();
    this.emit({ type: 'task', task: this.toSummary(rec) });
    this.schedulePersist(false);
  }

  appendLog(
    rec: InternalTaskRecord,
    level: BackgroundTaskLogLevel,
    stage: string,
    message: string,
    detail?: string | null
  ): void {
    const cleanMsg = message.trim();
    if (!cleanMsg) return;
    const cleanDetail = detail?.trim() ? detail.trim().slice(0, MAX_DETAIL_CHARS) : null;
    const entry: BackgroundTaskLogEntry = {
      seq: rec.nextSeq,
      ts: new Date().toISOString(),
      level,
      stage: stage.trim() || rec.stage || 'system',
      message: cleanMsg.slice(0, 2000),
      ...(cleanDetail ? { detail: cleanDetail } : {})
    };
    rec.nextSeq += 1;
    rec.logs.push(entry);
    if (rec.logs.length > MAX_LOGS_PER_TASK) {
      rec.logs.splice(0, rec.logs.length - MAX_LOGS_PER_TASK);
    }
    if (level === 'warn') rec.warnCount += 1;
    if (level === 'error') rec.errorCount += 1;
    rec.updatedAt = entry.ts;
    this.emit({ type: 'log', taskId: rec.id, entry });
    if (level === 'warn' || level === 'error') {
      this.emit({ type: 'task', task: this.toSummary(rec) });
    }
    this.schedulePersist(false);
  }

  finishTask(
    rec: InternalTaskRecord,
    status: 'completed' | 'failed' | 'cancelled',
    summary: string,
    error: string | null,
    result?: unknown,
    errorDetail?: string | null
  ): void {
    if (rec.status === 'completed' || rec.status === 'failed' || rec.status === 'cancelled') {
      return;
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    rec.status = status;
    rec.finishedAt = nowIso;
    rec.finishedAtMs = nowMs;
    rec.updatedAt = nowIso;
    rec.summary = summary.trim();
    rec.error = error;
    if (result !== undefined) {
      rec.result = result;
    }
    if (status === 'completed') {
      rec.stage = '已完成';
      rec.currentStep = summary.trim() || '任务执行完成';
      rec.progress = 100;
      if (rec.totalItems > 0) rec.completedItems = rec.totalItems;
      const elapsedSec = ((nowMs - rec.startedAtMs) / 1000).toFixed(1);
      this.appendLog(rec, 'info', 'system', `任务完成（总耗时 ${elapsedSec}s）：${rec.summary || '已完成'}`);
    } else if (status === 'cancelled') {
      rec.stage = '已取消';
      rec.currentStep = summary.trim() || '任务已取消';
      const elapsedSec = ((nowMs - rec.startedAtMs) / 1000).toFixed(1);
      this.appendLog(rec, 'warn', 'system', `任务已中止（已运行 ${elapsedSec}s）：${rec.summary}`);
    } else {
      rec.stage = '执行失败';
      rec.currentStep = error || summary || '任务执行失败';
      const elapsedSec = ((nowMs - rec.startedAtMs) / 1000).toFixed(1);
      this.appendLog(
        rec,
        'error',
        'system',
        `任务失败（耗时 ${elapsedSec}s）：${error || summary}`,
        errorDetail
      );
    }
    this.emit({ type: 'task', task: this.toSummary(rec) });
    this.schedulePersist(true);
  }

  private emit(event: TaskCenterStreamEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures
      }
    }
  }

  private pruneOldFinished(): void {
    while (this.order.length > MAX_RETAINED_TASKS) {
      let pruned = false;
      for (let i = this.order.length - 1; i >= 0; i -= 1) {
        const id = this.order[i]!;
        const rec = this.tasks.get(id);
        if (!rec || (rec.status !== 'running' && rec.status !== 'queued')) {
          this.tasks.delete(id);
          this.order.splice(i, 1);
          pruned = true;
          break;
        }
      }
      if (!pruned) break;
    }
  }
}
