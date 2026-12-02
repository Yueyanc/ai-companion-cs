import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  QaAutopilotConfig,
  QaCurationAction,
  QaCurationEvent,
  QaEntry,
  QaStatus,
  UpdateQaAutopilotConfigInput
} from '@companion/protocol';
import {
  AlertTriangle,
  Archive,
  BellRing,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  MessageSquareQuote,
  MessageSquareText,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Users,
  X
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { ConfirmDialog } from '../../components/ui/alert-dialog';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { queryKeys } from '../../lib/query-client';
import { cn } from '../../lib/utils';
import {
  AutopilotSettingsDialog,
  FeishuChatBackfillDialog,
  FeishuGroupsDialog,
  HoverTip,
  QaEditorDialog,
  QaEvidenceDialog,
  TranscriptIngestDialog,
  buildFeishuChatAppLink,
  formatDateTimeFull,
  formatFactDate,
  formatRelativeTime
} from './QaAutopilotDialogs';

type WorkspaceTab = 'approved' | 'events' | 'draft' | 'archived';
type QuickFacet = 'all' | 'auto' | 'high_risk' | 'temporary';

const DEFAULT_CONFIG: QaAutopilotConfig = {
  enabled: true,
  mode: 'full_auto',
  autoLearnFromHumanReplies: true,
  autoSyncFeishuChats: true,
  autoExpireEnabled: true,
  autoReconcileDocConflicts: true,
  notifyFeishuOnHighRisk: true,
  notifyFeishuOnAllAuto: false,
  minConfidence: 0.72
};

function formatExpiryRemaining(iso: string | null | undefined): {
  label: string;
  expired: boolean;
} | null {
  if (!iso) return null;
  const diffMs = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diffMs)) return null;
  if (diffMs <= 0) return { label: '已到期', expired: true };
  const hours = Math.ceil(diffMs / 3_600_000);
  if (hours < 24) return { label: `剩${hours}h`, expired: false };
  return { label: `剩${Math.ceil(hours / 24)}天`, expired: false };
}

const ACTION_META: Record<
  QaCurationAction,
  { label: string; pillClass: string; dotClass: string }
> = {
  add: {
    label: '新增',
    pillClass: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    dotClass: 'bg-emerald-500'
  },
  update: {
    label: '合并',
    pillClass: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
    dotClass: 'bg-blue-500'
  },
  supersede: {
    label: '覆盖',
    pillClass: 'bg-violet-500/12 text-violet-700 dark:text-violet-300',
    dotClass: 'bg-violet-500'
  },
  auto_expire: {
    label: '到期',
    pillClass: 'bg-stone-500/12 text-stone-600 dark:text-stone-300',
    dotClass: 'bg-stone-400'
  },
  doc_conflict_archive: {
    label: '冲突归档',
    pillClass: 'bg-amber-500/14 text-amber-700 dark:text-amber-300',
    dotClass: 'bg-amber-500'
  },
  rollback: {
    label: '回滚',
    pillClass: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
    dotClass: 'bg-rose-500'
  }
};

