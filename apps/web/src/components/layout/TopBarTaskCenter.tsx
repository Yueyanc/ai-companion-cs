import type {
  BackgroundTaskKind,
  BackgroundTaskLogEntry,
  BackgroundTaskStatus,
  BackgroundTaskSummary
} from '@companion/protocol';
import {
  Activity,
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  RefreshCw,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { useTaskCenter } from './TaskCenterContext';

const KIND_LABELS: Record<BackgroundTaskKind, string> = {
  qa_ingest: '投喂消化',
  feishu_doc_sync: '飞书文档同步',
  doc_reclassify: '文档再识别',
  feishu_chat_backfill: '飞书群回溯',
  feishu_chat_sync: '飞书群同步',
  docs_reembed: '全库重算向量',
  doc_manual_ingest: '文档入库'
};

const META_KEY_LABELS: Record<string, string> = {
  model: '模型',
  gateway: '网关',
  images: '图片',
  chars: '字数',
  lines: '段落',
  scopeTag: '标签',
  sourceLabel: '来源',
  discovered: '发现文档',
  batches: '批次',
  fetchedMessages: '已拉消息',
  docs: '文档数',
  qas: 'Q&A数',
  chunks: '切片数',
  mode: '模式',
  sinceDate: '起始日期',
  multimodal: '多模态向量',
  hasMedia: '含媒体'
};

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatLogTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function formatClock(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function computeLiveDurationMs(task: BackgroundTaskSummary, nowMs: number): number {
  if (task.finishedAt) return task.durationMs;
  const startedMs = Date.parse(task.startedAt);
  if (!Number.isFinite(startedMs)) return task.durationMs;
  return Math.max(0, nowMs - startedMs);
}

function StatusBadge({ status }: { status: BackgroundTaskStatus }) {
  if (status === 'running' || status === 'queued') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/12 px-2 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        运行中
      </span>
    );
  }
  if (status === 'completed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="h-2.5 w-2.5" />
        已完成
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/12 px-2 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-400">
        <XCircle className="h-2.5 w-2.5" />
        失败
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-500/12 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-400">
      <Ban className="h-2.5 w-2.5" />
      已中止
    </span>
  );
}

