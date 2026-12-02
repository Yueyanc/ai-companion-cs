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
import { Skeleton } from '../../components/ui/skeleton';
import { queryKeys } from '../../lib/query-client';
import { cn, formatShortDate } from '../../lib/utils';
import {
  SETTING_SELECT_CLASS,
  SettingDisclosure,
  SettingGroup,
  SettingRow,
  SettingsPaneHeader,
  StatusPill
} from './SettingsPrimitives';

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
  const [guideOpen, setGuideOpen] = useState(false);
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
    <div className="space-y-6">
      <SettingsPaneHeader
        title="版本与更新"
        help="对接 GitHub Releases 与 GHCR 镜像；升级前自动备份数据库，健康检查失败自动回滚。"
        badge={
          info ? (
            <StatusPill
              tone={info.hasUpdate ? 'brand' : 'ready'}
              pulse={info.hasUpdate}
              label={info.hasUpdate ? `新版本 ${info.latestVersion}` : `${info.currentVersion} · 已最新`}
            />
          ) : null
        }
        action={
          <>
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
                升级至 {info.latestVersion}
              </Button>
            ) : null}
          </>
        }
      />

      {isLoading || !info ? (
        <div className="space-y-3">
          <Skeleton className="h-10 w-full rounded-lg" />
          <Skeleton className="h-10 w-full rounded-lg" />
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>
      ) : (
        <div className="space-y-5">
          {/* Active Op Banner */}
          {activeOp ? (
            <div className="flex items-start gap-2.5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)] px-3.5 py-3 text-[12px] text-[var(--text-primary)]">
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[var(--brand)]" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="font-semibold">
                  {reconnecting
                    ? '容器正在重启切换，等待健康检查恢复…'
                    : `正在执行：${
                        activeOp.action === 'upgrade'
                          ? `升级至 ${activeOp.targetVersion}`
                          : activeOp.action === 'rollback'
                            ? `回退至 ${activeOp.targetVersion}`
                            : '数据库快照备份'
                      }`}
                </div>
                <div className="text-[11.5px] text-[var(--text-secondary)]">{activeOp.message}</div>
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
                    {formatShortDate(info.lastActionResult.finishedAt)}
                    {info.lastActionResult.backupFile ? ` · ${info.lastActionResult.backupFile}` : ''}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Warning */}
          {info.warning ? (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[11.5px] text-amber-800 dark:text-amber-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
              <span>{info.warning}</span>
            </div>
          ) : null}

          {/* Release Notes (only when update available) */}
          {info.hasUpdate && info.latestRelease?.body ? (
            <SettingDisclosure
              title={`${info.latestRelease.version} 更新内容`}
              defaultOpen
            >
              <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {info.latestRelease.body.slice(0, 1200)}
              </pre>
            </SettingDisclosure>
          ) : null}

          {/* Core Version Info Rows */}
          <SettingGroup title="运行状态">
            <SettingRow label="当前版本">
              <div className="flex flex-wrap items-center justify-start gap-2 sm:justify-end">
                <span className="font-mono text-[13px] font-semibold text-[var(--text-primary)]">
                  {info.currentVersion}
                </span>
                <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                  {info.buildType === 'release' ? 'Docker 正式版' : '源码运行'}
                </span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  {info.commitSha.slice(0, 7)}
                </span>
              </div>
            </SettingRow>

            <SettingRow label="最新发布" help={`仓库：${info.githubRepo}`}>
              <div className="flex flex-wrap items-center justify-start gap-2.5 sm:justify-end">
                <span className="font-mono text-[13px] font-medium text-[var(--text-primary)]">
                  {info.latestRelease?.version ?? '暂无 Release'}
                </span>
                {info.latestRelease?.htmlUrl ? (
                  <a
                    href={info.latestRelease.htmlUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 text-[12px] text-[var(--brand)] hover:underline"
                  >
                    Release
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : null}
              </div>
            </SettingRow>

            <SettingRow
              label="远程更新器"
              help="宿主机安装零轮询 systemd.path 后可在网页端直接触发一键升级与回退，容器无需挂载 Docker Socket。"
            >
              <div className="flex flex-wrap items-center justify-start gap-2.5 sm:justify-end">
                <StatusPill
                  tone={info.remoteUpdaterEnabled ? 'ready' : 'pending'}
                  label={info.remoteUpdaterEnabled ? '已就绪' : '仅 CLI 模式'}
                />
                {!info.remoteUpdaterEnabled ? (
                  <button
                    type="button"
                    onClick={() => setGuideOpen(o => !o)}
                    className="text-[12px] font-medium text-[var(--brand)] hover:underline"
                  >
                    {guideOpen ? '收起命令' : '如何开启'}
                  </button>
                ) : null}
              </div>
            </SettingRow>

            <SettingRow
              label="数据库快照"
              help="立即在宿主机创建一份数据库备份，可用于回退或灾难恢复。"
            >
              <div className="flex items-center justify-start gap-2.5 sm:justify-end">
                <span className="text-[12px] text-[var(--text-muted)]">
                  已存 {info.backups.length} 份
                </span>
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
                  立即备份
                </Button>
              </div>
            </SettingRow>
          </SettingGroup>

          {/* Collapsible Host Setup Guide (hidden by default) */}
          {!info.remoteUpdaterEnabled && guideOpen ? (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                  <Terminal className="h-3.5 w-3.5 text-[var(--brand)]" />
                  在 Linux 服务器部署目录执行
                </span>
                <Button variant="ghost" size="xs" onClick={() => void copySetupCmd()}>
                  {copiedCmd ? (
                    <Check className="h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedCmd ? '已复制' : '复制'}
                </Button>
              </div>
              <code className="block rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 font-mono text-[12px] text-[var(--text-secondary)]">
                {setupCmd}
              </code>
            </div>
          ) : null}

          {/* Collapsible Rollback Panel (hidden by default) */}
          <SettingDisclosure
            title="版本回退"
            help="支持回退到最近 5 个历史正式版本，并可选恢复对应的数据库备份快照。"
            summary={
              info.rollbackVersions.length > 0
                ? `${info.rollbackVersions.length} 个历史版本`
                : '暂无历史版本'
            }
          >
            <div className="divide-y divide-[var(--border-subtle)]">
              <SettingRow label="目标版本">
                <select
                  value={selectedRollbackVersion}
                  onChange={e => setSelectedRollbackVersion(e.target.value)}
                  disabled={info.rollbackVersions.length === 0 || busy}
                  className={SETTING_SELECT_CLASS}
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
              </SettingRow>

              <SettingRow label="同时恢复快照">
                <select
                  value={selectedRestoreBackup}
                  onChange={e => setSelectedRestoreBackup(e.target.value)}
                  disabled={busy}
                  className={SETTING_SELECT_CLASS}
                >
                  <option value="">仅回退镜像（保留当前数据）</option>
                  {info.backups.map(snap => (
                    <option key={snap.filename} value={snap.filename}>
                      {snap.filename} ({formatBytes(snap.sizeBytes)})
                    </option>
                  ))}
                </select>
              </SettingRow>

              <div className="flex justify-end pt-3">
                <Button
                  variant="danger-soft"
                  size="sm"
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
          </SettingDisclosure>
        </div>
      )}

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
    </div>
  );
}
