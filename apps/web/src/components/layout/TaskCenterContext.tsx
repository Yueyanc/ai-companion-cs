import type {
  BackgroundTaskDetail,
  BackgroundTaskLogEntry,
  BackgroundTaskSummary
} from '@companion/protocol';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { queryKeys } from '../../lib/query-client';

interface TaskCenterContextValue {
  enabled: boolean;
  tasks: BackgroundTaskSummary[];
  runningCount: number;
  failedCount: number;
  connected: boolean;
  open: boolean;
  selectedTaskId: string | null;
  selectedLogs: BackgroundTaskLogEntry[];
  loadingDetail: boolean;
  openTaskCenter: (taskId?: string) => void;
  closeTaskCenter: () => void;
  selectTask: (taskId: string | null) => void;
  refreshTasks: () => Promise<void>;
  refreshTaskDetail: (taskId: string) => Promise<void>;
  cancelTask: (taskId: string) => Promise<void>;
  retryTask: (taskId: string) => Promise<void>;
  clearFinished: () => Promise<void>;
}

const TaskCenterContext = createContext<TaskCenterContextValue | null>(null);

function upsertTask(
  prev: BackgroundTaskSummary[],
  incoming: BackgroundTaskSummary
): BackgroundTaskSummary[] {
  const idx = prev.findIndex(t => t.id === incoming.id);
  if (idx === -1) {
    return [incoming, ...prev].slice(0, 50);
  }
  const next = [...prev];
  next[idx] = incoming;
  return next;
}

function mergeLogs(
  existing: BackgroundTaskLogEntry[],
  incoming: BackgroundTaskLogEntry[]
): BackgroundTaskLogEntry[] {
  if (incoming.length === 0) return existing;
  const bySeq = new Map<number, BackgroundTaskLogEntry>();
  for (const item of existing) bySeq.set(item.seq, item);
  for (const item of incoming) bySeq.set(item.seq, item);
  const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return merged.length > 600 ? merged.slice(merged.length - 600) : merged;
}