export function TopBarTaskCenter() {
  const {
    enabled,
    tasks,
    runningCount,
    failedCount,
    connected,
    open,
    selectedTaskId,
    selectedLogs,
    loadingDetail,
    openTaskCenter,
    closeTaskCenter,
    selectTask,
    refreshTaskDetail,
    cancelTask,
    retryTask,
    clearFinished
  } = useTaskCenter();

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [listFilter, setListFilter] = useState<'all' | 'running' | 'error'>('all');
  const [logFilter, setLogFilter] = useState<'all' | 'info' | 'warn_error'>('all');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const logContainerRef = useRef<HTMLDivElement>(null);

  // Live 1s timer while any task is running OR drawer is open
  useEffect(() => {
    if (!enabled || (runningCount === 0 && !open)) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled, runningCount, open]);

  // Esc key closes drawer
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeTaskCenter();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, closeTaskCenter]);

  const activeTask = useMemo(
    () => tasks.find(t => t.status === 'running' || t.status === 'queued') ?? null,
    [tasks]
  );

  const selectedTask = useMemo(
    () => tasks.find(t => t.id === selectedTaskId) ?? null,
    [tasks, selectedTaskId]
  );

  const filteredTasks = useMemo(() => {
    if (listFilter === 'running') {
      return tasks.filter(t => t.status === 'running' || t.status === 'queued');
    }
    if (listFilter === 'error') {
      return tasks.filter(t => t.status === 'failed' || t.errorCount > 0 || t.warnCount > 0);
    }
    return tasks;
  }, [tasks, listFilter]);

  const filteredLogs = useMemo(() => {
    if (logFilter === 'warn_error') {
      return selectedLogs.filter(l => l.level === 'warn' || l.level === 'error');
    }
    if (logFilter === 'info') {
      return selectedLogs.filter(l => l.level !== 'debug');
    }
    return selectedLogs;
  }, [selectedLogs, logFilter]);

  const errorLogs = useMemo(
    () => selectedLogs.filter(l => l.level === 'error'),
    [selectedLogs]
  );

  // Auto-scroll live console to bottom when new logs arrive
  useEffect(() => {
    if (!open || !autoScroll) return;
    const el = logContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [open, autoScroll, filteredLogs.length]);

  if (!enabled) return null;

  const finishedCount = tasks.filter(
    t => t.status !== 'running' && t.status !== 'queued'
  ).length;

  async function handleCopyLogs() {
    if (!selectedTask) return;
    const metaLines = Object.entries(selectedTask.meta ?? {})
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v]) => `${META_KEY_LABELS[k] ?? k}: ${String(v)}`);
    const header = [
      `任务: ${selectedTask.title} (${selectedTask.id})`,
      `类型: ${KIND_LABELS[selectedTask.kind] ?? selectedTask.kind} | 状态: ${selectedTask.status} | 阶段: ${selectedTask.stage}`,
      `开始: ${selectedTask.startedAt} | 结束: ${selectedTask.finishedAt ?? '进行中'} | 耗时: ${formatDuration(computeLiveDurationMs(selectedTask, nowMs))}`,
      metaLines.length > 0 ? `参数: ${metaLines.join(' | ')}` : '',
      selectedTask.error ? `错误: ${selectedTask.error}` : '',
      '--- 详细日志 ---'
    ]
      .filter(Boolean)
      .join('\n');

    const body = selectedLogs
      .map(
        l =>
          `[${formatLogTime(l.ts)}] [${l.level.toUpperCase()}] [${l.stage}] ${l.message}${
            l.detail ? `\n    ${l.detail.replace(/\n/g, '\n    ')}` : ''
          }`
      )
      .join('\n');

    try {
      await navigator.clipboard.writeText(`${header}\n${body}`);
      setCopied(true);
      toast.success('已复制完整任务与 Debug 日志');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  }

  return (
    <>
      {/* Top-bar trigger button */}
      <button
        type="button"
        onClick={() => openTaskCenter()}
        title="查看后台任务进度与实时 Debug 输出"
        className={cn(
          'pressable inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors',
          runningCount > 0
            ? 'border-blue-500/35 bg-blue-500/10 text-blue-700 hover:bg-blue-500/15 dark:text-blue-300'
            : failedCount > 0
              ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 hover:bg-rose-500/15 dark:text-rose-300'
              : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
        )}
      >
        {runningCount > 0 ? (
          <>
            <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600 dark:text-blue-400" />
            <span className="hidden sm:inline">任务中</span>
            <span className="rounded-full bg-blue-600 px-1.5 py-0.2 text-[10px] font-semibold tabular-nums text-white">
              {runningCount}
            </span>
            {activeTask && activeTask.progress >= 0 ? (
              <span className="hidden font-mono text-[11px] tabular-nums md:inline">
                {activeTask.progress}%
              </span>
            ) : null}
            {activeTask ? (
              <span className="hidden font-mono text-[10px] tabular-nums opacity-80 lg:inline">
                {formatDuration(computeLiveDurationMs(activeTask, nowMs))}
              </span>
            ) : null}
          </>
        ) : failedCount > 0 ? (
          <>
            <AlertTriangle className="h-3.5 w-3.5 text-rose-500" />
            <span className="hidden sm:inline">任务中心</span>
            <span className="rounded-full bg-rose-500 px-1.5 py-0.2 text-[10px] font-semibold tabular-nums text-white">
              {failedCount} 失败
            </span>
          </>
        ) : (
          <>
            <Activity className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">任务中心</span>
            {tasks.length > 0 ? (
              <span className="rounded-full bg-[var(--surface-hover)] px-1.5 py-0.2 text-[10px] tabular-nums text-[var(--text-muted)]">
                {tasks.length}
              </span>
            ) : null}
          </>
        )}
      </button>

      {/* Slide-over Task Center Console Drawer (Portaled to document.body so header backdrop-blur cannot trap fixed positioning) */}
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div className="fixed inset-0 z-50 flex justify-end">
              <div
                className="fixed inset-0 bg-black/30 backdrop-blur-[2px] transition-opacity"
                onClick={closeTaskCenter}
              />
              <aside
                role="dialog"
                aria-label="后台任务中心"
                className="relative z-10 flex h-full w-full max-w-[820px] flex-col border-l border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-2xl"
              >
            {/* Drawer Header */}
            <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--brand)]/10 text-[var(--brand)]">
                  <Terminal className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                      后台任务中心
                    </h2>
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium',
                        connected
                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                      )}
                    >
                      <span
                        className={cn(
                          'h-1.5 w-1.5 rounded-full',
                          connected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
                        )}
                      />
                      {connected ? '实时输出流' : '重连中'}
                    </span>
                  </div>
                  <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                    统一监控投喂消化、飞书同步、文档识别、群回溯与向量重算的实时进度与 Debug 日志
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {finishedCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => void clearFinished()}
                    className="pressable inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                  >
                    <Trash2 className="h-3 w-3" />
                    清空已结束
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={closeTaskCenter}
                  aria-label="关闭任务中心"
                  className="pressable inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Filter Sub-bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 px-5 py-2 text-[11px]">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'all', label: `全部 (${tasks.length})` },
                    { id: 'running', label: `进行中 (${runningCount})` },
                    {
                      id: 'error',
                      label: `含异常 (${tasks.filter(t => t.status === 'failed' || t.errorCount > 0 || t.warnCount > 0).length})`
                    }
                  ] as const
                ).map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setListFilter(tab.id)}
                    className={cn(
                      'rounded-md px-2.5 py-1 font-medium transition-colors',
                      listFilter === tab.id
                        ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-subtle)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <span className="text-[10.5px] text-[var(--text-muted)]">
                支持：投喂消化 · 飞书文档同步 · 文档再识别 · 飞书群回溯/同步 · 向量重算 · 文档入库
              </span>
            </div>

            {/* Split Body */}
            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              {/* Left Column: Task List */}
              <div className="max-h-[220px] shrink-0 overflow-y-auto border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/35 p-2.5 md:max-h-none md:w-[258px] md:border-b-0 md:border-r">
                {filteredTasks.length === 0 ? (
                  <div className="flex h-full min-h-[140px] flex-col items-center justify-center px-3 text-center text-[11px] text-[var(--text-muted)]">
                    <Activity className="mb-2 h-5 w-5 opacity-40" />
                    <p>暂无后台任务记录</p>
                    <p className="mt-1 text-[10px] opacity-80">
                      发起文档导入、投喂消化或飞书同步后，会在这里实时显示进度与详细日志
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {filteredTasks.map(task => {
                      const isSelected = task.id === selectedTask?.id;
                      const isRunning = task.status === 'running' || task.status === 'queued';
                      const elapsed = formatDuration(computeLiveDurationMs(task, nowMs));
                      return (
                        <button
                          key={task.id}
                          type="button"
                          onClick={() => selectTask(task.id)}
                          className={cn(
                            'w-full rounded-xl border p-2.5 text-left transition-all',
                            isSelected
                              ? 'border-[var(--brand)] bg-[var(--surface-card)] shadow-xs'
                              : 'border-[var(--border-subtle)] bg-[var(--surface-card)]/70 hover:border-[var(--border-strong)] hover:bg-[var(--surface-card)]'
                          )}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="rounded bg-[var(--surface-hover)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                              {KIND_LABELS[task.kind] ?? task.kind}
                            </span>
                            <StatusBadge status={task.status} />
                          </div>

                          <div className="mt-1.5 break-words text-xs font-medium leading-snug text-[var(--text-primary)] [overflow-wrap:anywhere]">
                            {task.title}
                          </div>

                          <div className="mt-1 whitespace-pre-wrap break-words text-[10.5px] leading-snug text-[var(--text-muted)] [overflow-wrap:anywhere]">
                            {task.currentStep || task.summary || task.stage}
                          </div>

                          {/* Progress Bar */}
                          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                            {task.progress >= 0 ? (
                              <div
                                className={cn(
                                  'h-full rounded-full transition-all duration-300',
                                  task.status === 'failed'
                                    ? 'bg-rose-500'
                                    : task.status === 'completed'
                                      ? 'bg-emerald-500'
                                      : task.status === 'cancelled'
                                        ? 'bg-slate-400'
                                        : 'bg-[var(--brand)]'
                                )}
                                style={{ width: `${Math.max(4, Math.min(100, task.progress))}%` }}
                              />
                            ) : isRunning ? (
                              <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--brand)]" />
                            ) : null}
                          </div>

                          <div className="mt-1.5 flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                              <Clock className="h-2.5 w-2.5" />
                              {elapsed}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {task.retryable ? (
                                <span className="rounded bg-amber-500/15 px-1 py-0 text-[9.5px] font-medium text-amber-700 dark:text-amber-300">
                                  可补跑
                                </span>
                              ) : null}
                              {task.errorCount > 0 ? (
                                <span className="font-medium text-rose-600 dark:text-rose-400">
                                  {task.errorCount} 错
                                </span>
                              ) : null}
                              {task.warnCount > 0 ? (
                                <span className="font-medium text-amber-600 dark:text-amber-400">
                                  {task.warnCount} 警
                                </span>
                              ) : null}
                              {task.progress >= 0 ? (
                                <span className="font-mono tabular-nums">{task.progress}%</span>
                              ) : null}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Right Column: Detailed Progress & Live Debug Console */}
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-card)]">
                {!selectedTask ? (
                  <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-xs text-[var(--text-muted)]">
                    <Terminal className="mb-2 h-6 w-6 opacity-35" />
                    <p>在左侧选择一个任务，即可查看实时步骤、耗时、报错与详细 Debug 日志</p>
                  </div>
                ) : (
                  <>
                    {/* Task Detail Summary Header */}
                    <div className="space-y-2.5 border-b border-[var(--border-subtle)] p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-[var(--brand)]/10 px-1.5 py-0.5 text-[10px] font-medium text-[var(--brand)]">
                              {KIND_LABELS[selectedTask.kind] ?? selectedTask.kind}
                            </span>
                            <StatusBadge status={selectedTask.status} />
                            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                              {selectedTask.id}
                            </span>
                          </div>
                          <h3 className="mt-1 break-words text-sm font-semibold text-[var(--text-primary)]">
                            {selectedTask.title}
                          </h3>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {selectedTask.retryable ? (
                            <button
                              type="button"
                              disabled={retryingId === selectedTask.id}
                              onClick={() => {
                                setRetryingId(selectedTask.id);
                                void retryTask(selectedTask.id).finally(() => setRetryingId(null));
                              }}
                              className="pressable inline-flex h-7 items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/12 px-2.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300"
                            >
                              {retryingId === selectedTask.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RotateCcw className="h-3 w-3" />
                              )}
                              {selectedTask.retryLabel || '仅重试失败项'}
                            </button>
                          ) : null}
                          {selectedTask.cancellable ? (
                            <button
                              type="button"
                              onClick={() => void cancelTask(selectedTask.id)}
                              className="pressable inline-flex h-7 items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 text-[11px] font-medium text-rose-600 hover:bg-rose-500/15 dark:text-rose-400"
                            >
                              <Square className="h-3 w-3 fill-current" />
                              中止任务
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void refreshTaskDetail(selectedTask.id)}
                            title="刷新日志"
                            className="pressable inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            <RefreshCw
                              className={cn('h-3.5 w-3.5', loadingDetail && 'animate-spin')}
                            />
                          </button>
                        </div>
                      </div>

                      {/* Current Stage + Progress Bar + Timing */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 p-2.5">
                        <div className="flex items-start justify-between gap-2 text-[11px]">
                          <div className="flex min-w-0 flex-1 items-start gap-1.5">
                            <span className="shrink-0 rounded bg-[var(--surface-hover)] px-1.5 py-0.5 font-medium text-[var(--text-primary)]">
                              {selectedTask.stage}
                            </span>
                            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words leading-relaxed text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                              {selectedTask.currentStep || selectedTask.summary}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 pt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                            {selectedTask.totalItems > 0 ? (
                              <span>
                                {selectedTask.completedItems}/{selectedTask.totalItems}
                              </span>
                            ) : null}
                            {selectedTask.progress >= 0 ? (
                              <span className="font-semibold text-[var(--text-primary)]">
                                {selectedTask.progress}%
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                          {selectedTask.progress >= 0 ? (
                            <div
                              className={cn(
                                'h-full rounded-full transition-all duration-300',
                                selectedTask.status === 'failed'
                                  ? 'bg-rose-500'
                                  : selectedTask.status === 'completed'
                                    ? 'bg-emerald-500'
                                    : selectedTask.status === 'cancelled'
                                      ? 'bg-slate-400'
                                      : 'bg-[var(--brand)]'
                              )}
                              style={{
                                width: `${Math.max(3, Math.min(100, selectedTask.progress))}%`
                              }}
                            />
                          ) : (
                            <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--brand)]" />
                          )}
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-[var(--text-muted)]">
                          <span>
                            已耗时：
                            <strong className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                              {formatDuration(computeLiveDurationMs(selectedTask, nowMs))}
                            </strong>
                          </span>
                          <span>开始：{formatClock(selectedTask.startedAt)}</span>
                          {selectedTask.finishedAt ? (
                            <span>结束：{formatClock(selectedTask.finishedAt)}</span>
                          ) : null}
                          <span>日志：{selectedLogs.length} 条</span>
                          {selectedTask.warnCount > 0 ? (
                            <span className="text-amber-600 dark:text-amber-400">
                              警告：{selectedTask.warnCount}
                            </span>
                          ) : null}
                          {selectedTask.errorCount > 0 ? (
                            <span className="font-medium text-rose-600 dark:text-rose-400">
                              错误：{selectedTask.errorCount}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {/* Metadata Chips */}
                      {Object.keys(selectedTask.meta ?? {}).length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {Object.entries(selectedTask.meta).map(([k, v]) => {
                            if (v === null || v === undefined || v === '') return null;
                            return (
                              <span
                                key={k}
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)]"
                              >
                                <span className="text-[var(--text-muted)]">
                                  {META_KEY_LABELS[k] ?? k}:
                                </span>
                                <span className="font-mono">
                                  {typeof v === 'boolean' ? (v ? '是' : '否') : String(v)}
                                </span>
                              </span>
                            );
                          })}
                        </div>
                      ) : null}

                      {/* Prominent Error Summary Box */}
                      {selectedTask.error || errorLogs.length > 0 ? (
                        <div className="rounded-xl border border-rose-500/30 bg-rose-500/8 p-2.5 text-[11px] text-rose-700 dark:text-rose-300">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 font-semibold">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                              <span>
                                报错摘要
                                {errorLogs.length > 0 ? `（共 ${errorLogs.length} 条错误事件）` : ''}
                              </span>
                            </div>
                            {selectedTask.retryable ? (
                              <button
                                type="button"
                                disabled={retryingId === selectedTask.id}
                                onClick={() => {
                                  setRetryingId(selectedTask.id);
                                  void retryTask(selectedTask.id).finally(() => setRetryingId(null));
                                }}
                                className="pressable inline-flex h-6 items-center gap-1 rounded-md border border-rose-500/35 bg-[var(--surface-card)] px-2 text-[10.5px] font-medium text-rose-700 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-200"
                              >
                                <RotateCcw className="h-3 w-3" />
                                {selectedTask.retryLabel || '仅重试失败项'}
                              </button>
                            ) : selectedTask.status !== 'running' && selectedTask.status !== 'queued' ? (
                              <span className="text-[10px] opacity-75">
                                该历史记录无断点快照（新发起的任务均支持一键仅重试失败项）
                              </span>
                            ) : null}
                          </div>
                          {selectedTask.error ? (
                            <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed [overflow-wrap:anywhere]">
                              {selectedTask.error}
                            </p>
                          ) : null}
                          {errorLogs.length > 0 ? (
                            <ul className="mt-1.5 max-h-28 space-y-1 overflow-y-auto border-t border-rose-500/20 pt-1.5 font-mono text-[10.5px]">
                              {errorLogs.slice(-6).map(err => (
                                <li
                                  key={err.seq}
                                  className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                                >
                                  [{formatLogTime(err.ts)}] [{err.stage}] {err.message}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {/* Console Toolbar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/50 px-4 py-2 text-[11px]">
                      <div className="flex items-center gap-1">
                        {(
                          [
                            { id: 'all', label: `全部 (含 Debug · ${selectedLogs.length})` },
                            {
                              id: 'info',
                              label: `关键步骤 (${selectedLogs.filter(l => l.level !== 'debug').length})`
                            },
                            {
                              id: 'warn_error',
                              label: `仅警报/报错 (${selectedLogs.filter(l => l.level === 'warn' || l.level === 'error').length})`
                            }
                          ] as const
                        ).map(tab => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setLogFilter(tab.id)}
                            className={cn(
                              'rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors',
                              logFilter === tab.id
                                ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-subtle)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            )}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center gap-2">
                        <label className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                          <input
                            type="checkbox"
                            checked={autoScroll}
                            onChange={e => setAutoScroll(e.target.checked)}
                            className="h-3 w-3 rounded accent-[var(--brand)]"
                          />
                          自动滚底
                        </label>
                        <button
                          type="button"
                          onClick={() => void handleCopyLogs()}
                          className="pressable inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          {copied ? (
                            <Check className="h-3 w-3 text-emerald-500" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          复制日志
                        </button>
                      </div>
                    </div>

                    {/* Live Monospace Output Stream */}
                    <div
                      ref={logContainerRef}
                      className="flex-1 overflow-y-auto bg-slate-950/[0.03] px-3.5 py-2.5 font-mono text-[11px] leading-relaxed dark:bg-black/30"
                    >
                      {filteredLogs.length === 0 ? (
                        <div className="py-8 text-center text-[11px] text-[var(--text-muted)]">
                          {loadingDetail ? '正在加载日志…' : '暂无符合当前筛选条件的输出日志'}
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {filteredLogs.map((entry: BackgroundTaskLogEntry) => (
                            <div
                              key={entry.seq}
                              className={cn(
                                'rounded-lg px-2 py-1',
                                entry.level === 'error'
                                  ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                  : entry.level === 'warn'
                                    ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
                                    : entry.level === 'debug'
                                      ? 'text-[var(--text-muted)]'
                                      : 'text-[var(--text-primary)]'
                              )}
                            >
                              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                                <span className="shrink-0 select-none text-[10px] opacity-65">
                                  {formatLogTime(entry.ts)}
                                </span>
                                <span
                                  className={cn(
                                    'shrink-0 rounded px-1 py-0 text-[9.5px] font-semibold uppercase',
                                    entry.level === 'error'
                                      ? 'bg-rose-500/20 text-rose-700 dark:text-rose-200'
                                      : entry.level === 'warn'
                                        ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                                        : entry.level === 'debug'
                                          ? 'bg-slate-500/15 text-slate-600 dark:text-slate-400'
                                          : 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                                  )}
                                >
                                  {entry.level}
                                </span>
                                <span className="shrink-0 text-[10px] opacity-70">
                                  [{entry.stage}]
                                </span>
                                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                                  {entry.message}
                                </span>
                              </div>
                              {entry.detail ? (
                                <pre className="mt-1 whitespace-pre-wrap break-words border-l-2 border-current/20 pl-2 font-mono text-[10.5px] opacity-85 [overflow-wrap:anywhere]">
                                  {entry.detail}
                                </pre>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </aside>
        </div>,
            document.body
          )
        : null}
    </>
  );
}
