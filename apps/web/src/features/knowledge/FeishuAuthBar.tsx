import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FeishuQrAuthSession } from '@companion/protocol';
import {
  AlertCircle,
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  Loader2,
  QrCode,
  RefreshCw
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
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

  const [bulkForce, setBulkForce] = useState(false);
  const [startingQr, setStartingQr] = useState(false);
  const [qrSession, setQrSession] = useState<FeishuQrAuthSession | null>(null);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [savingAutoSync, setSavingAutoSync] = useState(false);

  const prevBulkRunningRef = useRef(false);
  const activeQrSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    activeQrSessionIdRef.current =
      qrModalOpen && qrSession?.status === 'pending' ? qrSession.sessionId : null;
  }, [qrModalOpen, qrSession]);

  useEffect(() => {
    return () => {
      if (activeQrSessionIdRef.current) {
        void companionApi.cancelFeishuQrAuth(activeQrSessionIdRef.current).catch(() => {});
      }
    };
  }, []);

  // Poll QR authorization status every 2s while modal is open & pending
  useEffect(() => {
    if (!qrModalOpen || !qrSession || qrSession.status !== 'pending') return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const latest = await companionApi.pollFeishuQrAuth(qrSession.sessionId);
          if (cancelled) return;
          setQrSession(latest);
          if (latest.status === 'authorized') {
            await qc.invalidateQueries({ queryKey: queryKeys.feishuAuth });
            toast.success(
              `飞书账号${latest.userName ? `（${latest.userName}）` : ''}扫码授权成功`
            );
          }
        } catch {
          // ignore transient polling error
        }
      })();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [qrModalOpen, qrSession, qc]);

  // Trigger toast & refresh knowledge when bulk sync finishes
  useEffect(() => {
    const isRunning = Boolean(bulkStatus?.running);
    if (prevBulkRunningRef.current && !isRunning && bulkStatus) {
      void invalidateKnowledge();
      if (bulkStatus.phase === 'completed') {
        toast.success('飞书文档同步完成', {
          description: `发现 ${bulkStatus.discoveredCount} 篇 · 更新 ${bulkStatus.syncedCount} 篇 · 跳过 ${bulkStatus.skippedCount} 篇${bulkStatus.failedCount > 0 ? ` · 失败 ${bulkStatus.failedCount} 篇` : ''}`
        });
      } else if (bulkStatus.phase === 'failed' && bulkStatus.lastError) {
        toast.error(`飞书同步失败：${bulkStatus.lastError}`);
      }
    }
    prevBulkRunningRef.current = isRunning;
  }, [bulkStatus, invalidateKnowledge]);

  async function handleStartQrAuth() {
    setStartingQr(true);
    try {
      const session = await companionApi.startFeishuQrAuth();
      setQrSession(session);
      setQrModalOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起飞书扫码授权失败');
    } finally {
      setStartingQr(false);
    }
  }

  function handleCloseQrModal(open: boolean) {
    if (!open) {
      if (qrSession?.status === 'pending') {
        void companionApi.cancelFeishuQrAuth(qrSession.sessionId).catch(() => {});
      }
      setQrModalOpen(false);
      setQrSession(null);
    } else {
      setQrModalOpen(true);
    }
  }

  async function handleStartBulkSync() {
    try {
      const status = await companionApi.startFeishuBulkSync({ force: bulkForce });
      qc.setQueryData(queryKeys.feishuBulkSync, status);
      prevBulkRunningRef.current = status.running;
      toast.info('已开始扫描飞书文档', {
        description: '新文档将统一放入「未分类」文件夹，已归档文档自动跳过'
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启动全量同步失败');
    }
  }

  async function handleToggleAutoSync(nextEnabled: boolean) {
    setSavingAutoSync(true);
    try {
      const status = await companionApi.updateFeishuAutoSyncConfig({ enabled: nextEnabled });
      qc.setQueryData(queryKeys.feishuBulkSync, status);
      toast.success(
        nextEnabled ? '已开启每 15 分钟自动增量同步' : '已关闭定时自动同步'
      );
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
    bulkStatus && bulkStatus.discoveredCount > 0
      ? Math.min(100, Math.round((bulkProcessed / bulkStatus.discoveredCount) * 100))
      : bulkStatus?.phase === 'completed'
        ? 100
        : 0;

  const fullyAuthorized = Boolean(feishuAuth?.userAuthorized && feishuAuth?.hasDocsScopes);

  return (
    <>
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-4 py-3 shadow-[var(--shadow-xs)] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand)]">
              <QrCode className="h-3.5 w-3.5" />
            </div>
            <span className="text-xs font-semibold text-[var(--text-primary)]">飞书云文档同步</span>

            {feishuAuth ? (
              fullyAuthorized ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" />
                  已授权{feishuAuth.userName ? ` · ${feishuAuth.userName}` : ''}（
                  {feishuAuth.driver === 'lark-cli' ? '本机 CLI' : 'OpenAPI'}）
                </span>
              ) : feishuAuth.driver === 'disabled' ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  <AlertCircle className="h-3 w-3" />
                  未启用飞书通道
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  <AlertCircle className="h-3 w-3" />
                  {feishuAuth.userAuthorized ? '缺少文档/Wiki 权限' : '待扫码授权'}
                </span>
              )
            ) : null}

            <span className="hidden text-[11px] text-[var(--text-muted)] xl:inline">
              新文档默认放入「未分类」· 已归档自动跳过
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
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
              variant={fullyAuthorized ? 'soft' : 'primary'}
              size="sm"
              disabled={startingQr || feishuAuth?.driver === 'disabled'}
              onClick={() => void handleStartQrAuth()}
            >
              {startingQr ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <QrCode className="h-3.5 w-3.5" />
              )}
              {fullyAuthorized ? '重新扫码' : feishuAuth?.userAuthorized ? '扫码补权' : '飞书扫码授权'}
            </Button>

            <Button
              variant={fullyAuthorized ? 'primary' : 'secondary'}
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
              {bulkStatus?.running ? '同步中…' : '一键拉取全部文档'}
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
                    ? '正在扫描飞书全部可访问文档…'
                    : bulkStatus.phase === 'syncing'
                      ? `正在同步：${bulkStatus.currentTitle || '解析中'}`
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

      {/* Accessible Radix Dialog QR Auth Modal */}
      <Dialog open={qrModalOpen && Boolean(qrSession)} onOpenChange={handleCloseQrModal}>
        <DialogContent className="max-w-md space-y-4">
          <DialogHeader>
            <DialogTitle>飞书手机端扫码授权</DialogTitle>
            <DialogDescription>
              打开手机飞书扫一扫，确认授予文档、知识库（Wiki）、云盘与消息只读权限
            </DialogDescription>
          </DialogHeader>

          {qrSession?.status === 'authorized' ? (
            <div className="flex flex-col items-center space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-500/8 p-6 text-center">
              <CheckCircle2 className="h-11 w-11 text-emerald-500" />
              <div className="space-y-1">
                <div className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                  飞书授权成功{qrSession.userName ? `（${qrSession.userName}）` : ''}
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  授权凭证已自动保存，点击下方即可开始拉取文档到「未分类」文件夹。
                </p>
              </div>
              <div className="flex w-full gap-2 pt-2">
                <Button
                  variant="secondary"
                  className="flex-1"
                  onClick={() => handleCloseQrModal(false)}
                >
                  稍后再拉取
                </Button>
                <Button
                  variant="primary"
                  className="flex-1"
                  onClick={() => {
                    handleCloseQrModal(false);
                    void handleStartBulkSync();
                  }}
                >
                  <CloudDownload className="h-3.5 w-3.5" />
                  立即拉取文档
                </Button>
              </div>
            </div>
          ) : qrSession ? (
            <div className="flex flex-col items-center space-y-3.5">
              <div className="rounded-2xl border border-stone-200 bg-white p-3.5 shadow-[var(--shadow-xs)]">
                <img
                  src={qrSession.qrCodeDataUrl}
                  alt="飞书授权二维码"
                  className="h-52 w-52 object-contain"
                />
              </div>

              {qrSession.userCode ? (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1 text-xs">
                  <span className="text-[var(--text-muted)]">验证码：</span>
                  <span className="font-mono font-semibold tracking-wider">
                    {qrSession.userCode}
                  </span>
                </div>
              ) : null}

              <div className="flex items-center gap-1.5 text-xs">
                {qrSession.status === 'pending' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--brand)]" />
                    <span className="text-[var(--text-secondary)]">
                      {qrSession.message || '等待手机飞书扫码确认…'}
                    </span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3.5 w-3.5 text-rose-500" />
                    <span className="text-rose-500">
                      {qrSession.message || '二维码已失效，请重新生成'}
                    </span>
                  </>
                )}
              </div>

              <div className="flex w-full items-center justify-between gap-2 pt-1 text-xs">
                <a
                  href={qrSession.verificationUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[var(--brand)] hover:underline"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  在浏览器直接打开授权页
                </a>

                {qrSession.status !== 'pending' ? (
                  <Button
                    variant="primary"
                    size="xs"
                    disabled={startingQr}
                    onClick={() => void handleStartQrAuth()}
                  >
                    <RefreshCw className="h-3 w-3" />
                    刷新二维码
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