export function QaReviewView() {
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('approved');
  const [searchQuery, setSearchQuery] = useState('');
  const [facet, setFacet] = useState<QuickFacet>('all');
  const [selectedScope, setSelectedScope] = useState<string>('all');

  // Action states
  const [patrolling, setPatrolling] = useState(false);
  const [syncingSourceId, setSyncingSourceId] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [expandedEventIds, setExpandedEventIds] = useState<Record<string, boolean>>({});
  const [dismissedBackfillTs, setDismissedBackfillTs] = useState<string | null>(null);

  // Dialog states
  const [ingestOpen, setIngestOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingQa, setEditingQa] = useState<QaEntry | null>(null);
  const [evidenceQa, setEvidenceQa] = useState<QaEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<QaEntry | null>(null);
  const [unbindSourceTarget, setUnbindSourceTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [backfillTarget, setBackfillTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const prevBackfillRunningRef = useRef(false);

  // Queries
  const { data: autopilotData } = useQuery({
    queryKey: queryKeys.qaAutopilot,
    queryFn: () => companionApi.getQaAutopilot()
  });

  const { data: backfillStatus, refetch: refetchBackfill } = useQuery({
    queryKey: queryKeys.qaBackfillStatus,
    queryFn: () => companionApi.getFeishuChatBackfillStatus(),
    refetchInterval: query => (query.state.data?.running ? 1500 : false)
  });

  useEffect(() => {
    const isRunning = Boolean(backfillStatus?.running);
    if (prevBackfillRunningRef.current && !isRunning && backfillStatus) {
      setDismissedBackfillTs(null);
      void Promise.all([
        qc.invalidateQueries({ queryKey: ['qa'] }),
        qc.invalidateQueries({ queryKey: queryKeys.sources }),
        qc.invalidateQueries({ queryKey: queryKeys.overview })
      ]);
      if (backfillStatus.phase === 'completed') {
        toast.success(`「${backfillStatus.sourceName}」回溯完成：${backfillStatus.summary}`);
      } else if (backfillStatus.phase === 'failed') {
        toast.error(backfillStatus.lastError || '历史回溯失败');
      } else if (backfillStatus.phase === 'cancelled') {
        toast.info('历史回溯已停止');
      }
    }
    prevBackfillRunningRef.current = isRunning;
  }, [backfillStatus, qc]);

  const config = autopilotData?.config ?? DEFAULT_CONFIG;
  const stats = autopilotData?.stats ?? {
    approvedCount: 0,
    draftCount: 0,
    archivedCount: 0,
    autoManagedCount: 0,
    temporaryCount: 0,
    highRiskCount: 0,
    recentAutoActions7d: 0,
    totalEventsCount: 0
  };

  const listStatus: QaStatus | undefined = activeTab === 'events' ? undefined : activeTab;

  const { data: items = [], isLoading: itemsLoading } = useQuery({
    queryKey: queryKeys.qa(listStatus),
    queryFn: () => companionApi.listQa(listStatus),
    enabled: activeTab !== 'events'
  });

  const { data: events = [], isLoading: eventsLoading } = useQuery({
    queryKey: queryKeys.qaEvents,
    queryFn: () => companionApi.listQaEvents(80),
    enabled: activeTab === 'events'
  });

  const { data: sources = [] } = useQuery({
    queryKey: queryKeys.sources,
    queryFn: () => companionApi.listSources()
  });

  const feishuChatSources = useMemo(
    () => sources.filter(s => s.sourceType === 'feishu_chat'),
    [sources]
  );

  const enabledChatCount = useMemo(
    () => feishuChatSources.filter(s => s.enabled).length,
    [feishuChatSources]
  );

  const availableScopes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      counts.set(item.scopeTag, (counts.get(item.scopeTag) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter(item => {
      if (selectedScope !== 'all' && item.scopeTag !== selectedScope) return false;
      if (facet === 'auto' && !item.autoManaged) return false;
      if (facet === 'high_risk' && item.riskLevel !== 'high') return false;
      if (facet === 'temporary' && !item.expiresAt) return false;
      if (!q) return true;
      return (
        item.question.toLowerCase().includes(q) ||
        item.answer.toLowerCase().includes(q) ||
        item.scopeTag.toLowerCase().includes(q) ||
        item.sourceLabel.toLowerCase().includes(q) ||
        item.altQuestions.some(a => a.toLowerCase().includes(q))
      );
    });
  }, [items, searchQuery, facet, selectedScope]);

  async function refreshAll() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['qa'] }),
      qc.invalidateQueries({ queryKey: queryKeys.sources }),
      qc.invalidateQueries({ queryKey: queryKeys.overview })
    ]);
  }

  async function handleUpdateConfig(patch: UpdateQaAutopilotConfigInput) {
    try {
      await companionApi.updateQaAutopilot(patch);
      await qc.invalidateQueries({ queryKey: queryKeys.qaAutopilot });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新失败');
    }
  }

  async function handlePatrolNow() {
    setPatrolling(true);
    try {
      const result = await companionApi.syncQaFeishuChatsNow();
      await refreshAll();
      toast.success(result.summary);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '巡检失败');
    } finally {
      setPatrolling(false);
    }
  }

  async function handleSyncSingleChat(sourceId: string, name: string) {
    setSyncingSourceId(sourceId);
    try {
      const res = await companionApi.syncSource(sourceId);
      await refreshAll();
      if (res.result.error) {
        toast.error(res.result.error);
      } else if (res.result.curation) {
        toast.success(`「${name}」：${res.result.curation.summary}`);
      } else {
        toast.success(`「${name}」同步完成`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步失败');
    } finally {
      setSyncingSourceId(null);
    }
  }

  async function handleToggleChatSource(id: string, enabled: boolean) {
    try {
      await companionApi.updateSource(id, { enabled });
      await qc.invalidateQueries({ queryKey: queryKeys.sources });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换失败');
    }
  }

  async function handleRollbackEvent(ev: QaCurationEvent) {
    setRollingBackId(ev.id);
    try {
      await companionApi.rollbackQaEvent(ev.id);
      await refreshAll();
      toast.success('已回滚');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '回滚失败');
    } finally {
      setRollingBackId(null);
    }
  }

  async function handleSetStatus(id: string, status: QaStatus) {
    try {
      await companionApi.updateQa(id, { status });
      await refreshAll();
      toast.success(status === 'approved' ? '已上架' : '已归档');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    }
  }

  const showBackfillBanner =
    backfillStatus &&
    backfillStatus.phase !== 'idle' &&
    (backfillStatus.running || backfillStatus.finishedAt !== dismissedBackfillTs);

  return (
    <div className="mx-auto max-w-5xl space-y-3 pb-8">
      {/* ==================== SINGLE COMPACT COMMAND BAR ==================== */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2.5 shadow-[var(--shadow-xs)]">
        {/* Left: Primary Tabs + Quiet Live Status Dot */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-xl bg-[var(--surface-canvas)] p-1">
            {(
              [
                { id: 'approved' as const, label: '已生效', count: stats.approvedCount },
                { id: 'events' as const, label: 'AI 动态', count: stats.totalEventsCount },
                {
                  id: 'draft' as const,
                  label: '待确认',
                  count: stats.draftCount,
                  amber: stats.draftCount > 0
                },
                { id: 'archived' as const, label: '已归档', count: stats.archivedCount }
              ] as const
            ).map(tab => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'pressable inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium',
                    active
                      ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[10px] tabular-nums leading-none',
                      'amber' in tab && tab.amber
                        ? 'bg-amber-500 text-white font-semibold'
                        : active
                          ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                          : 'text-[var(--text-muted)]'
                    )}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <HoverTip
            align="left"
            content={
              <div className="space-y-1">
                <div className="font-semibold text-[var(--text-primary)]">
                  {config.enabled
                    ? config.mode === 'full_auto'
                      ? 'AI 全自动托管中'
                      : 'AI 高敏守门托管中'
                    : 'AI 自动托管已暂停'}
                </div>
                <div>
                  AI 自动维护 {stats.autoManagedCount} 条 · 近 7 天动作 {stats.recentAutoActions7d} 次
                </div>
                <div>
                  监听群 {enabledChatCount} 个 · 人工偷师
                  {config.autoLearnFromHumanReplies ? '开启' : '关闭'}
                </div>
              </div>
            }
          >
            <span className="inline-flex cursor-default items-center gap-1.5 rounded-full bg-[var(--surface-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)]">
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  config.enabled ? 'bg-emerald-500' : 'bg-stone-400'
                )}
              />
              {config.enabled
                ? config.mode === 'full_auto'
                  ? '全自动'
                  : '高敏守门'
                : '已暂停'}
            </span>
          </HoverTip>
        </div>

        {/* Right: Secondary features cleanly opened via dialogs */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="soft" size="sm" onClick={() => setIngestOpen(true)}>
            <Sparkles className="h-3.5 w-3.5" />
            投喂记录
          </Button>

          <Button variant="secondary" size="sm" onClick={() => setGroupsOpen(true)}>
            <Users className="h-3.5 w-3.5" />
            <span>监听群</span>
            {enabledChatCount > 0 ? (
              <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-emerald-700 dark:text-emerald-300 tabular-nums">
                {enabledChatCount}
              </span>
            ) : null}
          </Button>

          <HoverTip align="right" content="立即巡检已绑定的飞书群与到期条目">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              disabled={patrolling}
              aria-label="立即巡检"
              onClick={() => void handlePatrolNow()}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', patrolling && 'animate-spin')} />
            </Button>
          </HoverTip>

          <HoverTip align="right" content="AI 托管策略与自动学习开关">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label="托管设置"
              onClick={() => setSettingsOpen(true)}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </Button>
          </HoverTip>

          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setEditingQa(null);
              setEditorOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            新建
          </Button>
        </div>
      </div>

      {/* ==================== TRANSIENT BACKFILL STRIP (ONLY WHEN ACTIVE) ==================== */}
      {showBackfillBanner && backfillStatus ? (
        <div
          className={cn(
            'rounded-2xl border px-3.5 py-2.5 text-xs space-y-1.5',
            backfillStatus.running
              ? 'border-[var(--brand-border)] bg-[var(--brand-soft)]'
              : backfillStatus.phase === 'failed'
                ? 'border-rose-500/25 bg-rose-500/[0.06]'
                : 'border-emerald-500/25 bg-emerald-500/[0.06]'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2 font-medium text-[var(--text-primary)]">
              {backfillStatus.running ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--brand)]" />
              ) : backfillStatus.phase === 'failed' ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              )}
              <span className="truncate">{backfillStatus.sourceName}</span>
              <span className="truncate font-normal text-[var(--text-secondary)]">
                {backfillStatus.summary}
              </span>
            </span>

            {backfillStatus.running ? (
              <button
                type="button"
                onClick={() => {
                  void companionApi.cancelFeishuChatBackfill().then(() => refetchBackfill());
                }}
                className="pressable inline-flex shrink-0 items-center gap-1 rounded-md bg-rose-500/12 px-2 py-0.5 text-[11px] font-medium text-rose-600 dark:text-rose-400"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                停止
              </button>
            ) : (
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => setDismissedBackfillTs(backfillStatus.finishedAt)}
                className="shrink-0 rounded-md p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {backfillStatus.running ? (
            <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--surface-card)]/70">
              <div
                className="h-full rounded-full bg-[var(--brand)] transition-[width] duration-300"
                style={{
                  width:
                    backfillStatus.phase === 'curating' && backfillStatus.totalBatches > 0
                      ? `${Math.max(8, Math.round((backfillStatus.processedBatches / backfillStatus.totalBatches) * 100))}%`
                      : '30%'
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ==================== COMPACT SEARCH & FILTER ROW ==================== */}
      {activeTab !== 'events' ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="搜索问题、回复或标签…"
              className="h-8 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] pl-8.5 pr-3 text-xs focus:border-[var(--brand)] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['all', '全部'],
                ['auto', 'AI 自动'],
                ['high_risk', '高敏'],
                ['temporary', '限时']
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFacet(key)}
                className={cn(
                  'pressable rounded-lg px-2.5 py-1 text-[11px] font-medium',
                  facet === key
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-card)]'
                )}
              >
                {label}
              </button>
            ))}

            {availableScopes.length > 1 ? (
              <>
                <span className="mx-1 h-3.5 w-px bg-[var(--border-strong)]" />
                {availableScopes.slice(0, 6).map(([tag, count]) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSelectedScope(tag === selectedScope ? 'all' : tag)}
                    className={cn(
                      'pressable rounded-lg px-2 py-1 text-[11px]',
                      selectedScope === tag
                        ? 'bg-[var(--text-primary)] text-[var(--surface-card)] font-medium'
                        : 'bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    {tag}
                    <span className="ml-1 opacity-60 tabular-nums">{count}</span>
                  </button>
                ))}
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* ==================== MAIN CONTENT ==================== */}
      {activeTab === 'events' ? (
        eventsLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-16 w-full rounded-2xl" />
            ))}
          </div>
        ) : events.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-card)] py-14 text-center space-y-2.5">
            <p className="text-xs text-[var(--text-muted)]">暂无 AI 自治动态</p>
            <div className="flex items-center justify-center gap-2">
              <Button variant="soft" size="xs" onClick={() => setIngestOpen(true)}>
                <Sparkles className="h-3 w-3" />
                投喂记录
              </Button>
              <Button variant="secondary" size="xs" onClick={() => setGroupsOpen(true)}>
                <Users className="h-3 w-3" />
                绑定飞书群
              </Button>
            </div>
          </div>
        ) : (
          <div className="relative space-y-2 pl-5 before:absolute before:bottom-3 before:left-[9px] before:top-3 before:w-px before:bg-[var(--border-strong)]">
            {events.map(ev => {
              const meta = ACTION_META[ev.action];
              const canRollback = ev.action !== 'rollback' && !ev.rolledBackAt;
              const hasDiff = Boolean(ev.beforeSnapshot || ev.afterSnapshot);
              const isExpanded = Boolean(expandedEventIds[ev.id]);

              return (
                <article
                  key={ev.id}
                  className={cn(
                    'relative rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-4 py-3 shadow-[var(--shadow-xs)]',
                    ev.rolledBackAt && 'opacity-70'
                  )}
                >
                  <span
                    className={cn(
                      'absolute -left-[16px] top-4 h-2.5 w-2.5 rounded-full ring-4 ring-[var(--surface-canvas)]',
                      ev.rolledBackAt ? 'bg-stone-400' : meta.dotClass
                    )}
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <span
                        className={cn(
                          'rounded-md px-1.5 py-0.5 text-[10px] font-semibold',
                          meta.pillClass
                        )}
                      >
                        {meta.label}
                      </span>
                      <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                        {ev.summary}
                      </span>
                      {ev.reason ? (
                        <HoverTip align="left" content={ev.reason}>
                          <Info className="h-3.5 w-3.5 cursor-help text-[var(--text-muted)] hover:text-[var(--text-primary)]" />
                        </HoverTip>
                      ) : null}
                      {ev.notifiedFeishu ? (
                        <HoverTip content="已同步播报到飞书运维群">
                          <BellRing className="h-3 w-3 text-sky-500" />
                        </HoverTip>
                      ) : null}
                      <span className="text-[11px] text-[var(--text-muted)]">
                        · {ev.sourceLabel} · {formatRelativeTime(ev.createdAt)}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {hasDiff ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() =>
                            setExpandedEventIds(prev => ({ ...prev, [ev.id]: !isExpanded }))
                          }
                        >
                          {isExpanded ? '收起' : '对照'}
                        </Button>
                      ) : null}
                      {canRollback ? (
                        <Button
                          variant="danger-soft"
                          size="xs"
                          disabled={rollingBackId === ev.id}
                          onClick={() => void handleRollbackEvent(ev)}
                        >
                          {rollingBackId === ev.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3 w-3" />
                          )}
                          回滚
                        </Button>
                      ) : ev.rolledBackAt ? (
                        <span className="text-[10px] text-[var(--text-muted)]">已回滚</span>
                      ) : null}
                    </div>
                  </div>

                  {hasDiff && isExpanded ? (
                    <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {ev.beforeSnapshot ? (
                        <div className="rounded-xl border border-rose-500/15 bg-rose-500/[0.04] p-2.5 space-y-1">
                          <div className="text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                            旧版本
                          </div>
                          <div className="text-xs font-medium">{ev.beforeSnapshot.question}</div>
                          <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-[var(--text-secondary)]">
                            {ev.beforeSnapshot.answer}
                          </p>
                        </div>
                      ) : null}
                      {ev.afterSnapshot ? (
                        <div
                          className={cn(
                            'rounded-xl border border-emerald-500/20 bg-emerald-500/[0.045] p-2.5 space-y-1',
                            !ev.beforeSnapshot && 'sm:col-span-2'
                          )}
                        >
                          <div className="flex items-center justify-between gap-2 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            <span>新版本</span>
                            {ev.afterSnapshot.sourceOccurredAt ? (
                              <span className="font-normal tabular-nums text-[var(--text-muted)]">
                                信息时间 {formatDateTimeFull(ev.afterSnapshot.sourceOccurredAt)}
                              </span>
                            ) : null}
                          </div>
                          <div className="text-xs font-medium">{ev.afterSnapshot.question}</div>
                          <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-[var(--text-secondary)]">
                            {ev.afterSnapshot.answer}
                          </p>
                          {ev.afterSnapshot.sourceEvidence && ev.afterSnapshot.sourceEvidence.length > 0 ? (
                            <div className="mt-2 border-t border-emerald-500/15 pt-1.5 space-y-1">
                              <div className="text-[10px] font-medium text-[var(--text-muted)]">
                                原始出处（{ev.afterSnapshot.sourceEvidence.length} 条）
                              </div>
                              {ev.afterSnapshot.sourceEvidence.slice(0, 3).map((src, sIdx) => (
                                <div
                                  key={`${src.messageId || sIdx}-${sIdx}`}
                                  className="rounded-lg bg-[var(--surface-card)]/80 px-2 py-1 text-[10.5px] text-[var(--text-secondary)]"
                                >
                                  <span className="font-medium text-[var(--text-primary)]">
                                    {src.senderName || '群成员'}
                                  </span>
                                  {src.sentAt ? (
                                    <span className="ml-1.5 tabular-nums text-[var(--text-muted)]">
                                      {formatDateTimeFull(src.sentAt)}
                                    </span>
                                  ) : null}
                                  <span className="ml-1.5">
                                    {src.content
                                      .replace(/!\[[^\]]*\]\(img_[A-Za-z0-9_-]+\)/g, '[图片]')
                                      .replace(/<(?:image|video|media)\b[^>]*\/?>/gi, '[媒体]')}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )
      ) : itemsLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-2xl" />
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-card)] py-14 text-center space-y-3">
          <MessageSquareText className="mx-auto h-6 w-6 text-[var(--text-muted)]" />
          <p className="text-xs text-[var(--text-muted)]">
            {searchQuery || facet !== 'all' || selectedScope !== 'all'
              ? '没有匹配的 Q&A'
              : activeTab === 'approved'
                ? '还没有生效 Q&A'
                : activeTab === 'draft'
                  ? '暂无待确认条目'
                  : '暂无归档条目'}
          </p>
          {activeTab === 'approved' && !searchQuery && facet === 'all' ? (
            <div className="flex items-center justify-center gap-2">
              <Button variant="soft" size="xs" onClick={() => setIngestOpen(true)}>
                <Sparkles className="h-3 w-3" />
                投喂记录
              </Button>
              <Button variant="secondary" size="xs" onClick={() => setGroupsOpen(true)}>
                <Users className="h-3 w-3" />
                绑定飞书群
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2">
          {filteredItems.map(item => {
            const expiry = formatExpiryRemaining(item.expiresAt);
            const hasTipDetails = Boolean(item.curatedReason || item.sanitizationNotes);
            const accentClass =
              item.riskLevel === 'high'
                ? 'before:bg-rose-500/75'
                : item.expiresAt
                  ? 'before:bg-amber-500/80'
                  : 'before:bg-transparent';

            return (
              <article
                key={item.id}
                className={cn(
                  'group relative rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-4 py-3.5 shadow-[var(--shadow-xs)] transition-colors hover:border-[var(--border-strong)] before:absolute before:bottom-3 before:left-0 before:top-3 before:w-[2.5px] before:rounded-r-full',
                  accentClass
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md bg-[var(--brand-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--brand)]">
                        {item.scopeTag}
                      </span>

                      <h3 className="text-[13.5px] font-semibold leading-snug text-[var(--text-primary)]">
                        {item.question}
                      </h3>

                      {item.riskLevel === 'high' ? (
                        <span className="rounded-md bg-rose-500/12 px-1.5 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-400">
                          高敏
                        </span>
                      ) : null}

                      {expiry ? (
                        <HoverTip
                          align="left"
                          content={
                            <div className="space-y-0.5 tabular-nums">
                              <div>有效期至：{formatDateTimeFull(item.expiresAt)}</div>
                              {item.sourceOccurredAt ? (
                                <div>信息时间：{formatDateTimeFull(item.sourceOccurredAt)}</div>
                              ) : null}
                            </div>
                          }
                        >
                          <span
                            className={cn(
                              'inline-flex cursor-help items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-medium',
                              expiry.expired
                                ? 'bg-stone-500/14 text-stone-600 dark:text-stone-300'
                                : 'bg-amber-500/14 text-amber-700 dark:text-amber-300'
                            )}
                          >
                            <Clock className="h-2.5 w-2.5" />
                            {expiry.label}
                          </span>
                        </HoverTip>
                      ) : null}
                    </div>

                    <p className="whitespace-pre-wrap text-[12.5px] leading-[1.7] text-[var(--text-secondary)]">
                      {item.answer}
                    </p>

                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-[var(--text-muted)]">
                      {(() => {
                        const chatLink = buildFeishuChatAppLink(item.sourceFeishuRef);
                        if (chatLink) {
                          return (
                            <a
                              href={chatLink}
                              target="_blank"
                              rel="noreferrer"
                              title="在飞书客户端一键打开该群聊"
                              className="inline-flex items-center gap-1 transition-colors hover:text-[var(--brand)]"
                            >
                              <span>{item.sourceLabel}</span>
                              <ExternalLink className="h-2.5 w-2.5 opacity-70" />
                            </a>
                          );
                        }
                        return <span>{item.sourceLabel}</span>;
                      })()}
                      <span>·</span>
                      <HoverTip
                        align="left"
                        content={
                          <div className="space-y-0.5 tabular-nums">
                            {item.sourceOccurredAt ? (
                              <div>信息发生：{formatDateTimeFull(item.sourceOccurredAt)}</div>
                            ) : null}
                            <div>入库更新：{formatDateTimeFull(item.updatedAt)}</div>
                          </div>
                        }
                      >
                        <span className="cursor-help tabular-nums">
                          {item.sourceOccurredAt
                            ? `信息 ${formatFactDate(item.sourceOccurredAt)}`
                            : formatRelativeTime(item.updatedAt)}
                        </span>
                      </HoverTip>

                      {item.sourceEvidence.length > 0 || item.autoManaged ? (
                        <button
                          type="button"
                          onClick={() => setEvidenceQa(item)}
                          className={cn(
                            'pressable inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                            item.sourceEvidence.length > 0
                              ? 'bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand)]'
                              : 'bg-[var(--surface-subtle)]/70 text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          )}
                        >
                          <MessageSquareQuote className="h-2.5 w-2.5" />
                          {item.sourceEvidence.length > 0
                            ? `出处 ${item.sourceEvidence.length}条`
                            : '出处'}
                        </button>
                      ) : null}

                      {item.autoManaged ? (
                        <HoverTip
                          align="left"
                          content={
                            <div className="space-y-1">
                              <div>AI 自动维护 · 置信度 {Math.round(item.confidence * 100)}%</div>
                              {item.curatedReason ? <div>决策：{item.curatedReason}</div> : null}
                              {item.sanitizationNotes ? (
                                <div>脱敏：{item.sanitizationNotes}</div>
                              ) : null}
                            </div>
                          }
                        >
                          <span className="inline-flex cursor-help items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                            <Bot className="h-2.5 w-2.5" />
                            AI
                          </span>
                        </HoverTip>
                      ) : hasTipDetails ? (
                        <HoverTip
                          align="left"
                          content={
                            <div className="space-y-1">
                              {item.curatedReason ? <div>{item.curatedReason}</div> : null}
                              {item.sanitizationNotes ? (
                                <div>脱敏：{item.sanitizationNotes}</div>
                              ) : null}
                            </div>
                          }
                        >
                          <Info className="h-3 w-3 cursor-help hover:text-[var(--text-primary)]" />
                        </HoverTip>
                      ) : null}

                      {item.altQuestions.length > 0 ? (
                        <HoverTip
                          align="left"
                          content={
                            <div className="space-y-0.5">
                              <div className="font-medium text-[var(--text-primary)]">相似问法</div>
                              {item.altQuestions.map((alt, i) => (
                                <div key={`${alt}-${i}`}>· {alt}</div>
                              ))}
                            </div>
                          }
                        >
                          <span className="cursor-help rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] hover:text-[var(--text-primary)]">
                            相似问 {item.altQuestions.length}
                          </span>
                        </HoverTip>
                      ) : null}
                    </div>
                  </div>

                  {/* Quiet hover-revealed actions */}
                  <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity duration-150 group-hover:opacity-100">
                    <Button
                      variant="ghost"
                      size="icon"
                      title="编辑"
                      onClick={() => {
                        setEditingQa(item);
                        setEditorOpen(true);
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>

                    {item.status !== 'approved' ? (
                      <Button
                        variant="emerald"
                        size="xs"
                        onClick={() => void handleSetStatus(item.id, 'approved')}
                      >
                        <Check className="h-3 w-3" />
                        上架
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="icon"
                        title="归档下架"
                        onClick={() => void handleSetStatus(item.id, 'archived')}
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </Button>
                    )}

                    <Button
                      variant="ghost"
                      size="icon"
                      title="删除"
                      className="hover:text-rose-500"
                      onClick={() => setDeleteTarget(item)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* ==================== DIALOGS ==================== */}
      <TranscriptIngestDialog
        open={ingestOpen}
        onOpenChange={setIngestOpen}
        onDone={refreshAll}
        onViewEvents={() => setActiveTab('events')}
      />

      <FeishuGroupsDialog
        open={groupsOpen}
        onOpenChange={setGroupsOpen}
        boundSources={feishuChatSources}
        backfillStatus={backfillStatus}
        syncingSourceId={syncingSourceId}
        onSyncSingle={handleSyncSingleChat}
        onToggleSource={handleToggleChatSource}
        onRequestBackfill={src => {
          setGroupsOpen(false);
          setBackfillTarget(src);
        }}
        onRequestUnbind={src => setUnbindSourceTarget(src)}
        onCancelBackfill={async () => {
          await companionApi.cancelFeishuChatBackfill();
          await refetchBackfill();
        }}
        onBound={refreshAll}
        onBackfillStarted={async () => {
          setDismissedBackfillTs(null);
          await refetchBackfill();
        }}
      />

      <FeishuChatBackfillDialog
        open={Boolean(backfillTarget)}
        onOpenChange={open => {
          if (!open) setBackfillTarget(null);
        }}
        source={backfillTarget}
        onStarted={async () => {
          setDismissedBackfillTs(null);
          await refetchBackfill();
        }}
      />

      <QaEditorDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        editing={editingQa}
        onSaved={refreshAll}
      />

      <QaEvidenceDialog qa={evidenceQa} onClose={() => setEvidenceQa(null)} />

      <AutopilotSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        config={config}
        onUpdate={handleUpdateConfig}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={open => {
          if (!open) setDeleteTarget(null);
        }}
        title="删除这条 Q&A？"
        description={deleteTarget ? `将永久删除「${deleteTarget.question}」。` : ''}
        confirmLabel="删除"
        destructive
        onConfirm={async () => {
          if (!deleteTarget) return;
          await companionApi.deleteQa(deleteTarget.id);
          setDeleteTarget(null);
          await refreshAll();
          toast.success('已删除');
        }}
      />

      <ConfirmDialog
        open={Boolean(unbindSourceTarget)}
        onOpenChange={open => {
          if (!open) setUnbindSourceTarget(null);
        }}
        title="解除该群监听？"
        description={unbindSourceTarget ? `解绑「${unbindSourceTarget.name}」，已沉淀的 Q&A 会保留。` : ''}
        confirmLabel="解绑"
        destructive
        onConfirm={async () => {
          if (!unbindSourceTarget) return;
          await companionApi.deleteSource(unbindSourceTarget.id);
          setUnbindSourceTarget(null);
          await refreshAll();
          toast.success('已解绑');
        }}
      />
    </div>
  );
}
