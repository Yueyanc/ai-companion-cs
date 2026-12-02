import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  CloudDownload,
  Loader2,
  QrCode,
  ShieldCheck,
  Sparkles
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { triggerGlobalFeishuQrAuth } from '../../components/layout/FeishuTopBarAuth';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog';
import { useInvalidateKnowledge } from '../../hooks/use-knowledge-queries';
import { queryKeys } from '../../lib/query-client';

export function FeishuAuthBar() {
  const qc = useQueryClient();
  const invalidateKnowledge = useInvalidateKnowledge();

  const { data: feishuAuth } = useQuery({
    queryKey: queryKeys.feishuAuth,
    queryFn: () => companionApi.getFeishuAuthStatus()
  });

  const { data: bulkStatus } = useQuery({
    queryKey: queryKeys.feishuBulkSync,
    queryFn: () => companionApi.getFeishuBulkSyncStatus(),
    refetchInterval: query => (query.state.data?.running ? 1500 : false)
  });

  const { data: reclassifyStatus, refetch: refetchReclassify } = useQuery({
    queryKey: queryKeys.docReclassify,
    queryFn: () => companionApi.getDocReclassifyStatus(),
    refetchInterval: query => (query.state.data?.running ? 1200 : false)
  });

  const [bulkForce, setBulkForce] = useState(false);
  const [autoClassify, setAutoClassify] = useState(true);
  const [savingAutoSync, setSavingAutoSync] = useState(false);
  const [reclassifyDialogOpen, setReclassifyDialogOpen] = useState(false);
  const [includeAutoArchived, setIncludeAutoArchived] = useState(false);
  const [startingReclassify, setStartingReclassify] = useState(false);

  const prevBulkRunningRef = useRef(false);
  const prevReclassifyRunningRef = useRef(false);
  const autoClassifySyncedRef = useRef(false);

  useEffect(() => {
    if (bulkStatus && !autoClassifySyncedRef.current) {
      autoClassifySyncedRef.current = true;
      setAutoClassify(bulkStatus.autoClassifyEnabled ?? true);
    }
  }, [bulkStatus]);

  // Trigger toast & refresh knowledge when bulk sync finishes
  useEffect(() => {
    const isRunning = Boolean(bulkStatus?.running);
    if (prevBulkRunningRef.current && !isRunning && bulkStatus) {
      void invalidateKnowledge();
      if (bulkStatus.phase === 'completed') {
        const classifiedPart =
          bulkStatus.classifiedCount > 0 ? ` · 自动归类 ${bulkStatus.classifiedCount} 篇` : '';
        const archivedPart =
          (bulkStatus.archivedCount ?? 0) > 0 ? ` · 非业务归档 ${bulkStatus.archivedCount} 篇` : '';
        const failedPart =
          bulkStatus.failedCount > 0 ? ` · 失败 ${bulkStatus.failedCount} 篇` : '';
        toast.success('飞书文档同步完成', {
          description: `发现 ${bulkStatus.discoveredCount} 篇 · 更新 ${bulkStatus.syncedCount} 篇 · 跳过 ${bulkStatus.skippedCount} 篇${classifiedPart}${archivedPart}${failedPart}`
        });
      } else if (bulkStatus.phase === 'failed' && bulkStatus.lastError) {
        toast.error(`飞书同步失败：${bulkStatus.lastError}`);
      }
    }
    prevBulkRunningRef.current = isRunning;
  }, [bulkStatus, invalidateKnowledge]);

  // Trigger toast & refresh knowledge when stock auto-doc reclassification finishes
  useEffect(() => {
    const isRunning = Boolean(reclassifyStatus?.running);
    if (prevReclassifyRunningRef.current && !isRunning && reclassifyStatus) {
      void invalidateKnowledge();
      if (reclassifyStatus.phase === 'completed') {
        const parts: string[] = [];
        if (reclassifyStatus.movedCount > 0) {
          parts.push(`归类调整 ${reclassifyStatus.movedCount} 篇`);
        }
        if (reclassifyStatus.restoredCount > 0) {
          parts.push(`复核恢复 ${reclassifyStatus.restoredCount} 篇`);
        }
        if (reclassifyStatus.keptCount > 0) {
          parts.push(`保持不变 ${reclassifyStatus.keptCount} 篇`);
        }
        if (reclassifyStatus.archivedCount > 0) {
          parts.push(`非业务归档 ${reclassifyStatus.archivedCount} 篇`);
        }
        if (reclassifyStatus.skippedProtectedCount > 0) {
          parts.push(`跳过手动/已改 ${reclassifyStatus.skippedProtectedCount} 篇`);
        }
        toast.success('存量自动文档再识别完成', {
          description:
            parts.length > 0
              ? parts.join(' · ')
              : '没有需要调整的自动存量文档（手动导入与已修改文档已跳过）'
        });
      } else if (reclassifyStatus.phase === 'failed' && reclassifyStatus.lastError) {
        toast.error(`存量再识别失败：${reclassifyStatus.lastError}`);
      }
    }
    prevReclassifyRunningRef.current = isRunning;
  }, [reclassifyStatus, invalidateKnowledge]);

  async function handleStartBulkSync() {
    try {
      const status = await companionApi.startFeishuBulkSync({
        force: bulkForce,
        autoClassify
      });
      qc.setQueryData(queryKeys.feishuBulkSync, status);
      prevBulkRunningRef.current = status.running;
      toast.info('已开始扫描飞书文档', {
        description: autoClassify
          ? '拉取完成后将自动筛选业务相关性：符合业务的按当前文件夹归类存放，无关文档自动归档（已手动分类文档不受影响）'
          : '新文档将统一放入「未分类」文件夹，已归档文档自动跳过'
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启动全量同步失败');
    }
  }

  function handleOpenReclassifyDialog() {
    setIncludeAutoArchived(false);
    setReclassifyDialogOpen(true);
    void refetchReclassify();
  }

  async function handleConfirmReclassify() {
    setStartingReclassify(true);
    try {
      const status = await companionApi.startDocReclassify({
        includeAutoArchived
      });
      qc.setQueryData(queryKeys.docReclassify, status);
      prevReclassifyRunningRef.current = status.running;
      setReclassifyDialogOpen(false);
      toast.info('已开始存量自动文档再识别', {
        description: `共待识别 ${status.totalCount} 篇自动文档，已自动跳过 ${status.skippedProtectedCount} 篇手动导入或已修改文档`
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启动存量再识别失败');
    } finally {
      setStartingReclassify(false);
    }
  }

  async function handleToggleAutoClassify(nextValue: boolean) {
    setAutoClassify(nextValue);
    try {
      const status = await companionApi.updateFeishuAutoSyncConfig({
        enabled: Boolean(bulkStatus?.autoSyncAllDocsEnabled),
        autoClassify: nextValue
      });
      qc.setQueryData(queryKeys.feishuBulkSync, status);
    } catch {
      // Non-fatal: still honored on the next manual sync click
    }
  }

  async function handleToggleAutoSync(nextEnabled: boolean) {
    setSavingAutoSync(true);
    try {
      const status = await companionApi.updateFeishuAutoSyncConfig({
        enabled: nextEnabled,
        autoClassify
      });
      qc.setQueryData(queryKeys.feishuBulkSync, status);
      toast.success(nextEnabled ? '已开启每 15 分钟自动增量同步' : '已关闭定时自动同步');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存自动同步配置失败');
    } finally {
      setSavingAutoSync(false);
    }
  }

  const bulkProcessed = bulkStatus
    ? bulkStatus.syncedCount + bulkStatus.skippedCount + bulkStatus.failedCount
    : 0;
  const bulkPercent =
    bulkStatus?.phase === 'completed'
      ? 100
      : bulkStatus?.phase === 'classifying'
        ? 92
        : bulkStatus && bulkStatus.discoveredCount > 0
          ? Math.min(88, Math.round((bulkProcessed / bulkStatus.discoveredCount) * 88))
          : 0;

  const reclassifyPercent =
    reclassifyStatus?.phase === 'completed'
      ? 100
      : reclassifyStatus?.phase === 'scanning'
        ? 15
        : reclassifyStatus && reclassifyStatus.totalCount > 0
          ? Math.min(
              95,
              Math.max(12, Math.round((reclassifyStatus.processedCount / reclassifyStatus.totalCount) * 95))
            )
          : 0;

  const eligible = reclassifyStatus?.eligible;
  const eligibleActiveCount = eligible?.eligibleActiveCount ?? 0;
  const eligibleAutoArchivedCount = eligible?.eligibleAutoArchivedCount ?? 0;
  const skippedManualImportCount = eligible?.skippedManualImportCount ?? 0;
  const skippedManuallyModifiedCount = eligible?.skippedManuallyModifiedCount ?? 0;
  const hasTargetFolders = eligible?.hasTargetFolders ?? false;
  const pendingScanTotal = includeAutoArchived
    ? eligibleActiveCount + eligibleAutoArchivedCount
    : eligibleActiveCount;

  const fullyAuthorized = Boolean(feishuAuth?.userAuthorized && feishuAuth?.hasDocsScopes);
  const anyJobRunning = Boolean(bulkStatus?.running || reclassifyStatus?.running);

  // Display whichever job banner is active or finished most recently
  const showReclassifyBanner = Boolean(
    reclassifyStatus &&
      reclassifyStatus.phase !== 'idle' &&
      (reclassifyStatus.running ||
        (!bulkStatus?.running &&
          (!bulkStatus ||
            bulkStatus.phase === 'idle' ||
            (reclassifyStatus.lastFinishedAt &&
              (!bulkStatus.lastFinishedAt ||
                reclassifyStatus.lastFinishedAt >= bulkStatus.lastFinishedAt)))))
  );
  const showBulkBanner = Boolean(
    !showReclassifyBanner && bulkStatus && bulkStatus.phase !== 'idle'
  );

  return (
    <>
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-4 py-2.5 shadow-[var(--shadow-xs)] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-xs font-semibold text-[var(--text-primary)]">飞书云文档同步</span>

            {feishuAuth ? (
              fullyAuthorized ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" />
                  {feishuAuth.userName || '已授权'}
                </span>
              ) : feishuAuth.driver === 'disabled' ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  <AlertCircle className="h-3 w-3" />
                  未启用飞书
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => triggerGlobalFeishuQrAuth('docs_and_groups')}
                  className="pressable inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                >
                  <QrCode className="h-3 w-3" />
                  {feishuAuth.userAuthorized ? '补授文档权限' : '先扫码授权'}
                </button>
              )
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <label
              className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)] select-none"
              title="拉取完成后自动判断文档是否符合业务：符合业务的按当前已有文件夹归类存放，无关文档自动归档（已手动分类与已归档文档不受影响）"
            >
              <input
                type="checkbox"
                checked={autoClassify}
                onChange={e => void handleToggleAutoClassify(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--brand)]"
              />
              自动筛选归类
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)] select-none">
              <input
                type="checkbox"
                checked={bulkForce}
                onChange={e => setBulkForce(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--brand)]"
              />
              强制覆盖
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)] select-none">
              <input
                type="checkbox"
                disabled={savingAutoSync || feishuAuth?.driver === 'disabled'}
                checked={Boolean(bulkStatus?.autoSyncAllDocsEnabled)}
                onChange={e => void handleToggleAutoSync(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--brand)]"
              />
              15 分钟自动同步
            </label>

            <Button
              variant="secondary"
              size="sm"
              disabled={anyJobRunning}
              onClick={handleOpenReclassifyDialog}
              title="对本地自动拉取且未手动移动/修改的存量文档重新做业务相关性筛选与目录归类"
            >
              {reclassifyStatus?.running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--brand)]" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
              )}
              {reclassifyStatus?.running
                ? '再识别中…'
                : eligibleActiveCount > 0
                  ? `存量再识别 (${eligibleActiveCount})`
                  : '存量再识别'}
            </Button>

            <Button
              variant="primary"
              size="sm"
              disabled={
                anyJobRunning ||
                feishuAuth?.driver === 'disabled' ||
                !feishuAuth?.connected
              }
              onClick={() => void handleStartBulkSync()}
            >
              {bulkStatus?.running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CloudDownload className="h-3.5 w-3.5" />
              )}
              {bulkStatus?.running
                ? bulkStatus.phase === 'classifying'
                  ? '筛选归类中…'
                  : '同步中…'
                : '一键拉取文档'}
            </Button>
          </div>
        </div>

        {/* Live Progress Banner: Bulk Feishu Sync */}
        {showBulkBanner && bulkStatus ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 space-y-1.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium min-w-0">
                {bulkStatus.running ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--brand)]" />
                ) : bulkStatus.phase === 'completed' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                )}
                <span className="truncate">
                  {bulkStatus.phase === 'discovering'
                    ? '正在扫描飞书文档…'
                    : bulkStatus.phase === 'syncing'
                      ? `正在同步：${bulkStatus.currentTitle || '解析中'}`
                      : bulkStatus.phase === 'classifying'
                        ? `正在筛选业务并归类：${bulkStatus.currentTitle || '分析中…'}`
                        : bulkStatus.phase === 'completed'
                          ? '上次同步已完成'
                          : `同步出错：${bulkStatus.lastError || '未知错误'}`}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums text-[var(--text-muted)]">
                <span>发现 {bulkStatus.discoveredCount}</span>
                <span className="text-emerald-600 dark:text-emerald-400">
                  更新 {bulkStatus.syncedCount}
                </span>
                <span>跳过 {bulkStatus.skippedCount}</span>
                {bulkStatus.classifiedCount > 0 ? (
                  <span className="text-[var(--brand)]">归类 {bulkStatus.classifiedCount}</span>
                ) : null}
                {(bulkStatus.archivedCount ?? 0) > 0 ? (
                  <span className="text-amber-600 dark:text-amber-400">
                    归档 {bulkStatus.archivedCount}
                  </span>
                ) : null}
                {bulkStatus.failedCount > 0 ? (
                  <span className="text-rose-500">失败 {bulkStatus.failedCount}</span>
                ) : null}
              </div>
            </div>

            {bulkStatus.running || bulkStatus.discoveredCount > 0 ? (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                <div
                  className={`h-full transition-[width] duration-300 ease-out ${
                    bulkStatus.phase === 'failed'
                      ? 'bg-rose-500'
                      : bulkStatus.phase === 'completed'
                        ? 'bg-emerald-500'
                        : 'bg-[var(--brand)]'
                  }`}
                  style={{
                    width: `${bulkStatus.phase === 'discovering' ? 18 : Math.max(bulkPercent, bulkStatus.running ? 10 : 0)}%`
                  }}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Live Progress Banner: Stock Auto-Doc Re-Identification */}
        {showReclassifyBanner && reclassifyStatus ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 space-y-1.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium min-w-0">
                {reclassifyStatus.running ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--brand)]" />
                ) : reclassifyStatus.phase === 'completed' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                )}
                <span className="truncate">
                  {reclassifyStatus.phase === 'scanning'
                    ? '正在统计未手动修改的自动存量文档…'
                    : reclassifyStatus.phase === 'classifying'
                      ? `正在再识别存量自动文档：${reclassifyStatus.currentTitle || '分析中…'}`
                      : reclassifyStatus.phase === 'completed'
                        ? '存量自动文档再识别已完成'
                        : `再识别出错：${reclassifyStatus.lastError || '未知错误'}`}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums text-[var(--text-muted)]">
                <span>
                  扫描 {reclassifyStatus.processedCount}/{reclassifyStatus.totalCount}
                </span>
                {reclassifyStatus.movedCount > 0 ? (
                  <span className="text-[var(--brand)]">归类调整 {reclassifyStatus.movedCount}</span>
                ) : null}
                {reclassifyStatus.restoredCount > 0 ? (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    复核恢复 {reclassifyStatus.restoredCount}
                  </span>
                ) : null}
                {reclassifyStatus.keptCount > 0 ? (
                  <span>保持不变 {reclassifyStatus.keptCount}</span>
                ) : null}
                {reclassifyStatus.archivedCount > 0 ? (
                  <span className="text-amber-600 dark:text-amber-400">
                    非业务归档 {reclassifyStatus.archivedCount}
                  </span>
                ) : null}
                {reclassifyStatus.skippedProtectedCount > 0 ? (
                  <span>跳过受保护 {reclassifyStatus.skippedProtectedCount}</span>
                ) : null}
                {reclassifyStatus.failedCount > 0 ? (
                  <span className="text-rose-500">失败 {reclassifyStatus.failedCount}</span>
                ) : null}
              </div>
            </div>

            {reclassifyStatus.running || reclassifyStatus.totalCount > 0 ? (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                <div
                  className={`h-full transition-[width] duration-300 ease-out ${
                    reclassifyStatus.phase === 'failed'
                      ? 'bg-rose-500'
                      : reclassifyStatus.phase === 'completed'
                        ? 'bg-emerald-500'
                        : 'bg-[var(--brand)]'
                  }`}
                  style={{
                    width: `${reclassifyStatus.phase === 'scanning' ? 15 : Math.max(reclassifyPercent, reclassifyStatus.running ? 10 : 0)}%`
                  }}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Stock Auto-Doc Re-Identification Confirmation Dialog */}
      <Dialog open={reclassifyDialogOpen} onOpenChange={setReclassifyDialogOpen}>
        <DialogContent className="max-w-md space-y-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-amber-500" />
              存量自动文档再识别
            </DialogTitle>
            <DialogDescription>
              直接基于本地已拉取的正文，按当前业务文件夹目录重新筛选归类，无需重新连接飞书。
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 space-y-1">
              <div className="text-[11px] text-[var(--text-muted)]">可再识别（自动存量）</div>
              <div className="text-xl font-semibold tabular-nums text-[var(--text-primary)]">
                {pendingScanTotal} <span className="text-xs font-normal text-[var(--text-muted)]">篇</span>
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                活跃 {eligibleActiveCount} 篇
                {includeAutoArchived && eligibleAutoArchivedCount > 0
                  ? ` + 自动归档 ${eligibleAutoArchivedCount} 篇`
                  : ''}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 space-y-1">
              <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                自动跳过保护
              </div>
              <div className="text-xl font-semibold tabular-nums text-[var(--text-primary)]">
                {skippedManualImportCount + skippedManuallyModifiedCount}{' '}
                <span className="text-xs font-normal text-[var(--text-muted)]">篇</span>
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                手动导入 {skippedManualImportCount} · 手动移动/修改 {skippedManuallyModifiedCount}
              </div>
            </div>
          </div>

          {eligibleAutoArchivedCount > 0 ? (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/50 p-3 text-xs select-none">
              <input
                type="checkbox"
                checked={includeAutoArchived}
                onChange={e => setIncludeAutoArchived(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded accent-[var(--brand)]"
              />
              <div className="space-y-0.5">
                <div className="font-medium text-[var(--text-primary)]">
                  同时复核 AI 自动归档的文档（{eligibleAutoArchivedCount} 篇）
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  若您新增了业务文件夹，匹配到新目录的自动归档文档会自动恢复并归类；人工归档文档始终跳过。
                </div>
              </div>
            </label>
          ) : null}

          <ul className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 px-3.5 py-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            <li>• 符合现有业务目录的存量文档：自动归类或调整到最贴合的子文件夹</li>
            <li>• 不符合业务（行政、个人笔记、日常杂项、空白草稿等）：自动移入「已归档」并退出 AI 检索</li>
            <li>• 手动导入、手动移动、手动改过内容/标签、或手动归档/恢复的文档永远不受影响</li>
          </ul>

          {!hasTargetFolders ? (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>当前除「未分类」外还没有业务文件夹，请先新建文件夹或点击工具栏「推荐分类」后再执行再识别。</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setReclassifyDialogOpen(false)}
              disabled={startingReclassify}
            >
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={startingReclassify || !hasTargetFolders || pendingScanTotal === 0}
              onClick={() => void handleConfirmReclassify()}
            >
              {startingReclassify ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {pendingScanTotal > 0 ? `开始再识别（${pendingScanTotal} 篇）` : '暂无可再识别文档'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
