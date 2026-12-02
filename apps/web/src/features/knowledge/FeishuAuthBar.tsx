import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, CloudDownload, Loader2, QrCode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { triggerGlobalFeishuQrAuth } from '../../components/layout/FeishuTopBarAuth';
import { Button } from '../../components/ui/button';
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

  const [bulkForce, setBulkForce] = useState(false);
  const [autoClassify, setAutoClassify] = useState(true);
  const [savingAutoSync, setSavingAutoSync] = useState(false);
  const prevBulkRunningRef = useRef(false);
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
        const failedPart =
          bulkStatus.failedCount > 0 ? ` · 失败 ${bulkStatus.failedCount} 篇` : '';
        toast.success('飞书文档同步完成', {
          description: `发现 ${bulkStatus.discoveredCount} 篇 · 更新 ${bulkStatus.syncedCount} 篇 · 跳过 ${bulkStatus.skippedCount} 篇${classifiedPart}${failedPart}`
        });
      } else if (bulkStatus.phase === 'failed' && bulkStatus.lastError) {
        toast.error(`飞书同步失败：${bulkStatus.lastError}`);
      }
    }
    prevBulkRunningRef.current = isRunning;
  }, [bulkStatus, invalidateKnowledge]);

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
          ? '拉取完成后将自动按当前文件夹分类存放，已手动归类或归档的文档保持不变'
          : '新文档将统一放入「未分类」文件夹，已归档文档自动跳过'
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启动全量同步失败');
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

  const fullyAuthorized = Boolean(feishuAuth?.userAuthorized && feishuAuth?.hasDocsScopes);

  return (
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
            title="拉取完成后按知识库当前已有文件夹自动归类未分类文档，已手动分类和已归档文档不受影响"
          >
            <input
              type="checkbox"
              checked={autoClassify}
              onChange={e => void handleToggleAutoClassify(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[var(--brand)]"
            />
            自动按文件夹归类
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
            variant="primary"
            size="sm"
            disabled={
              Boolean(bulkStatus?.running) ||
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
                ? '归类中…'
                : '同步中…'
              : '一键拉取文档'}
          </Button>
        </div>
      </div>

      {/* Live Progress Banner */}
      {bulkStatus && bulkStatus.phase !== 'idle' ? (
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
                      ? `正在按现有文件夹自动归类：${bulkStatus.currentTitle || '分析中…'}`
                      : bulkStatus.phase === 'completed'
                        ? '上次同步已完成'
                        : `同步出错：${bulkStatus.lastError || '未知错误'}`}
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] tabular-nums text-[var(--text-muted)]">
              <span>发现 {bulkStatus.discoveredCount}</span>
              <span className="text-emerald-600 dark:text-emerald-400">
                更新 {bulkStatus.syncedCount}
              </span>
              <span>跳过 {bulkStatus.skippedCount}</span>
              {bulkStatus.classifiedCount > 0 ? (
                <span className="text-[var(--brand)]">归类 {bulkStatus.classifiedCount}</span>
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
    </section>
  );
}