export function TaskCenterProvider({
  enabled,
  children
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const [tasks, setTasks] = useState<BackgroundTaskSummary[]>([]);
  const [connected, setConnected] = useState(false);
  const [open, setOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [logsByTaskId, setLogsByTaskId] = useState<Record<string, BackgroundTaskLogEntry[]>>({});
  const [loadingDetail, setLoadingDetail] = useState(false);

  const prevStatusByIdRef = useRef<Map<string, BackgroundTaskSummary['status']>>(new Map());
  const openRef = useRef(open);
  openRef.current = open;
  const selectedIdRef = useRef(selectedTaskId);
  selectedIdRef.current = selectedTaskId;

  const invalidateRelatedQueries = useCallback(
    (kind: BackgroundTaskSummary['kind']) => {
      void qc.invalidateQueries({ queryKey: queryKeys.overview });
      if (kind === 'qa_ingest' || kind === 'feishu_chat_backfill' || kind === 'feishu_chat_sync') {
        void qc.invalidateQueries({ queryKey: ['qa'] });
        void qc.invalidateQueries({ queryKey: queryKeys.qaEvents });
        void qc.invalidateQueries({ queryKey: queryKeys.qaBackfillStatus });
      }
      if (
        kind === 'feishu_doc_sync' ||
        kind === 'doc_reclassify' ||
        kind === 'docs_reembed' ||
        kind === 'doc_manual_ingest'
      ) {
        void qc.invalidateQueries({ queryKey: queryKeys.docs });
        void qc.invalidateQueries({ queryKey: queryKeys.folders });
        void qc.invalidateQueries({ queryKey: queryKeys.tags });
        void qc.invalidateQueries({ queryKey: queryKeys.feishuBulkSync });
        void qc.invalidateQueries({ queryKey: queryKeys.docReclassify });
      }
    },
    [qc]
  );

  const refreshTaskDetail = useCallback(async (taskId: string) => {
    setLoadingDetail(true);
    try {
      const detail: BackgroundTaskDetail = await companionApi.getBackgroundTaskDetail(taskId);
      setTasks(prev => upsertTask(prev, detail));
      setLogsByTaskId(prev => ({
        ...prev,
        [taskId]: mergeLogs(prev[taskId] ?? [], detail.logs)
      }));
    } catch {
      // Ignore if task was already cleared
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const refreshTasks = useCallback(async () => {
    if (!enabled) return;
    try {
      const res = await companionApi.listBackgroundTasks();
      setTasks(res.tasks);
      for (const t of res.tasks) {
        prevStatusByIdRef.current.set(t.id, t.status);
      }
    } catch {
      // Ignore transient poll errors
    }
  }, [enabled]);

  const openTaskCenter = useCallback(
    (taskId?: string) => {
      setOpen(true);
      void refreshTasks();
      if (taskId) {
        setSelectedTaskId(taskId);
        void refreshTaskDetail(taskId);
      }
    },
    [refreshTaskDetail, refreshTasks]
  );

  const closeTaskCenter = useCallback(() => {
    setOpen(false);
  }, []);

  const selectTask = useCallback(
    (taskId: string | null) => {
      setSelectedTaskId(taskId);
      if (taskId) {
        void refreshTaskDetail(taskId);
      }
    },
    [refreshTaskDetail]
  );

  const handleTaskUpdate = useCallback(
    (incoming: BackgroundTaskSummary) => {
      const prevStatus = prevStatusByIdRef.current.get(incoming.id);
      prevStatusByIdRef.current.set(incoming.id, incoming.status);
      setTasks(prev => upsertTask(prev, incoming));

      const wasRunning = prevStatus === 'running' || prevStatus === 'queued';
      const nowTerminal =
        incoming.status === 'completed' ||
        incoming.status === 'failed' ||
        incoming.status === 'cancelled';

      if (wasRunning && nowTerminal) {
        invalidateRelatedQueries(incoming.kind);
        // Show completion toast if Task Center isn't already displaying this exact task
        const viewingThisTask = openRef.current && selectedIdRef.current === incoming.id;
        if (!viewingThisTask) {
          if (incoming.status === 'completed') {
            toast.success(`${incoming.title} 已完成`, {
              description: incoming.summary || undefined,
              action: {
                label: '查看日志',
                onClick: () => openTaskCenter(incoming.id)
              }
            });
          } else if (incoming.status === 'failed') {
            toast.error(`${incoming.title} 失败`, {
              description: incoming.error || incoming.summary || undefined,
              action: {
                label: '查看报错',
                onClick: () => openTaskCenter(incoming.id)
              }
            });
          } else {
            toast.warning(`${incoming.title} 已中止`, {
              description: incoming.summary || undefined
            });
          }
        }
      }
    },
    [invalidateRelatedQueries, openTaskCenter]
  );

  // Connect live SSE stream for real-time task progress & debug logs
  useEffect(() => {
    if (!enabled) {
      setTasks([]);
      setConnected(false);
      return;
    }

    let closed = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    // Immediately hydrate via REST so page refresh shows persisted tasks without waiting on SSE
    void refreshTasks();

    const connect = () => {
      if (closed) return;
      try {
        es = new EventSource('/api/tasks/stream', { withCredentials: true });
      } catch {
        setConnected(false);
        return;
      }

      es.onopen = () => {
        if (!closed) setConnected(true);
      };

      es.addEventListener('snapshot', e => {
        if (closed) return;
        try {
          const data = JSON.parse((e as MessageEvent).data) as {
            tasks: BackgroundTaskSummary[];
          };
          setTasks(data.tasks);
          for (const t of data.tasks) {
            prevStatusByIdRef.current.set(t.id, t.status);
          }
          setConnected(true);
        } catch {
          // ignore malformed payload
        }
      });

      es.addEventListener('task', e => {
        if (closed) return;
        try {
          const data = JSON.parse((e as MessageEvent).data) as {
            task: BackgroundTaskSummary;
          };
          if (data.task) handleTaskUpdate(data.task);
        } catch {
          // ignore
        }
      });

      es.addEventListener('log', e => {
        if (closed) return;
        try {
          const data = JSON.parse((e as MessageEvent).data) as {
            taskId: string;
            entry: BackgroundTaskLogEntry;
          };
          if (data.taskId && data.entry) {
            setLogsByTaskId(prev => ({
              ...prev,
              [data.taskId]: mergeLogs(prev[data.taskId] ?? [], [data.entry])
            }));
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('cleared', e => {
        if (closed) return;
        try {
          const data = JSON.parse((e as MessageEvent).data) as { removedIds: string[] };
          const removed = new Set(data.removedIds ?? []);
          setTasks(prev => prev.filter(t => !removed.has(t.id)));
          setLogsByTaskId(prev => {
            const next = { ...prev };
            for (const id of removed) delete next[id];
            return next;
          });
          if (selectedIdRef.current && removed.has(selectedIdRef.current)) {
            setSelectedTaskId(null);
          }
        } catch {
          // ignore
        }
      });

      es.onerror = () => {
        if (closed) return;
        setConnected(false);
        es?.close();
        es = null;
        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            void refreshTasks();
            connect();
          }, 3000);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      setConnected(false);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [enabled, handleTaskUpdate, refreshTasks]);

  // Auto-select the newest running/available task when drawer opens
  useEffect(() => {
    if (!open || tasks.length === 0) return;
    if (selectedTaskId && tasks.some(t => t.id === selectedTaskId)) return;
    const active = tasks.find(t => t.status === 'running' || t.status === 'queued') ?? tasks[0]!;
    setSelectedTaskId(active.id);
    void refreshTaskDetail(active.id);
  }, [open, tasks, selectedTaskId, refreshTaskDetail]);

  const cancelTask = useCallback(async (taskId: string) => {
    try {
      const updated = await companionApi.cancelBackgroundTask(taskId);
      setTasks(prev => upsertTask(prev, updated));
      toast.info('已发送中止指令');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '中止任务失败');
    }
  }, []);

  const retryTask = useCallback(
    async (taskId: string) => {
      try {
        const nextTask = await companionApi.retryBackgroundTask(taskId);
        setTasks(prev => upsertTask(prev, nextTask));
        setSelectedTaskId(nextTask.id);
        void refreshTaskDetail(nextTask.id);
        toast.info(`已启动局部补跑「${nextTask.title}」，将自动跳过已完成项`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '启动重试失败');
      }
    },
    [refreshTaskDetail]
  );

  const clearFinished = useCallback(async () => {
    try {
      const res = await companionApi.clearFinishedBackgroundTasks();
      if (res.removedCount > 0) {
        toast.success(`已清理 ${res.removedCount} 条已结束任务记录`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '清理失败');
    }
  }, []);

  const runningCount = useMemo(
    () => tasks.filter(t => t.status === 'running' || t.status === 'queued').length,
    [tasks]
  );
  const failedCount = useMemo(
    () => tasks.filter(t => t.status === 'failed').length,
    [tasks]
  );
  const selectedLogs = selectedTaskId ? (logsByTaskId[selectedTaskId] ?? []) : [];

  const value = useMemo<TaskCenterContextValue>(
    () => ({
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
      refreshTasks,
      refreshTaskDetail,
      cancelTask,
      retryTask,
      clearFinished
    }),
    [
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
      refreshTasks,
      refreshTaskDetail,
      cancelTask,
      retryTask,
      clearFinished
    ]
  );

  return <TaskCenterContext.Provider value={value}>{children}</TaskCenterContext.Provider>;
}

export function useTaskCenter(): TaskCenterContextValue {
  const ctx = useContext(TaskCenterContext);
  if (!ctx) {
    return {
      enabled: false,
      tasks: [],
      runningCount: 0,
      failedCount: 0,
      connected: false,
      open: false,
      selectedTaskId: null,
      selectedLogs: [],
      loadingDetail: false,
      openTaskCenter: () => {},
      closeTaskCenter: () => {},
      selectTask: () => {},
      refreshTasks: async () => {},
      refreshTaskDetail: async () => {},
      cancelTask: async () => {},
      retryTask: async () => {},
      clearFinished: async () => {}
    };
  }
  return ctx;
}
