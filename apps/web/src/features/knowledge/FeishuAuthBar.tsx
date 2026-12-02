import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  CloudDownload,
  Loader2,
  QrCode,
  RotateCcw,
  ShieldCheck,
  Sparkles
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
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
import { FeishuPullDocsModal } from './FeishuPullDocsModal';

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

  const [pullDialogOpen, setPullDialogOpen] = useState(false);
  const [bulkForce, setBulkForce] = useState(false);
  const [autoClassify, setAutoClassify] = useState(true);
  const [savingAutoSync, setSavingAutoSync] = useState(false);
  const [reclassifyDialogOpen, setReclassifyDialogOpen] = useState(false);
  const [includeAutoArchived, setIncludeAutoArchived] = useState(false);
  const [startingReclassify, setStartingReclassify] = useState(false);
  const [retryingFailed, setRetryingFailed] = useState(false);

  const prevBulkRunningRef = useRef(false);
  const prevReclassifyRunningRef = useRef(false);
  const autoClassifySyncedRef = useRef(false);

  useEffect(() => {
    if (bulkStatus && !autoClassifySyncedRef.current) {
      autoClassifySyncedRef.current = true;
      setAutoClassify(bulkStatus.autoClassifyEnabled ?? true);
    }
  }, [bulkStatus]);

  const handleRetryFailedDocs = useCallback(async () => {
    setRetryingFailed(true);
    try {
      const status = await companionApi.startDocReclassify({ onlyFailed: true });
      qc.setQueryData(queryKeys.docReclassify, status);
      prevReclassifyRunningRef.current = status.running;
      setReclassifyDialogOpen(false);
      toast.info(`已开始重试 ${status.totalCount} 篇失败文档`, {
        description: '仅重新调用大模型识别上次失败的文档，成功文档不受影响'
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启动重试失败文档出错');
    } finally {
      setRetryingFailed(false);
    }
  }, [qc]);

  // Trigger toast & refresh knowledge when bulk sync finishes
  useEffect(() => {
    const isRunning = Boolean(bulkStatus?.running);
    if (prevBulkRunningRef.current && !isRunning && bulkStatus) {
      void invalidateKnowledge();
      const clsFailed = bulkStatus.classificationFailedCount ?? 0;
      if (bulkStatus.phase === 'completed' && clsFailed === 0) {
        const classifiedPart =
          bulkStatus.classifiedCount > 0 ? ` · 自动归类 ${bulkStatus.classifiedCount} 篇` : '';
        const archivedPart =
          (bulkStatus.archivedCount ?? 0) > 0 ? ` · 非业务归档 ${bulkStatus.archivedCount} 篇` : '';
        const failedPart =
          bulkStatus.failedCount > 0 ? ` · 拉取失败 ${bulkStatus.failedCount} 篇` : '';
        toast.success('飞书文档同步完成', {
          description: `发现 ${bulkStatus.discoveredCount} 篇 · 更新 ${bulkStatus.syncedCount} 篇 · 跳过 ${bulkStatus.skippedCount} 篇${classifiedPart}${archivedPart}${failedPart}`
        });
      } else if (clsFailed > 0) {
        toast.error(`大模型筛选失败 ${clsFailed} 篇`, {
          description:
            bulkStatus.lastError ||
            '失败文档已安全留在原位（未降级规则猜测），可点击「一键重试失败文档」重新识别',
          action: {
            label: `重试 (${clsFailed})`,
            onClick: () => void handleRetryFailedDocs()
          }
        });
      } else if (bulkStatus.phase === 'failed' && bulkStatus.lastError) {
        toast.error(`飞书同步失败：${bulkStatus.lastError}`);
      }
    }
    prevBulkRunningRef.current = isRunning;
  }, [bulkStatus, invalidateKnowledge, handleRetryFailedDocs]);

  // Trigger toast & refresh knowledge when stock auto-doc reclassification / failed-retry finishes
  useEffect(() => {
    const isRunning = Boolean(reclassifyStatus?.running);
    if (prevReclassifyRunningRef.current && !isRunning && reclassifyStatus) {
      void invalidateKnowledge();
      const titlePrefix =
        reclassifyStatus.mode === 'retry_failed' ? '失败文档重试' : '存量自动文档再识别';
      if (reclassifyStatus.phase === 'completed' && reclassifyStatus.failedCount === 0) {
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
        toast.success(`${titlePrefix}完成`, {
          description:
            parts.length > 0
              ? parts.join(' · ')
              : '没有需要调整的自动存量文档（手动导入与已修改文档已跳过）'
        });
      } else if (reclassifyStatus.failedCount > 0) {
        toast.error(`${titlePrefix}有 ${reclassifyStatus.failedCount} 篇大模型识别失败`, {
          description:
            reclassifyStatus.lastError ||
            '失败文档已安全留在原位，可点击「一键重试失败文档」继续识别',
          action: {
            label: `重试 (${reclassifyStatus.failedCount})`,
            onClick: () => void handleRetryFailedDocs()
          }
        });
      } else if (reclassifyStatus.phase === 'failed' && reclassifyStatus.lastError) {
        toast.error(`${titlePrefix}失败：${reclassifyStatus.lastError}`);
      }
    }
    prevReclassifyRunningRef.current = isRunning;
  }, [reclassifyStatus, invalidateKnowledge, handleRetryFailedDocs]);

  function handlePullStarted(status: NonNullable<typeof bulkStatus>) {
    qc.setQueryData(queryKeys.feishuBulkSync, status);
    prevBulkRunningRef.current = status.running;
    toast.info(
      status.mode === 'selected'
        ? `已开始拉取指定的 ${status.discoveredCount} 篇飞书文档`
        : '已开始全量拉取飞书文档',
      {
        description: status.autoClassifyEnabled
          ? '按三步依次执行：拉取文档正文 → AI 分类存放与无用归档 → 有效文档图片/视频与 Embedding 向量化'
          : '按两步依次执行：拉取文档正文 → 图片/视频下载与 Embedding 向量化（统一放入未分类）'
      }
    );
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

  const bulkFetchProcessed = bulkStatus
    ? (bulkStatus.fetchedCount ?? 0) +
      bulkStatus.skippedCount +
      (bulkStatus.fetchFailedCount ?? 0)
    : 0;
  const bulkEmbedProcessed = bulkStatus
    ? (bulkStatus.embeddedDocsCount ?? 0) + (bulkStatus.embedFailedCount ?? 0)
    : 0;
  const bulkPercent =
    bulkStatus?.phase === 'completed'
      ? 100
      : bulkStatus?.phase === 'embedding'
        ? bulkStatus.embedTotalDocs > 0
          ? 64 + Math.round((bulkEmbedProcessed / bulkStatus.embedTotalDocs) * 34)
          : 70
        : bulkStatus?.phase === 'classifying'
          ? bulkStatus.classifyTotalDocs > 0
            ? 38 + Math.round(((bulkStatus.classifyProcessedCount ?? 0) / bulkStatus.classifyTotalDocs) * 26)
            : 45
          : bulkStatus?.phase === 'fetching' || bulkStatus?.phase === 'syncing'
            ? bulkStatus.discoveredCount > 0
              ? 8 + Math.round((bulkFetchProcessed / bulkStatus.discoveredCount) * 30)
              : 14
            : bulkStatus?.phase === 'discovering'
              ? 8
              : 0;

  const reclassifyPercent =
    reclassifyStatus?.phase === 'completed'
      ? 100
      : reclassifyStatus?.phase === 'scanning'
        ? 15
        : reclassifyStatus && reclassifyStatus.totalCount > 0
          ? Math.min(
              95,
              Math.max(
                12,
                Math.round((reclassifyStatus.processedCount / reclassifyStatus.totalCount) * 95)
              )
            )
          : 0;

  const eligible = reclassifyStatus?.eligible;
  const eligibleActiveCount = eligible?.eligibleActiveCount ?? 0;
  const eligibleAutoArchivedCount = eligible?.eligibleAutoArchivedCount ?? 0;
  const skippedManualImportCount = eligible?.skippedManualImportCount ?? 0;
  const skippedManuallyModifiedCount = eligible?.skippedManuallyModifiedCount ?? 0;
  const hasTargetFolders = eligible?.hasTargetFolders ?? false;
  const llmConfigured = eligible?.llmConfigured ?? false;
  const pendingScanTotal = includeAutoArchived
    ? eligibleActiveCount + eligibleAutoArchivedCount
    : eligibleActiveCount;

  const persistedFailedDocs = reclassifyStatus?.failedDocs ?? [];
  const failedRetryCount = persistedFailedDocs.length;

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
  const showStandaloneFailedBanner = Boolean(
    !showBulkBanner && !showReclassifyBanner && !anyJobRunning && failedRetryCount > 0
  );

  const failedPreviewTitles = persistedFailedDocs
    .slice(0, 3)
    .map(d => `《${d.title}》`)
    .join('、');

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

            {failedRetryCount > 0 && !anyJobRunning ? (
              <Button
                variant="amber-soft"
                size="sm"
                disabled={retryingFailed}
                onClick={() => void handleRetryFailedDocs()}
                title={`一键重试上次大模型识别失败的 ${failedRetryCount} 篇文档`}
              >
                {retryingFailed ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                重试失败 ({failedRetryCount})
              </Button>
            ) : null}

            <Button
              variant="secondary"
              size="sm"
              disabled={anyJobRunning}
              onClick={handleOpenReclassifyDialog}
              title="对本地自动拉取且未手动移动/修改的存量文档重新调用大模型筛选与目录归类"
            >
              {reclassifyStatus?.running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--brand)]" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
              )}
              {reclassifyStatus?.running
                ? reclassifyStatus.mode === 'retry_failed'
                  ? '重试中…'
                  : '再识别中…'
                : eligibleActiveCount > 0
                  ? `存量再识别 (${eligibleActiveCount})`
                  : '存量再识别'}
            </Button>

            <Button
              variant="primary"
              size="sm"
              disabled={
                Boolean(reclassifyStatus?.running) ||
                feishuAuth?.driver === 'disabled' ||
                !feishuAuth?.connected
              }
              onClick={() => setPullDialogOpen(true)}
            >
              {bulkStatus?.running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CloudDownload className="h-3.5 w-3.5" />
              )}
              {bulkStatus?.running
                ? bulkStatus.phase === 'embedding'
                  ? '第 3/3 步 Embedding 中…'
                  : bulkStatus.phase === 'classifying'
                    ? '第 2/3 步 分类归档中…'
                    : '第 1/3 步 拉取文档中…'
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
                ) : bulkStatus.phase === 'failed' || (bulkStatus.classificationFailedCount ?? 0) > 0 ? (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                )}
                <span className="truncate">
                  {bulkStatus.phase === 'discovering'
                    ? '第 1/3 步 · 正在扫描飞书文档…'
                    : bulkStatus.phase === 'fetching' || bulkStatus.phase === 'syncing'
                      ? `第 1/3 步 · 拉取文档正文：${bulkStatus.currentTitle || '解析中'}`
                      : bulkStatus.phase === 'classifying'
                        ? `第 2/3 步 · AI 分类与归档：${bulkStatus.currentTitle || '分析中…'}`
                        : bulkStatus.phase === 'embedding'
                          ? `第 3/3 步 · 有效文档素材与 Embedding：${bulkStatus.currentTitle || '编码中…'}`
                          : bulkStatus.phase === 'failed'
                            ? bulkStatus.lastError || '同步或大模型筛选失败'
                            : (bulkStatus.classificationFailedCount ?? 0) > 0
                              ? `同步已完成，但有 ${bulkStatus.classificationFailedCount} 篇大模型筛选失败`
                              : '上次同步已完成'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums text-[var(--text-muted)]">
                <span>发现 {bulkStatus.discoveredCount}</span>
                <span className="text-emerald-600 dark:text-emerald-400">
                  更新 {bulkStatus.syncedCount}
                </span>
                {(bulkStatus.mediaTotalCount ?? 0) > 0 ? (
                  <span>
                    素材 {(bulkStatus.mediaDownloadedCount ?? 0) + (bulkStatus.mediaCachedCount ?? 0)}/{bulkStatus.mediaTotalCount}
                  </span>
                ) : null}
                <span>跳过 {bulkStatus.skippedCount}</span>
                {bulkStatus.classifiedCount > 0 ? (
                  <span className="text-[var(--brand)]">归类 {bulkStatus.classifiedCount}</span>
                ) : null}
                {(bulkStatus.archivedCount ?? 0) > 0 ? (
                  <span className="text-amber-600 dark:text-amber-400">
                    归档 {bulkStatus.archivedCount}
                  </span>
                ) : null}
                {(bulkStatus.classificationFailedCount ?? 0) > 0 ? (
                  <span className="font-medium text-rose-500">
                    识别失败 {bulkStatus.classificationFailedCount}
                  </span>
                ) : null}
                {bulkStatus.failedCount > 0 ? (
                  <span className="text-rose-500">失败 {bulkStatus.failedCount}</span>
                ) : null}
                <button
                  type="button"
                  onClick={() => setPullDialogOpen(true)}
                  className="text-[var(--brand)] hover:underline"
                >
                  查看步骤详情
                </button>
              </div>
            </div>

            {bulkStatus.running || bulkStatus.discoveredCount > 0 ? (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                <div
                  className={`h-full transition-[width] duration-300 ease-out ${
                    bulkStatus.phase === 'failed'
                      ? 'bg-rose-500'
                      : (bulkStatus.classificationFailedCount ?? 0) > 0
                        ? 'bg-amber-500'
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

            {!bulkStatus.running && failedRetryCount > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/25 bg-rose-500/8 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
                <span className="min-w-0 truncate">
                  {bulkStatus.lastError || persistedFailedDocs[0]?.error || '大模型识别失败'}
                  {failedPreviewTitles ? `（${failedPreviewTitles}${failedRetryCount > 3 ? ` 等 ${failedRetryCount} 篇` : ''}）` : ''}
                </span>
                <Button
                  variant="danger"
                  size="xs"
                  disabled={retryingFailed || anyJobRunning}
                  onClick={() => void handleRetryFailedDocs()}
                >
                  <RotateCcw className="h-3 w-3" />
                  一键重试失败文档 ({failedRetryCount})
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Live Progress Banner: Stock Auto-Doc Re-Identification / Failed Retry */}
        {showReclassifyBanner && reclassifyStatus ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 space-y-1.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium min-w-0">
                {reclassifyStatus.running ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--brand)]" />
                ) : reclassifyStatus.phase === 'failed' || reclassifyStatus.failedCount > 0 ? (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                )}
                <span className="truncate">
                  {reclassifyStatus.phase === 'scanning'
                    ? reclassifyStatus.currentTitle || '正在统计文档…'
                    : reclassifyStatus.phase === 'classifying'
                      ? `${reclassifyStatus.mode === 'retry_failed' ? '正在重试失败文档' : '正在再识别存量自动文档'}：${reclassifyStatus.currentTitle || '分析中…'}`
                      : reclassifyStatus.phase === 'failed'
                        ? reclassifyStatus.lastError || '大模型识别失败'
                        : reclassifyStatus.failedCount > 0
                          ? `已完成部分识别，仍有 ${reclassifyStatus.failedCount} 篇大模型识别失败`
                          : reclassifyStatus.mode === 'retry_failed'
                            ? '失败文档重试已完成'
                            : '存量自动文档再识别已完成'}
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
                  <span className="font-medium text-rose-500">
                    识别失败 {reclassifyStatus.failedCount}
                  </span>
                ) : null}
              </div>
            </div>

            {reclassifyStatus.running || reclassifyStatus.totalCount > 0 ? (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                <div
                  className={`h-full transition-[width] duration-300 ease-out ${
                    reclassifyStatus.phase === 'failed'
                      ? 'bg-rose-500'
                      : reclassifyStatus.failedCount > 0
                        ? 'bg-amber-500'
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

            {!reclassifyStatus.running && failedRetryCount > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/25 bg-rose-500/8 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
                <span className="min-w-0 truncate">
                  {reclassifyStatus.lastError || persistedFailedDocs[0]?.error || '大模型识别失败'}
                  {failedPreviewTitles ? `（${failedPreviewTitles}${failedRetryCount > 3 ? ` 等 ${failedRetryCount} 篇` : ''}）` : ''}
                </span>
                <Button
                  variant="danger"
                  size="xs"
                  disabled={retryingFailed || anyJobRunning}
                  onClick={() => void handleRetryFailedDocs()}
                >
                  <RotateCcw className="h-3 w-3" />
                  一键重试失败文档 ({failedRetryCount})
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Persisted Failed-Docs Reminder Strip (survives page reload / server restart) */}
        {showStandaloneFailedBanner ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/25 bg-rose-500/8 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
              <span className="truncate">
                有 <strong>{failedRetryCount}</strong> 篇文档上次大模型识别失败（已留在原位）：
                {persistedFailedDocs[0]?.error || '大模型调用异常'}
                {failedPreviewTitles ? ` · ${failedPreviewTitles}${failedRetryCount > 3 ? ' 等' : ''}` : ''}
              </span>
            </div>
            <Button
              variant="danger"
              size="xs"
              disabled={retryingFailed || anyJobRunning}
              onClick={() => void handleRetryFailedDocs()}
            >
              <RotateCcw className="h-3 w-3" />
              一键重试失败文档 ({failedRetryCount})
            </Button>
          </div>
        ) : null}
      </section>

      {/* 3-Step Feishu Pull Docs Modal */}
      <FeishuPullDocsModal
        open={pullDialogOpen}
        onOpenChange={setPullDialogOpen}
        bulkStatus={bulkStatus}
        autoClassify={autoClassify}
        onToggleAutoClassify={next => void handleToggleAutoClassify(next)}
        force={bulkForce}
        onToggleForce={setBulkForce}
        retryingFailed={retryingFailed}
        onRetryFailed={handleRetryFailedDocs}
        onStarted={handlePullStarted}
      />

      {/* Stock Auto-Doc Re-Identification Confirmation Dialog */}
      <Dialog open={reclassifyDialogOpen} onOpenChange={setReclassifyDialogOpen}>
        <DialogContent className="max-w-md space-y-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-amber-500" />
              存量自动文档再识别
            </DialogTitle>
            <DialogDescription>
              直接基于本地已拉取的正文，严格调用大模型按当前业务文件夹目录重新筛选归类，无需重新连接飞书。
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 space-y-1">
              <div className="text-[11px] text-[var(--text-muted)]">可再识别（自动存量）</div>
              <div className="text-xl font-semibold tabular-nums text-[var(--text-primary)]">
                {pendingScanTotal}{' '}
                <span className="text-xs font-normal text-[var(--text-muted)]">篇</span>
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
            <li>• 符合对外客服/陪跑业务的文档：自动归类或调整到最贴合的子文件夹</li>
            <li>• 公司内部运营管理 SOP、会议纪要、热点日报、空白占位等：自动移入「已归档」</li>
            <li>• 模型接口异常时直接报错并保留原位（绝不降级规则乱猜），支持一键重试失败文档</li>
            <li>• 手动导入、手动移动、手动修改或手动归档/恢复的文档永远不受影响</li>
          </ul>

          {!llmConfigured ? (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                尚未配置对话大模型 API（Base URL / API Key / 模型名），请先前往「设置」完成配置后再执行识别。
              </span>
            </div>
          ) : !hasTargetFolders ? (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                当前除「未分类」外还没有业务文件夹，请先新建文件夹或点击工具栏「推荐分类」后再执行再识别。
              </span>
            </div>
          ) : null}

          <DialogFooter className="flex-wrap justify-between gap-2">
            <div>
              {failedRetryCount > 0 && llmConfigured && hasTargetFolders ? (
                <Button
                  variant="amber-soft"
                  size="sm"
                  disabled={retryingFailed || startingReclassify}
                  onClick={() => void handleRetryFailedDocs()}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  仅重试失败 ({failedRetryCount})
                </Button>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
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
                disabled={
                  startingReclassify || !llmConfigured || !hasTargetFolders || pendingScanTotal === 0
                }
                onClick={() => void handleConfirmReclassify()}
              >
                {startingReclassify ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {pendingScanTotal > 0 ? `开始再识别（${pendingScanTotal} 篇）` : '暂无可再识别文档'}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
