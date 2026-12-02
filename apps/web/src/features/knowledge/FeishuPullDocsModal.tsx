import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FeishuBulkDocSyncStatus } from '@companion/protocol';
import {
  AlertCircle,
  Archive,
  Check,
  CheckCircle2,
  CloudDownload,
  Cpu,
  FileText,
  FolderTree,
  Image as ImageIcon,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Video
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog';
import { queryKeys } from '../../lib/query-client';
import { cn } from '../../lib/utils';

type PullMode = 'all' | 'selected';
type StepState = 'pending' | 'active' | 'done' | 'skipped' | 'error';

function formatCacheAge(cachedAt: string | null | undefined): string {
  if (!cachedAt) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(cachedAt)) / 1000));
  if (!Number.isFinite(diffSec)) return '';
  if (diffSec < 60) return '刚刚更新';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前更新`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前更新`;
  return `${Math.floor(hours / 24)} 天前更新`;
}

function parseManualDocRefs(rawText: string): string[] {
  const parts = rawText
    .split(/[\n,，;；\s]+/)
    .map(s => s.trim())
    .filter(Boolean);
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of parts) {
    if (seen.has(item)) continue;
    seen.add(item);
    deduped.push(item);
  }
  return deduped;
}

function StepBadge({ index, state }: { index: number; state: StepState }) {
  if (state === 'active') {
    return (
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--brand)] text-white shadow-xs">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      </span>
    );
  }
  if (state === 'done') {
    return (
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white">
        <Check className="h-3.5 w-3.5" />
      </span>
    );
  }
  if (state === 'error') {
    return (
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-500 text-white">
        <AlertCircle className="h-3.5 w-3.5" />
      </span>
    );
  }
  if (state === 'skipped') {
    return (
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[11px] font-semibold text-[var(--text-muted)]">
        {index}
      </span>
    );
  }
  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] text-[11px] font-semibold text-[var(--text-secondary)]">
      {index}
    </span>
  );
}

function StepStatusLabel({ state }: { state: StepState }) {
  if (state === 'active') {
    return (
      <span className="rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--brand)]">
        执行中
      </span>
    );
  }
  if (state === 'done') {
    return (
      <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
        已完成
      </span>
    );
  }
  if (state === 'error') {
    return (
      <span className="rounded-full bg-rose-500/12 px-2 py-0.5 text-[10.5px] font-medium text-rose-700 dark:text-rose-300">
        存在异常
      </span>
    );
  }
  if (state === 'skipped') {
    return (
      <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
        已跳过
      </span>
    );
  }
  return (
    <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
      待执行
    </span>
  );
}

