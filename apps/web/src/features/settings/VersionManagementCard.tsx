import type { OpsActionRecord } from '@companion/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Copy,
  DatabaseBackup,
  ExternalLink,
  GitBranch,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Terminal
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { ConfirmDialog } from '../../components/ui/alert-dialog';
import { Button } from '../../components/ui/button';
import { queryKeys } from '../../lib/query-client';
import { cn, formatShortDate } from '../../lib/utils';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function VersionManagementCard() {
  const qc = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [activeOp, setActiveOp] = useState<OpsActionRecord | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [upgradeConfirmOpen, setUpgradeConfirmOpen] = useState(false);
  const [rollbackConfirmOpen, setRollbackConfirmOpen] = useState(false);
  const [selectedRollbackVersion, setSelectedRollbackVersion] = useState('');
  const [selectedRestoreBackup, setSelectedRestoreBackup] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const initialVersionRef = useRef<string | null>(null);

  const { data: info, isLoading } = useQuery({
    queryKey: queryKeys.systemVersion,
    queryFn: () => companionApi.getSystemVersion(false),
    staleTime: 60_000
  });

  useEffect(() => {
    if (info && !initialVersionRef.current) {
      initialVersionRef.current = info.currentVersion;
    }
    if (info?.rollbackVersions.length && !selectedRollbackVersion) {
      setSelectedRollbackVersion(info.rollbackVersions[0]!.version);
    }
    if (
      info?.pendingAction &&
      (info.pendingAction.status === 'queued' || info.pendingAction.status === 'running')
    ) {
      setActiveOp(info.pendingAction);
    }
  }, [info, selectedRollbackVersion]);

  // Poll health & version while a remote upgrade / rollback / backup is executing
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
          } else if (activeOp.action === 'backup') {
            toast.success(matchedResult?.message || '数据库备份快照已创建');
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
        if (!cancelled) {
          // Expected transient 502 / connection reset while Docker swaps container
          setReconnecting(true);
        }
      }
    }, 2500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeOp, qc]);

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

  const backupMutation = useMutation({
    mutationFn: () => companionApi.triggerSystemBackup(),
    onSuccess: action => {
      setActiveOp(action);
      toast.info('已触发宿主机数据库快照备份');
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '触发备份失败');
    }
  });

  const upgradeMutation = useMutation({
    mutationFn: (target?: string) => companionApi.triggerSystemUpgrade(target),
    onSuccess: action => {
      setUpgradeConfirmOpen(false);
      setActiveOp(action);
      toast.info(`正在升级至 ${action.targetVersion}，期间服务将短暂重启数秒…`);
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '无法触发升级');
    }
  });

  const rollbackMutation = useMutation({
    mutationFn: () =>
      companionApi.triggerSystemRollback({
        targetVersion: selectedRollbackVersion,
        ...(selectedRestoreBackup ? { restoreBackupFile: selectedRestoreBackup } : {})
      }),
    onSuccess: action => {
      setRollbackConfirmOpen(false);
      setActiveOp(action);
      toast.info(`正在安全回退至 ${action.targetVersion}…`);
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '无法触发回退');
    }
  });

  const setupCmd = 'sudo ./companion-ctl.sh install-systemd';

  async function copySetupCmd() {
    try {
      await navigator.clipboard.writeText(setupCmd);
      setCopiedCmd(true);
      toast.success('已复制宿主机开启命令');
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  }

  const busy = Boolean(activeOp) || upgradeMutation.isPending || rollbackMutation.isPending;

  return (
    <section
      id="settings-version"
      className="scroll-mt-24 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]"
    >
      {/* Card Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--brand)]">
            <GitBranch className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                版本管理、一键远程升级与安全回退
              </h2>
              {info ? (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                    info.hasUpdate
                      ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                      : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      info.hasUpdate ? 'bg-[var(--brand)] animate-pulse' : 'bg-emerald-500'
                    )}
                  />
                  {info.hasUpdate ? `有新版本 ${info.latestVersion}` : `${info.currentVersion} · 已最新`}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              对接 GitHub Releases 与 GHCR 不可变版本镜像；升级前自动备份数据库，健康检查失败自动回滚。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="secondary"
            size="sm"
            disabled={checking || busy}
            onClick={() => void handleForceCheck()}
          >
            {checking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            检查更新
          </Button>
          {info?.hasUpdate ? (
            <Button
              variant="primary"
              size="sm"
              disabled={busy || !info.remoteUpdaterEnabled}
              onClick={() => setUpgradeConfirmOpen(true)}
            >
              <ArrowUpCircle className="h-3.5 w-3.5" />
              一键升级至 {info.latestVersion}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="space-y-4 p-5">
        {isLoading || !info ? (
          <div className="text-xs text-[var(--text-muted)]">正在检测版本状态…</div>
        ) : (
          <>
            {/* Active Op Banner */}
            {activeOp ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)] px-3.5 py-3 text-[12px] text-[var(--text-primary)]">
                <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[var(--brand)]" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-semibold">
                    {reconnecting
                      ? '容器正在重启切换，等待新版本健康检查恢复…'
                      : `正在执行：${
                          activeOp.action === 'upgrade'
                            ? `升级至 ${activeOp.targetVersion}`
                            : activeOp.action === 'rollback'
                              ? `安全回退至 ${activeOp.targetVersion}`
                              : '数据库快照备份'
                        }`}
                  </div>
                  <div className="text-[11.5px] text-[var(--text-secondary)]">
                    {activeOp.message}
                  </div>
                </div>
              </div>
            ) : null}

            {/* Last Action Result Banner */}
            {!activeOp && info.lastActionResult ? (
              <div
                className={cn(
                  'flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[12px]',
                  info.lastActionResult.status === 'succeeded'
                    ? 'border-emerald-500/25 bg-emerald-500/8 text-emerald-800 dark:text-emerald-200'
                    : info.lastActionResult.status === 'rolled_back'
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                      : 'border-rose-500/25 bg-rose-500/8 text-rose-800 dark:text-rose-200'
                )}
              >
                {info.lastActionResult.status === 'succeeded' ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                ) : (
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{info.lastActionResult.message}</div>
                  {info.lastActionResult.finishedAt ? (
                    <div className="mt-0.5 text-[11px] opacity-75">
                      完成时间：{formatShortDate(info.lastActionResult.finishedAt)}
                      {info.lastActionResult.backupFile
                        ? ` · 备份快照：${info.lastActionResult.backupFile}`
                        : ''}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* Warning (e.g. GitHub API rate limit / offline) */}
            {info.warning ? (
              <div className="flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[11.5px] text-amber-800 dark:text-amber-200">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span>版本检测提示：{info.warning}</span>
              </div>
            ) : null}

            {/* Version Summary Grid */}
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/60 p-3.5">
                <div className="text-[11px] text-[var(--text-muted)]">当前运行版本</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-[15px] font-semibold text-[var(--text-primary)]">
                    {info.currentVersion}
                  </span>
                  <span className="rounded bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                    {info.buildType === 'release' ? 'Docker 正式版' : '源码运行'}
                  </span>
                </div>
                <div className="mt-1 truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                  commit {info.commitSha.slice(0, 7)}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/60 p-3.5">
                <div className="text-[11px] text-[var(--text-muted)]">GitHub 最新发布</div>
                <div className="mt-1 flex items-center gap-2">
                  <span className="font-mono text-[15px] font-semibold text-[var(--text-primary)]">
                    {info.latestRelease?.version ?? '暂无 Release'}
                  </span>
                  {info.latestRelease?.htmlUrl ? (
                    <a
                      href={info.latestRelease.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 text-[11px] text-[var(--brand)] hover:underline"
                    >
                      查看日志
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : null}
                </div>
                <div className="mt-1 truncate text-[10.5px] text-[var(--text-muted)]">
                  仓库：{info.githubRepo}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/60 p-3.5">
                <div className="text-[11px] text-[var(--text-muted)]">宿主机自动更新器</div>
                <div className="mt-1 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                  <span
                    className={cn(
                      'h-2 w-2 rounded-full',
                      info.remoteUpdaterEnabled ? 'bg-emerald-500' : 'bg-amber-400'
                    )}
                  />
                  {info.remoteUpdaterEnabled ? '已就绪（Web 一键升级可用）' : '未启用（仅 CLI 模式）'}
                </div>
                <div className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                  已保存 {info.backups.length} 份数据库快照
                </div>
              </div>
            </div>

            {/* Release Notes preview when update available */}
            {info.hasUpdate && info.latestRelease?.body ? (
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)]/50 p-3.5 space-y-1.5">
                <div className="text-[12px] font-semibold text-[var(--brand)]">
                  {info.latestRelease.version} 更新内容
                </div>
                <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {info.latestRelease.body.slice(0, 1200)}
                </pre>
              </div>
            ) : null}

            {/* Rollback & Backup Controls */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/45 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <History className="h-4 w-4 text-[var(--text-secondary)]" />
                  <div>
                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      安全回退与数据库快照
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      支持回退到最近 5 个历史正式版本，并可选恢复对应的数据库备份快照
                    </div>
                  </div>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || !info.remoteUpdaterEnabled}
                  onClick={() => backupMutation.mutate()}
                >
                  {backupMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <DatabaseBackup className="h-3.5 w-3.5" />
                  )}
                  立即备份数据库
                </Button>
              </div>

              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                <label className="block space-y-1">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    目标回退版本
                  </span>
                  <select
                    value={selectedRollbackVersion}
                    onChange={e => setSelectedRollbackVersion(e.target.value)}
                    disabled={info.rollbackVersions.length === 0 || busy}
                    className="h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-50"
                  >
                    {info.rollbackVersions.length === 0 ? (
                      <option value="">暂无更早的历史正式版本</option>
                    ) : (
                      info.rollbackVersions.map(rel => (
                        <option key={rel.version} value={rel.version}>
                          {rel.version}
                          {rel.publishedAt ? ` (${rel.publishedAt.slice(0, 10)})` : ''}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    同时恢复数据库快照（可选）
                  </span>
                  <select
                    value={selectedRestoreBackup}
                    onChange={e => setSelectedRestoreBackup(e.target.value)}
                    disabled={busy}
                    className="h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--brand)] focus:outline-none"
                  >
                    <option value="">仅回退程序镜像（保留当前数据库）</option>
                    {info.backups.map(snap => (
                      <option key={snap.filename} value={snap.filename}>
                        {snap.filename} ({formatBytes(snap.sizeBytes)})
                      </option>
                    ))}
                  </select>
                </label>

                <Button
                  variant="danger-soft"
                  size="md"
                  disabled={
                    busy ||
                    !info.remoteUpdaterEnabled ||
                    !selectedRollbackVersion ||
                    info.rollbackVersions.length === 0
                  }
                  onClick={() => setRollbackConfirmOpen(true)}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  一键回退
                </Button>
              </div>
            </div>

            {/* Host Updater Setup Guide when not enabled */}
            {!info.remoteUpdaterEnabled ? (
              <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-canvas)] p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Terminal className="h-3.5 w-3.5 text-[var(--brand)]" />
                    在 Linux 服务器启用 Web 一键远程升级 / 回退
                  </span>
                  <Button variant="ghost" size="xs" onClick={() => void copySetupCmd()}>
                    {copiedCmd ? (
                      <Check className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedCmd ? '已复制' : '复制命令'}
                  </Button>
                </div>
                <code className="block rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 font-mono text-[11.5px] text-[var(--text-secondary)]">
                  {setupCmd}
                </code>
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  容器本身零特权运行（不挂载 Docker Socket）。在部署目录执行一次上述命令安装零轮询
                  systemd.path 监听后，即可直接在网页点击一键升级与回退；也可随时在服务器执行{' '}
                  <code>./companion-ctl.sh upgrade</code> 或 <code>./companion-ctl.sh rollback</code>。
                </p>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Confirm Upgrade Modal */}
      <ConfirmDialog
        open={upgradeConfirmOpen}
        onOpenChange={setUpgradeConfirmOpen}
        title={`确认升级至 ${info?.latestVersion ?? ''}？`}
        description={`宿主机更新器会自动拉取新版本镜像、创建数据库备份快照、切换应用容器并校验健康状态。如果新版本启动异常，系统会自动回退到 ${info?.currentVersion ?? ''}。`}
        confirmLabel="确认一键升级"
        onConfirm={() => upgradeMutation.mutate(info?.latestRelease?.version)}
      />

      {/* Confirm Rollback Modal */}
      <ConfirmDialog
        open={rollbackConfirmOpen}
        onOpenChange={setRollbackConfirmOpen}
        title={`确认安全回退至 ${selectedRollbackVersion}？`}
        description={
          selectedRestoreBackup
            ? `回退前会自动保留当前数据库快照，随后恢复 ${selectedRestoreBackup} 并切回镜像 ${selectedRollbackVersion}。`
            : `回退前会自动保留当前数据库快照，随后仅切回应用镜像 ${selectedRollbackVersion}（保留当前数据库数据）。`
        }
        confirmLabel="确认回退"
        destructive
        onConfirm={() => rollbackMutation.mutate()}
      />
    </section>
  );
}
