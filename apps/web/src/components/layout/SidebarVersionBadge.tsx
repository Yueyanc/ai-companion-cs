import type { OpsActionRecord, VersionInfo } from '@companion/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  History,
  Info,
  Loader2,
  RefreshCw,
  Settings2
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { queryKeys } from '../../lib/query-client';
import { cn, formatShortDate } from '../../lib/utils';

interface SidebarVersionBadgeProps {
  collapsed: boolean;
}

function formatVersionTag(raw: string | undefined): string {
  if (!raw) return '--';
  const trimmed = raw.trim();
  if (!trimmed) return '--';
  if (trimmed === 'dev' || trimmed.startsWith('v')) return trimmed;
  return `v${trimmed}`;
}

export function SidebarVersionBadge({ collapsed }: SidebarVersionBadgeProps) {
  const qc = useQueryClient();
  const navigate = useNavigate();

  const { data: info, isLoading } = useQuery({
    queryKey: queryKeys.systemVersion,
    queryFn: () => companionApi.getSystemVersion(false),
    staleTime: 10 * 60_000,
    retry: false
  });

  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<{
    kind: 'upgrade' | 'rollback';
    version: string;
  } | null>(null);
  const [activeOp, setActiveOp] = useState<OpsActionRecord | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const initialVersionRef = useRef<string | null>(null);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);

  useEffect(() => {
    if (info && !initialVersionRef.current) {
      initialVersionRef.current = info.currentVersion;
    }
    if (
      info?.pendingAction &&
      (info.pendingAction.status === 'queued' || info.pendingAction.status === 'running')
    ) {
      setActiveOp(info.pendingAction);
    }
  }, [info]);

  // Poll health/version while an upgrade or rollback action is in progress
  useEffect(() => {
    if (!activeOp) return;
    let cancelled = false;

    const timer = window.setInterval(async () => {
      try {
        const latest = await companionApi.getSystemVersion(false);
        if (cancelled) return;
        setReconnecting(false);
        qc.setQueryData(queryKeys.systemVersion, latest);

        const stillPending =
          latest.pendingAction &&
          (latest.pendingAction.status === 'queued' || latest.pendingAction.status === 'running');
        if (stillPending) {
          setActiveOp(latest.pendingAction);
          return;
        }

        const matchedResult =
          latest.lastActionResult && latest.lastActionResult.id === activeOp.id
            ? latest.lastActionResult
            : null;
        const versionChanged =
          initialVersionRef.current && latest.currentVersion !== initialVersionRef.current;

        if (matchedResult || versionChanged || !latest.pendingAction) {
          setActiveOp(null);
          if (matchedResult?.status === 'failed') {
            toast.error(matchedResult.message || '版本切换失败，请查看容器日志');
          } else if (matchedResult?.status === 'rolled_back') {
            toast.warning(matchedResult.message || '新版本未通过健康检查，已自动回退到原版本');
          } else {
            toast.success(
              matchedResult?.message || `已成功切换至 ${latest.currentVersion}，即将刷新页面`
            );
            if (versionChanged) {
              window.setTimeout(() => window.location.reload(), 1200);
            }
          }
          void qc.invalidateQueries({ queryKey: queryKeys.overview });
        }
      } catch {
        if (!cancelled) setReconnecting(true);
      }
    }, 2500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeOp, qc]);

  // Recompute fixed portal anchor position whenever open / collapsed / rollbackOpen / viewport changes
  useEffect(() => {
    if (!open) return;

    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const popupWidth = rollbackOpen ? 320 : 280;
      const margin = 12;

      if (collapsed) {
        const left = Math.min(rect.right + 10, window.innerWidth - popupWidth - margin);
        const bottom = Math.max(margin, window.innerHeight - rect.bottom);
        setPos({ left: Math.max(margin, left), bottom });
      } else {
        const left = Math.min(rect.left, window.innerWidth - popupWidth - margin);
        const bottom = Math.max(margin, window.innerHeight - rect.top + 8);
        setPos({ left: Math.max(margin, left), bottom });
      }
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, collapsed, rollbackOpen]);

  // Outside click + Escape dismissal
  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
      setConfirmTarget(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setConfirmTarget(null);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  async function handleForceCheck() {
    setChecking(true);
    try {
      const fresh = await companionApi.getSystemVersion(true);
      qc.setQueryData(queryKeys.systemVersion, fresh);
      if (fresh.warning) {
        toast.warning(`检查更新受限：${fresh.warning}`);
      } else if (fresh.hasUpdate) {
        toast.success(`发现新版本 ${fresh.latestVersion}！`);
      } else {
        toast.info(`当前已是最新版本（${fresh.currentVersion}）`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '检查更新失败');
    } finally {
      setChecking(false);
    }
  }

  const upgradeMutation = useMutation({
    mutationFn: (targetVersion?: string) => companionApi.triggerSystemUpgrade(targetVersion),
    onSuccess: action => {
      setConfirmTarget(null);
      setActiveOp(action);
      toast.info(`正在升级至 ${action.targetVersion}，服务将短暂重启数秒…`);
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '无法触发远程升级');
    }
  });

  const rollbackMutation = useMutation({
    mutationFn: (targetVersion: string) =>
      companionApi.triggerSystemRollback({ targetVersion }),
    onSuccess: action => {
      setConfirmTarget(null);
      setActiveOp(action);
      toast.info(`正在安全回退至 ${action.targetVersion}…`);
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '无法触发版本回退');
    }
  });

  const versionLabel = formatVersionTag(info?.currentVersion);
  const latestLabel = formatVersionTag(info?.latestVersion);
  const hasUpdate = Boolean(info?.hasUpdate);
  const isReleaseBuild = info?.buildType === 'release';
  const canRemoteOperate = Boolean(isReleaseBuild && info?.remoteUpdaterEnabled);
  const busy = Boolean(activeOp) || upgradeMutation.isPending || rollbackMutation.isPending;

  const releaseUrl =
    info?.latestRelease?.htmlUrl ||
    (info?.githubRepo ? `https://github.com/${info.githubRepo}/releases` : '');

  const failedAction =
    !activeOp && info?.lastActionResult?.status === 'failed' ? info.lastActionResult : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          setOpen(prev => {
            if (prev) setConfirmTarget(null);
            return !prev;
          });
        }}
        title={
          hasUpdate
            ? `当前 ${versionLabel} · 发现新版本 ${latestLabel}（点击查看详情）`
            : `当前版本 ${versionLabel}（点击查看版本详情）`
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          'pressable relative inline-flex items-center justify-center rounded-lg border text-[11px] font-medium transition-colors focus:outline-none',
          collapsed ? 'w-full px-1 py-1.5' : 'min-w-0 flex-1 justify-between gap-1.5 px-2.5 py-1.5',
          hasUpdate
            ? 'border-amber-500/30 bg-amber-500/12 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'
            : open
              ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
              : 'border-[var(--border-subtle)] bg-[var(--surface-card)]/75 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
        )}
      >
        {collapsed ? (
          <>
            <span className="max-w-full truncate font-mono text-[10px] leading-none">
              {isLoading && !info ? '…' : versionLabel}
            </span>
            {hasUpdate ? (
              <span className="absolute -right-0.5 -top-0.5 flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-500" />
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  'h-1.5 w-1.5 shrink-0 rounded-full',
                  busy
                    ? 'bg-[var(--brand)] animate-pulse'
                    : hasUpdate
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
                )}
              />
              <span className="truncate font-mono text-[11.5px]">
                {isLoading && !info ? '检查中…' : versionLabel}
              </span>
            </span>

            {hasUpdate ? (
              <span className="relative inline-flex shrink-0 items-center gap-1 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-amber-500" />
                </span>
                更新
              </span>
            ) : (
              <span className="shrink-0 text-[10px] text-[var(--text-muted)]">已最新</span>
            )}
          </>
        )}
      </button>

      {open && pos
        ? createPortal(
            <div
              ref={popoverRef}
              role="dialog"
              aria-label="版本详情"
              style={{
                left: `${pos.left}px`,
                bottom: `${pos.bottom}px`,
                transformOrigin: 'bottom left'
              }}
              className={cn(
                'ui-popover fixed z-50 overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] shadow-[var(--shadow-md)] transition-[width] duration-150',
                rollbackOpen ? 'w-[320px]' : 'w-[280px]'
              )}
            >
              {/* Popup Header (Sub2API style) */}
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    当前版本
                  </span>
                  {info ? (
                    <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                      {isReleaseBuild ? 'Release' : '源码'}
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => void handleForceCheck()}
                  disabled={checking || isLoading}
                  title="检查更新"
                  className="pressable rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', checking && 'animate-spin')} />
                </button>
              </div>

              {/* Popup Body */}
              <div className="p-4">
                {isLoading && !info ? (
                  <div className="flex items-center justify-center py-6">
                    <Loader2 className="h-5 w-5 animate-spin text-[var(--brand)]" />
                  </div>
                ) : (
                  <>
                    {/* Centered Prominent Version Hero (signature Sub2API look) */}
                    <div className="mb-4 text-center">
                      <div className="inline-flex items-center gap-2">
                        <span className="font-mono text-2xl font-bold tracking-tight text-[var(--text-primary)]">
                          {versionLabel}
                        </span>
                        {!hasUpdate ? (
                          <span
                            title="已是最新版本"
                            className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          >
                            <Check className="h-3 w-3 stroke-[2.5]" />
                          </span>
                        ) : (
                          <span className="relative flex h-2.5 w-2.5">
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-500" />
                          </span>
                        )}
                      </div>

                      <p
                        className={cn(
                          'mt-1 text-xs',
                          hasUpdate
                            ? 'font-medium text-amber-600 dark:text-amber-400'
                            : 'text-[var(--text-muted)]'
                        )}
                      >
                        {hasUpdate ? `发现新版本 ${latestLabel}` : '已是最新版本'}
                      </p>

                      {info?.commitSha || info?.buildDate ? (
                        <p className="mt-1 font-mono text-[10.5px] text-[var(--text-muted)]/85 tabular-nums">
                          {info.commitSha ? info.commitSha.slice(0, 7) : ''}
                          {info.commitSha && info.buildDate ? ' · ' : ''}
                          {info.buildDate ? formatShortDate(info.buildDate) : ''}
                        </p>
                      ) : null}
                    </div>

                    {/* Priority 1: Active Operation Banner */}
                    {activeOp ? (
                      <div className="mb-3 flex items-center gap-2.5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)] p-3 text-xs">
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--brand)]" />
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-[var(--brand)]">
                            {reconnecting
                              ? '服务正在重启重连…'
                              : activeOp.action === 'rollback'
                                ? `正在回退至 ${activeOp.targetVersion}…`
                                : `正在升级至 ${activeOp.targetVersion}…`}
                          </p>
                          <p className="truncate text-[11px] text-[var(--text-secondary)]">
                            {activeOp.message || '完成后将自动刷新页面'}
                          </p>
                        </div>
                      </div>
                    ) : null}

                    {/* Priority 2: Recent Action Error */}
                    {failedAction ? (
                      <div className="mb-3 flex items-start gap-2.5 rounded-xl border border-rose-500/25 bg-rose-500/10 p-2.5 text-xs text-rose-700 dark:text-rose-300">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">上次版本切换失败</p>
                          <p className="mt-0.5 line-clamp-2 text-[11px] opacity-85">
                            {failedAction.message}
                          </p>
                        </div>
                      </div>
                    ) : null}

                    {/* Priority 3: Update Available */}
                    {hasUpdate && !activeOp ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/10 p-2.5">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
                            <Download className="h-4 w-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-medium text-amber-800 dark:text-amber-200">
                              有可用更新
                            </p>
                            <p className="font-mono text-[11px] text-amber-700/80 dark:text-amber-300/80">
                              {versionLabel} → {latestLabel}
                            </p>
                          </div>
                        </div>

                        {canRemoteOperate ? (
                          confirmTarget?.kind === 'upgrade' ? (
                            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--surface-canvas)] p-2.5 space-y-2">
                              <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                将先自动备份数据库，再拉取{' '}
                                <span className="font-mono font-semibold text-[var(--text-primary)]">
                                  {latestLabel}
                                </span>{' '}
                                并重启服务。确认继续？
                              </p>
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setConfirmTarget(null)}
                                  className="pressable flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => upgradeMutation.mutate(info?.latestVersion)}
                                  className="pressable flex-1 rounded-lg bg-[var(--brand)] py-1.5 text-xs font-medium text-white hover:bg-[var(--brand-hover)] disabled:opacity-50"
                                >
                                  确认升级
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                setConfirmTarget({
                                  kind: 'upgrade',
                                  version: info?.latestVersion || ''
                                })
                              }
                              className="pressable flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--brand)] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--brand-hover)] disabled:opacity-50"
                            >
                              <Download className="h-3.5 w-3.5" />
                              立即远程升级
                            </button>
                          )
                        ) : (
                          <div className="flex items-start gap-2 rounded-xl border border-blue-500/20 bg-blue-500/8 p-2.5 text-[11px] leading-relaxed text-blue-700 dark:text-blue-300">
                            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>
                              {isReleaseBuild
                                ? '宿主机一键升级监听未启用，请前往「系统设置 → 版本管理」查看开启命令。'
                                : '当前为源码构建模式，请通过 git pull 或 Docker 部署新版本。'}
                            </span>
                          </div>
                        )}

                        {releaseUrl ? (
                          <a
                            href={releaseUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center justify-center gap-1 pt-0.5 text-[11.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                          >
                            <span>查看更新日志</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}
                      </div>
                    ) : !activeOp ? (
                      /* Priority 4: Up to Date -> Release Link */
                      releaseUrl ? (
                        <a
                          href={releaseUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        >
                          <span>查看 GitHub Release</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null
                    ) : null}

                    {/* Warning note (e.g. GitHub API rate limit) */}
                    {info?.warning ? (
                      <p className="mt-2.5 rounded-lg bg-[var(--surface-canvas)] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                        {info.warning}
                      </p>
                    ) : null}

                    {/* Sub2API-style Collapsible Rollback Section */}
                    <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setRollbackOpen(prev => !prev);
                          setConfirmTarget(null);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      >
                        <span className="flex items-center gap-1.5">
                          <History className="h-3.5 w-3.5" />
                          <span>版本回退</span>
                        </span>
                        <ChevronDown
                          className={cn(
                            'h-3.5 w-3.5 transition-transform duration-150',
                            rollbackOpen && 'rotate-180'
                          )}
                        />
                      </button>

                      {rollbackOpen ? (
                        <div className="mt-2 space-y-1.5">
                          {!canRemoteOperate ? (
                            <div className="flex items-start gap-2 rounded-lg border border-blue-500/20 bg-blue-500/8 p-2 text-[11px] leading-relaxed text-blue-700 dark:text-blue-300">
                              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span>
                                {isReleaseBuild
                                  ? '需先在宿主机启用 companion-updater.path 后支持在线回退。'
                                  : '源码模式暂不支持在线回退，请通过 git checkout 切换版本。'}
                              </span>
                            </div>
                          ) : (info?.rollbackVersions.length ?? 0) === 0 ? (
                            <p className="py-2 text-center text-[11px] text-[var(--text-muted)]">
                              暂无可回退的历史发布版本
                            </p>
                          ) : (
                            <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
                              {info!.rollbackVersions.map(rel => {
                                const isConfirming =
                                  confirmTarget?.kind === 'rollback' &&
                                  confirmTarget.version === rel.version;
                                return (
                                  <div
                                    key={rel.version}
                                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="min-w-0">
                                        <span className="font-mono font-semibold text-[var(--text-primary)]">
                                          {formatVersionTag(rel.version)}
                                        </span>
                                        {rel.publishedAt ? (
                                          <span className="ml-2 text-[10px] text-[var(--text-muted)]">
                                            {formatShortDate(rel.publishedAt)}
                                          </span>
                                        ) : null}
                                      </div>

                                      {isConfirming ? (
                                        <div className="flex shrink-0 items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => setConfirmTarget(null)}
                                            className="rounded px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                          >
                                            取消
                                          </button>
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() => rollbackMutation.mutate(rel.version)}
                                            className="pressable rounded bg-amber-500 px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-amber-600 disabled:opacity-50"
                                          >
                                            确认
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            setConfirmTarget({
                                              kind: 'rollback',
                                              version: rel.version
                                            })
                                          }
                                          className="pressable shrink-0 rounded-md border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-amber-500/40 hover:text-amber-600 disabled:opacity-50 dark:hover:text-amber-400"
                                        >
                                          回退
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  </>
                )}
              </div>

              {/* Footer link to full Version Management in Settings */}
              <div className="border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-3 py-2">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setConfirmTarget(null);
                    navigate('/settings');
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--brand)]"
                >
                  <Settings2 className="h-3 w-3" />
                  <span>版本管理与数据库备份</span>
                </button>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

export type { VersionInfo };