export function FeishuPullDocsModal({
  open,
  onOpenChange,
  bulkStatus,
  autoClassify,
  onToggleAutoClassify,
  force,
  onToggleForce,
  retryingFailed,
  onRetryFailed,
  onStarted
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bulkStatus: FeishuBulkDocSyncStatus | undefined;
  autoClassify: boolean;
  onToggleAutoClassify: (next: boolean) => void;
  force: boolean;
  onToggleForce: (next: boolean) => void;
  retryingFailed: boolean;
  onRetryFailed: () => Promise<void>;
  onStarted: (status: FeishuBulkDocSyncStatus) => void;
}) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<PullMode>('all');
  const [forceRefreshingList, setForceRefreshingList] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [onlyUnsynced, setOnlyUnsynced] = useState(false);
  const [selectedRefs, setSelectedRefs] = useState<Set<string>>(() => new Set());
  const [manualLinksText, setManualLinksText] = useState('');
  const [starting, setStarting] = useState(false);
  const [showProgressView, setShowProgressView] = useState(false);

  const isRunning = Boolean(bulkStatus?.running);

  // Warm up / read cached Feishu doc directory as soon as the modal opens (instant on cache hit)
  const {
    data: discoverData,
    isLoading: loadingDiscoverInitial,
    error: discoverQueryError,
    refetch: refetchDiscover
  } = useQuery({
    queryKey: queryKeys.feishuDiscoverDocs,
    queryFn: () => companionApi.discoverFeishuDocs({ limit: 300, refresh: false }),
    enabled: open,
    staleTime: 60_000,
    refetchInterval: query => (query.state.data?.refreshing ? 2500 : false)
  });

  const discoverDocs = discoverData?.docs ?? [];
  const discoverError =
    discoverQueryError instanceof Error ? discoverQueryError.message : '';

  // If a run is active when opening the dialog, reflect its mode and show live progress
  useEffect(() => {
    if (!open) return;
    if (bulkStatus?.running) {
      setMode(bulkStatus.mode === 'selected' ? 'selected' : 'all');
      setShowProgressView(true);
    }
  }, [open, bulkStatus?.running, bulkStatus?.mode]);

  async function handleForceRefreshDocs() {
    setForceRefreshingList(true);
    try {
      const fresh = await companionApi.discoverFeishuDocs({ limit: 300, refresh: true });
      qc.setQueryData(queryKeys.feishuDiscoverDocs, fresh);
      toast.success(`已刷新飞书目录（共 ${fresh.docs.length} 篇）`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '刷新飞书文档列表失败');
    } finally {
      setForceRefreshingList(false);
    }
  }

  const filteredDocs = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return discoverDocs.filter(doc => {
      if (onlyUnsynced && doc.alreadySynced) return false;
      if (!q) return true;
      const inTitle = doc.title.toLowerCase().includes(q);
      const inPath = doc.folderPath.join(' / ').toLowerCase().includes(q);
      const inToken = doc.docToken.toLowerCase().includes(q);
      return inTitle || inPath || inToken;
    });
  }, [discoverDocs, searchText, onlyUnsynced]);

  const manualRefs = useMemo(() => parseManualDocRefs(manualLinksText), [manualLinksText]);

  const combinedSelectedRefs = useMemo(() => {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const ref of selectedRefs) {
      if (!seen.has(ref)) {
        seen.add(ref);
        merged.push(ref);
      }
    }
    for (const ref of manualRefs) {
      if (!seen.has(ref)) {
        seen.add(ref);
        merged.push(ref);
      }
    }
    return merged;
  }, [selectedRefs, manualRefs]);

  function toggleDocRef(ref: string) {
    setSelectedRefs(prev => {
      const next = new Set(prev);
      if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });
  }

  function selectAllFiltered() {
    setSelectedRefs(prev => {
      const next = new Set(prev);
      for (const doc of filteredDocs) {
        next.add(doc.docRef);
      }
      return next;
    });
  }

  function clearSelected() {
    setSelectedRefs(new Set());
  }

  async function handleStart() {
    if (mode === 'selected' && combinedSelectedRefs.length === 0) {
      toast.error('请先勾选或粘贴至少一篇要拉取的飞书文档');
      return;
    }
    setStarting(true);
    try {
      const status = await companionApi.startFeishuBulkSync({
        mode,
        docRefs: mode === 'selected' ? combinedSelectedRefs : [],
        force,
        autoClassify
      });
      setShowProgressView(true);
      onStarted(status);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启动飞书文档拉取失败');
    } finally {
      setStarting(false);
    }
  }

  // ==================== 3-STEP PIPELINE STATE COMPUTATION ====================
  const phase = bulkStatus?.phase ?? 'idle';
  const hasActiveOrRecentRun =
    showProgressView || isRunning || (phase !== 'idle' && Boolean(bulkStatus?.lastFinishedAt));

  const effectiveAutoClassify = isRunning
    ? Boolean(bulkStatus?.autoClassifyEnabled)
    : autoClassify;

  const step1State: StepState = !hasActiveOrRecentRun
    ? 'pending'
    : isRunning && (phase === 'discovering' || phase === 'fetching' || phase === 'syncing')
      ? 'active'
      : phase === 'classifying' || phase === 'embedding' || phase === 'completed'
        ? (bulkStatus?.fetchFailedCount ?? 0) > 0 && (bulkStatus?.fetchedCount ?? 0) === 0
          ? 'error'
          : 'done'
        : phase === 'failed'
          ? (bulkStatus?.fetchedCount ?? 0) > 0
            ? 'done'
            : 'error'
          : 'pending';

  // Step 2: AI classification & archiving useless docs BEFORE media download / embedding
  const step2State: StepState = !effectiveAutoClassify
    ? 'skipped'
    : !hasActiveOrRecentRun
      ? 'pending'
      : isRunning && phase === 'classifying'
        ? 'active'
        : !isRunning && (bulkStatus?.classificationFailedCount ?? 0) > 0
          ? 'error'
          : phase === 'embedding' || phase === 'completed'
            ? 'done'
            : phase === 'failed' && (bulkStatus?.fetchedCount ?? 0) > 0
              ? 'error'
              : 'pending';

  // Step 3: Media download + Embedding ONLY for active non-archived docs
  const step3State: StepState = !hasActiveOrRecentRun
    ? 'pending'
    : isRunning && phase === 'embedding'
      ? 'active'
      : phase === 'completed'
        ? (bulkStatus?.embedFailedCount ?? 0) > 0 && (bulkStatus?.embeddedDocsCount ?? 0) === 0
          ? 'error'
          : 'done'
        : phase === 'failed'
          ? (bulkStatus?.embeddedDocsCount ?? 0) > 0
            ? 'done'
            : (bulkStatus?.embedFailedCount ?? 0) > 0
              ? 'error'
              : 'pending'
          : 'pending';

  const step1Processed =
    (bulkStatus?.fetchedCount ?? 0) +
    (bulkStatus?.skippedCount ?? 0) +
    (bulkStatus?.fetchFailedCount ?? 0);
  const step1Percent =
    step1State === 'done'
      ? 100
      : phase === 'discovering'
        ? 18
        : (bulkStatus?.discoveredCount ?? 0) > 0
          ? Math.min(100, Math.max(8, Math.round((step1Processed / bulkStatus!.discoveredCount) * 100)))
          : 0;

  const step2Percent =
    step2State === 'done'
      ? 100
      : (bulkStatus?.classifyTotalDocs ?? 0) > 0
        ? Math.min(
            100,
            Math.max(
              10,
              Math.round(
                ((bulkStatus?.classifyProcessedCount ?? 0) / bulkStatus!.classifyTotalDocs) * 100
              )
            )
          )
        : step2State === 'active'
          ? 18
          : 0;

  const step3Processed =
    (bulkStatus?.embeddedDocsCount ?? 0) + (bulkStatus?.embedFailedCount ?? 0);
  const step3Percent =
    step3State === 'done'
      ? 100
      : (bulkStatus?.embedTotalDocs ?? 0) > 0
        ? Math.min(100, Math.max(8, Math.round((step3Processed / bulkStatus!.embedTotalDocs) * 100)))
        : step3State === 'active'
          ? 15
          : 0;

  const mediaTotal = bulkStatus?.mediaTotalCount ?? 0;
  const mediaReady = (bulkStatus?.mediaDownloadedCount ?? 0) + (bulkStatus?.mediaCachedCount ?? 0);
  const clsFailedCount = bulkStatus?.classificationFailedCount ?? 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl space-y-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CloudDownload className="h-4 w-4 text-[var(--brand)]" />
            <span>拉取飞书云文档</span>
            {isRunning ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--brand)]">
                <Loader2 className="h-3 w-3 animate-spin" />
                执行中
              </span>
            ) : hasActiveOrRecentRun && phase === 'completed' && clsFailedCount === 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                已完成
              </span>
            ) : null}
          </DialogTitle>
          <DialogDescription>
            支持一键拉取全部或指定单个/多个文档，按「拉取文档正文 → AI 分类存放与无用归档 → 有效文档图片/视频与 Embedding 向量化」三步依次执行，自动跳过无用文档的素材下载与向量开销。
          </DialogDescription>
        </DialogHeader>

        {/* Scope Mode Switcher */}
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-1">
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setMode('all')}
              className={cn(
                'pressable flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60',
                mode === 'all'
                  ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              <CloudDownload className="h-3.5 w-3.5" />
              一键拉取全部文档
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setMode('selected')}
              className={cn(
                'pressable flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60',
                mode === 'selected'
                  ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              <FileText className="h-3.5 w-3.5" />
              指定文档拉取（单个 / 多个）
              {combinedSelectedRefs.length > 0 ? (
                <span className="rounded-full bg-[var(--brand-soft)] px-1.5 py-0.2 text-[10.5px] font-semibold text-[var(--brand)] tabular-nums">
                  {combinedSelectedRefs.length}
                </span>
              ) : null}
            </button>
          </div>

          {/* Selected Mode Picker: Browse & Check + Paste Links */}
          {mode === 'selected' && !isRunning ? (
            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={searchText}
                    onChange={e => setSearchText(e.target.value)}
                    placeholder="搜索飞书文档标题、知识库目录或 Token…"
                    className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] pl-8 pr-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--brand)] focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[11px] text-[var(--text-secondary)] select-none">
                    <input
                      type="checkbox"
                      checked={onlyUnsynced}
                      onChange={e => setOnlyUnsynced(e.target.checked)}
                      className="h-3 w-3 rounded accent-[var(--brand)]"
                    />
                    仅未同步
                  </label>
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={forceRefreshingList || loadingDiscoverInitial}
                    onClick={() => void handleForceRefreshDocs()}
                    title="强制重新并发扫描飞书最新目录并更新本地缓存"
                  >
                    <RefreshCw
                      className={cn(
                        'h-3 w-3',
                        (forceRefreshingList || discoverData?.refreshing) && 'animate-spin'
                      )}
                    />
                    {forceRefreshingList ? '刷新中' : '刷新'}
                  </Button>
                </div>
              </div>

              {/* Selectable Document List */}
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--text-muted)]">
                  <div className="flex items-center gap-2">
                    <span>
                      可访问文档 {discoverDocs.length} 篇
                      {searchText || onlyUnsynced ? `（当前匹配 ${filteredDocs.length} 篇）` : ''}
                    </span>
                    {discoverData?.refreshing ? (
                      <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--brand)]">
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        后台同步最新目录…
                      </span>
                    ) : discoverData?.cachedAt ? (
                      <span className="text-[10.5px] text-[var(--text-muted)]/85">
                        · {formatCacheAge(discoverData.cachedAt)}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectAllFiltered}
                      disabled={filteredDocs.length === 0}
                      className="text-[var(--brand)] hover:underline disabled:opacity-40"
                    >
                      全选当前
                    </button>
                    <button
                      type="button"
                      onClick={clearSelected}
                      disabled={selectedRefs.size === 0}
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-40"
                    >
                      清空勾选
                    </button>
                  </div>
                </div>

                {loadingDiscoverInitial && discoverDocs.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--text-muted)]">
                    <Loader2 className="h-4 w-4 animate-spin text-[var(--brand)]" />
                    首次并发扫描飞书 Wiki 与云盘目录（扫描后自动缓存秒开）…
                  </div>
                ) : discoverError && discoverDocs.length === 0 ? (
                  <div className="flex items-center justify-between gap-2 px-3 py-4 text-xs text-rose-600 dark:text-rose-400">
                    <span className="flex items-center gap-1.5">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      {discoverError}
                    </span>
                    <Button variant="secondary" size="xs" onClick={() => void refetchDiscover()}>
                      重试
                    </Button>
                  </div>
                ) : filteredDocs.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                    {discoverDocs.length === 0
                      ? '未扫描到飞书文档，您仍可在下方直接粘贴飞书文档链接'
                      : '没有匹配当前筛选条件的文档'}
                  </div>
                ) : (
                  <div className="max-h-[180px] divide-y divide-[var(--border-subtle)] overflow-y-auto">
                    {filteredDocs.map(doc => {
                      const checked = selectedRefs.has(doc.docRef);
                      return (
                        <label
                          key={doc.docToken}
                          className={cn(
                            'flex cursor-pointer items-center gap-2.5 px-2.5 py-2 text-xs transition-colors hover:bg-[var(--surface-hover)]',
                            checked && 'bg-[var(--brand-soft)]/45'
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDocRef(doc.docRef)}
                            className="h-3.5 w-3.5 shrink-0 rounded accent-[var(--brand)]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-[var(--text-primary)]">
                              {doc.title}
                            </div>
                            {doc.folderPath.length > 0 ? (
                              <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                {doc.folderPath.join(' / ')}
                              </div>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] uppercase text-[var(--text-muted)]">
                              {doc.docType}
                            </span>
                            {doc.archived ? (
                              <span className="rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                                已归档
                              </span>
                            ) : doc.alreadySynced ? (
                              <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                                已同步
                              </span>
                            ) : null}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Direct URL / Token Input */}
              <div className="space-y-1">
                <label className="flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1">
                    <Link2 className="h-3 w-3 text-[var(--text-muted)]" />
                    或直接粘贴单个 / 多个飞书文档链接（每行一条）
                  </span>
                  {manualRefs.length > 0 ? (
                    <span className="text-[10.5px] text-[var(--brand)]">
                      已识别 {manualRefs.length} 条链接
                    </span>
                  ) : null}
                </label>
                <textarea
                  rows={2}
                  value={manualLinksText}
                  onChange={e => setManualLinksText(e.target.value)}
                  placeholder={'https://xxx.feishu.cn/docx/xxxx\nhttps://xxx.feishu.cn/wiki/yyyy'}
                  className="w-full resize-none rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/75 focus:border-[var(--brand)] focus:outline-none"
                />
              </div>
            </div>
          ) : null}
        </div>

        {/* ==================== 3-STEP PIPELINE CARD ==================== */}
        <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/75 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              三步同步流水线
            </span>
            {bulkStatus?.multimodalEnabled ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--brand)]">
                <Sparkles className="h-3 w-3" />
                原生多模态向量已就绪（图文 + ≤200MB 视频）
              </span>
            ) : (
              <span className="text-[10.5px] text-[var(--text-muted)]">
                当前为纯文本向量模型（切至 qwen3-vl-embedding 自动启用图文视频融合向量）
              </span>
            )}
          </div>

          <div className="space-y-2">
            {/* STEP 1: FETCH DOC MARKDOWN */}
            <div
              className={cn(
                'rounded-xl border px-3 py-2.5 transition-colors',
                step1State === 'active'
                  ? 'border-[var(--brand)]/50 bg-[var(--surface-card)] shadow-[var(--shadow-xs)]'
                  : 'border-[var(--border-subtle)] bg-[var(--surface-card)]/75'
              )}
            >
              <div className="flex items-start gap-2.5">
                <StepBadge index={1} state={step1State} />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                      <CloudDownload className="h-3.5 w-3.5 text-[var(--brand)]" />
                      第一步：拉取飞书文档正文
                    </div>
                    <StepStatusLabel state={step1State} />
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {step1State === 'active'
                      ? phase === 'discovering'
                        ? bulkStatus?.currentTitle || '正在扫描飞书知识库与云盘文档…'
                        : `正在拉取：${bulkStatus?.currentTitle || '解析文档正文…'}`
                      : '拉取目标飞书文档 Markdown 正文与结构，供下一步大模型筛选业务相关性。'}
                  </p>

                  {hasActiveOrRecentRun && (step1State === 'active' || step1State === 'done' || step1State === 'error') ? (
                    <>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                        <div
                          className={cn(
                            'h-full transition-[width] duration-300 ease-out',
                            step1State === 'error'
                              ? 'bg-rose-500'
                              : step1State === 'done'
                                ? 'bg-emerald-500'
                                : 'bg-[var(--brand)]'
                          )}
                          style={{ width: `${step1Percent}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
                        <span>
                          目标 <strong>{bulkStatus?.discoveredCount ?? 0}</strong> 篇
                        </span>
                        <span className="text-emerald-600 dark:text-emerald-400">
                          已拉取 <strong>{bulkStatus?.fetchedCount ?? 0}</strong>
                        </span>
                        {(bulkStatus?.skippedCount ?? 0) > 0 ? (
                          <span className="text-[var(--text-muted)]">
                            跳过 {bulkStatus?.skippedCount}
                          </span>
                        ) : null}
                        {(bulkStatus?.fetchFailedCount ?? 0) > 0 ? (
                          <span className="text-rose-500">
                            失败 {bulkStatus?.fetchFailedCount}
                          </span>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            </div>

            {/* STEP 2: AI CLASSIFICATION & ARCHIVING */}
            <div
              className={cn(
                'rounded-xl border px-3 py-2.5 transition-colors',
                step2State === 'active'
                  ? 'border-[var(--brand)]/50 bg-[var(--surface-card)] shadow-[var(--shadow-xs)]'
                  : 'border-[var(--border-subtle)] bg-[var(--surface-card)]/75'
              )}
            >
              <div className="flex items-start gap-2.5">
                <StepBadge index={2} state={step2State} />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                      <FolderTree className="h-3.5 w-3.5 text-amber-500" />
                      第二步：AI 分类存放 &amp; 无用文档归档
                    </div>
                    <StepStatusLabel state={step2State} />
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {step2State === 'skipped'
                      ? '已关闭自动筛选归类，所有文档将统一放入「未分类」并进入下一步向量化。'
                      : step2State === 'active'
                        ? `正在识别：${bulkStatus?.currentTitle || '大模型判断业务归属中…'}`
                        : '先由大模型将业务文档分配到对应目录，并将内部杂项、会议纪要、空白占位等无用文档直接归档，避免浪费后续素材下载与向量费用。'}
                  </p>

                  {hasActiveOrRecentRun &&
                  step2State !== 'skipped' &&
                  (step2State === 'active' || step2State === 'done' || step2State === 'error') ? (
                    <>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                        <div
                          className={cn(
                            'h-full transition-[width] duration-300 ease-out',
                            step2State === 'error'
                              ? 'bg-rose-500'
                              : step2State === 'done'
                                ? 'bg-emerald-500'
                                : 'bg-amber-500'
                          )}
                          style={{ width: `${step2Percent}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
                        <span>
                          已识别 <strong>{bulkStatus?.classifyProcessedCount ?? 0}</strong>/
                          {bulkStatus?.classifyTotalDocs ?? 0}
                        </span>
                        <span className="text-[var(--brand)]">
                          归类存放 <strong>{bulkStatus?.classifiedCount ?? 0}</strong>
                        </span>
                        <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                          <Archive className="h-3 w-3" />
                          无用归档 <strong>{bulkStatus?.archivedCount ?? 0}</strong>
                        </span>
                        {clsFailedCount > 0 ? (
                          <span className="font-medium text-rose-500">
                            识别失败 {clsFailedCount}
                          </span>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            </div>

            {/* STEP 3: MEDIA DOWNLOAD + EMBEDDING (ACTIVE DOCS ONLY) */}
            <div
              className={cn(
                'rounded-xl border px-3 py-2.5 transition-colors',
                step3State === 'active'
                  ? 'border-[var(--brand)]/50 bg-[var(--surface-card)] shadow-[var(--shadow-xs)]'
                  : 'border-[var(--border-subtle)] bg-[var(--surface-card)]/75'
              )}
            >
              <div className="flex items-start gap-2.5">
                <StepBadge index={3} state={step3State} />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                      <Cpu className="h-3.5 w-3.5 text-indigo-500" />
                      第三步：有效文档图片/视频下载 &amp; Embedding 向量化
                    </div>
                    <StepStatusLabel state={step3State} />
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {step3State === 'active'
                      ? `正在处理：${bulkStatus?.currentTitle || '下载图片/视频素材并生成向量…'}`
                      : bulkStatus?.multimodalEnabled
                        ? '仅对通过筛选的有效业务文档下载图片、画板与 ≤200MB 视频，执行原生多模态融合向量编码并入库。'
                        : '仅对通过筛选的有效业务文档缓存图片/视频素材并批量生成向量索引入库。'}
                  </p>

                  {hasActiveOrRecentRun && (step3State === 'active' || step3State === 'done' || step3State === 'error') ? (
                    <>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                        <div
                          className={cn(
                            'h-full transition-[width] duration-300 ease-out',
                            step3State === 'error'
                              ? 'bg-rose-500'
                              : step3State === 'done'
                                ? 'bg-emerald-500'
                                : 'bg-indigo-500'
                          )}
                          style={{ width: `${step3Percent}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
                        <span>
                          有效文档 <strong>{bulkStatus?.embeddedDocsCount ?? 0}</strong>/
                          {bulkStatus?.embedTotalDocs ?? 0}
                        </span>
                        {(bulkStatus?.embedSkippedArchivedCount ?? 0) > 0 ? (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            已省去 {bulkStatus?.embedSkippedArchivedCount} 篇归档文档向量
                          </span>
                        ) : null}
                        <span>
                          分块 <strong>{bulkStatus?.embeddedChunksCount ?? 0}</strong>
                        </span>
                        {mediaTotal > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <ImageIcon className="h-3 w-3 text-[var(--brand)]" />
                            素材 {mediaReady}/{mediaTotal}
                            {(bulkStatus?.mediaSkippedOverLimitCount ?? 0) > 0
                              ? `（超200MB跳过 ${bulkStatus?.mediaSkippedOverLimitCount}）`
                              : ''}
                          </span>
                        ) : null}
                        {(bulkStatus?.multimodalChunksCount ?? 0) > 0 ? (
                          <span className="text-[var(--brand)]">
                            多模态融合 <strong>{bulkStatus?.multimodalChunksCount}</strong> 块
                          </span>
                        ) : null}
                        {(bulkStatus?.embeddedImagesCount ?? 0) > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <ImageIcon className="h-3 w-3 text-emerald-500" />
                            图/画板 {bulkStatus?.embeddedImagesCount}
                          </span>
                        ) : null}
                        {(bulkStatus?.embeddedVideosCount ?? 0) > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <Video className="h-3 w-3 text-violet-500" />
                            视频 {bulkStatus?.embeddedVideosCount}
                          </span>
                        ) : null}
                        {(bulkStatus?.embedFailedCount ?? 0) > 0 ? (
                          <span className="text-rose-500">
                            失败 {bulkStatus?.embedFailedCount}
                          </span>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          {/* Error / Retry Box inside Modal */}
          {hasActiveOrRecentRun && !isRunning && bulkStatus?.lastError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/25 bg-rose-500/8 px-3 py-2 text-[11px] text-rose-700 dark:text-rose-300">
              <span className="min-w-0 flex-1 break-words">{bulkStatus.lastError}</span>
              {clsFailedCount > 0 ? (
                <Button
                  variant="danger"
                  size="xs"
                  disabled={retryingFailed}
                  onClick={() => void onRetryFailed()}
                >
                  {retryingFailed ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3 w-3" />
                  )}
                  一键重试失败 ({clsFailedCount})
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Options Row */}
        {!isRunning ? (
          <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
            <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
              <input
                type="checkbox"
                checked={autoClassify}
                onChange={e => onToggleAutoClassify(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--brand)]"
              />
              启用第 2 步：AI 分类存放与无用文档归档（跳过归档文档向量化）
            </label>
            <label
              className="inline-flex cursor-pointer items-center gap-1.5 select-none"
              title="忽略远程更新时间缓存，强制重新下载并重新生成向量索引"
            >
              <input
                type="checkbox"
                checked={force}
                onChange={e => onToggleForce(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--brand)]"
              />
              强制覆盖重新拉取
            </label>
          </div>
        ) : null}

        <DialogFooter className="flex-wrap justify-between gap-2 pt-1">
          <div className="text-[11px] text-[var(--text-muted)]">
            {isRunning
              ? '关闭弹窗后任务会在后台继续执行，可在顶部进度条随时查看'
              : mode === 'selected'
                ? `已指定 ${combinedSelectedRefs.length} 篇飞书文档`
                : '将扫描当前飞书账号可访问的全部 Wiki 与云盘文档'}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
              {isRunning ? '后台运行' : hasActiveOrRecentRun && phase === 'completed' ? '关闭' : '取消'}
            </Button>
            {!isRunning ? (
              <Button
                variant="primary"
                size="sm"
                disabled={starting || (mode === 'selected' && combinedSelectedRefs.length === 0)}
                onClick={() => void handleStart()}
              >
                {starting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudDownload className="h-3.5 w-3.5" />
                )}
                {mode === 'selected'
                  ? combinedSelectedRefs.length > 0
                    ? `开始拉取指定文档（${combinedSelectedRefs.length} 篇）`
                    : '请先选择文档'
                  : '开始一键拉取全部'}
              </Button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
