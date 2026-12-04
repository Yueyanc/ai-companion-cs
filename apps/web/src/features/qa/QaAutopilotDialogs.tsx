import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { useQuery } from '@tanstack/react-query';
import type {
  FeishuChatBackfillStatus,
  KnowledgeSource,
  MessageAttachment,
  QaAutopilotConfig,
  QaCurationRunResult,
  QaEntry,
  QaRiskLevel,
  QaSourceEvidence,
  UpdateQaAutopilotConfigInput
} from '@companion/protocol';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileUp,
  HelpCircle,
  History,
  ImageOff,
  ImagePlus,
  Loader2,
  MessageSquarePlus,
  MessageSquareQuote,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Users,
  Wand2,
  X,
  ZoomIn
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { useTaskCenter } from '../../components/layout/TaskCenterContext';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog';
import { Select } from '../../components/ui/select';
import { queryKeys } from '../../lib/query-client';
import { cn } from '../../lib/utils';

export function formatDateYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function daysAgoYmd(days: number): string {
  return formatDateYmd(new Date(Date.now() - days * 86_400_000));
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '未同步';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 45) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  if (diffSec < 7 * 86400) return `${Math.floor(diffSec / 86400)}天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatDateTimeFull(iso: string | null | undefined): string {
  if (!iso) return '未知';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatFactDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const now = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  if (d.getFullYear() === now.getFullYear()) {
    return `${m}-${day}`;
  }
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * Portal-backed Radix Tooltip with automatic viewport collision flipping so tips
 * inside scrollable dialogs or near edges are NEVER clipped.
 */
export function HoverTip({
  content,
  align = 'center',
  children
}: {
  content: ReactNode;
  align?: 'left' | 'center' | 'right';
  children?: ReactNode;
}) {
  const radixAlign = align === 'left' ? 'start' : align === 'right' ? 'end' : 'center';

  return (
    <TooltipPrimitive.Root delayDuration={180}>
      <TooltipPrimitive.Trigger asChild>
        <span className="inline-flex items-center">
          {children ?? (
            <span
              tabIndex={0}
              className="inline-flex cursor-help items-center text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] focus:outline-none"
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </span>
          )}
        </span>
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side="top"
          align={radixAlign}
          sideOffset={6}
          collisionPadding={12}
          className="ui-popover z-[70] max-w-[260px] rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[11px] font-normal leading-relaxed text-[var(--text-secondary)] shadow-[var(--shadow-md)]"
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export function ToggleSwitch({
  checked,
  disabled,
  onCheckedChange,
  label
}: {
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (next: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'pressable relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]/40 disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'
      )}
    >
      <span
        className={cn(
          'pointer-events-none block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]',
          checked ? 'translate-x-4' : 'translate-x-0.5'
        )}
      />
    </button>
  );
}

/* ==================== 1. TRANSCRIPT INGEST DIALOG ==================== */

const MAX_INGEST_DOC_BYTES = 30 * 1024 * 1024; // 30 MB
const MAX_INGEST_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_INGEST_IMAGES = 60;

function isImageFileLike(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(?:png|jpe?g|webp|gif|bmp)$/i.test(file.name);
}

export function TranscriptIngestDialog({
  open,
  onOpenChange,
  onDone,
  onViewEvents
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => Promise<void>;
  onViewEvents: () => void;
}) {
  const [transcript, setTranscript] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [sourceLabel, setSourceLabel] = useState('');
  const [scopeTag, setScopeTag] = useState('通用');
  const [parsingFiles, setParsingFiles] = useState(false);
  const [ingesting, setIngesting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [result, setResult] = useState<QaCurationRunResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const { openTaskCenter } = useTaskCenter();

  function mergeAttachments(incoming: MessageAttachment[]) {
    if (incoming.length === 0) return;
    setAttachments(prev => {
      const seen = new Set(prev.map(a => a.url));
      const next = [...prev];
      for (const att of incoming) {
        if (!att.url || seen.has(att.url)) continue;
        if (next.length >= MAX_INGEST_IMAGES) break;
        seen.add(att.url);
        next.push(att);
      }
      return next;
    });
  }

  async function handleLoadFiles(fileList: FileList | File[] | null | undefined) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setParsingFiles(true);
    try {
      for (const file of files) {
        if (isImageFileLike(file)) {
          if (file.size > MAX_INGEST_IMAGE_BYTES) {
            toast.error(`图片「${file.name}」超过 20MB 限制`);
            continue;
          }
          const att = await companionApi.uploadMediaFile(
            file,
            file.name || `screenshot_${Date.now()}.png`,
            file.type || 'image/png'
          );
          mergeAttachments([att]);
          if (!sourceLabel.trim() && file.name && !/^image\.png$/i.test(file.name)) {
            setSourceLabel(file.name.replace(/\.[^.]+$/, ''));
          }
          toast.success(`已添加图片「${att.filename}」`);
          continue;
        }

        if (file.size > MAX_INGEST_DOC_BYTES) {
          toast.error(`文件「${file.name}」超过 30MB 限制`);
          continue;
        }

        const parsed = await companionApi.parseKnowledgeFile(file);
        if (parsed.markdown.trim()) {
          setTranscript(prev => {
            const next = prev.trim()
              ? `${prev.trim()}\n\n${parsed.markdown.trim()}`
              : parsed.markdown.trim();
            return next.slice(0, 145_000);
          });
        }
        if (parsed.attachments.length > 0) {
          mergeAttachments(parsed.attachments);
        }
        if (!sourceLabel.trim() && parsed.title) {
          setSourceLabel(parsed.title);
        }
        if (parsed.warnings.length > 0) {
          toast.warning(parsed.warnings[0]);
        }
        const imgHint =
          parsed.imageCount > 0 ? `，自动提取 ${parsed.imageCount} 张配图` : '';
        toast.success(`已解析「${file.name}」${imgHint}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导入文件失败');
    } finally {
      setParsingFiles(false);
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedImages: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) pastedImages.push(f);
      }
    }
    if (pastedImages.length > 0) {
      e.preventDefault();
      void handleLoadFiles(pastedImages);
    }
  }

  async function handleRun() {
    if (transcript.trim().length < 4 && attachments.length === 0) return;
    setIngesting(true);
    setResult(null);
    try {
      const task = await companionApi.startQaTranscriptIngestAsync({
        transcript: transcript.trim(),
        attachments,
        sourceLabel: sourceLabel.trim() || '聊天记录投喂',
        scopeTag: scopeTag.trim() || '通用'
      });
      setTranscript('');
      setAttachments([]);
      setSourceLabel('');
      onOpenChange(false);
      openTaskCenter(task.id);
      toast.info(`已转入后台任务「${task.title}」，可在右上角任务中心实时查看进度与 Debug 日志`);
      void onDone();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启动后台消化任务失败');
    } finally {
      setIngesting(false);
    }
  }

  const canSubmit = !ingesting && !parsingFiles && (transcript.trim().length >= 4 || attachments.length > 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn('max-w-xl', dragOver && 'border-[var(--brand)]')}
        onDragOver={e => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={e => {
          e.preventDefault();
          setDragOver(false);
          void handleLoadFiles(e.dataTransfer.files);
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--brand)]" />
            投喂记录 / 带图文档
            <HoverTip content="支持粘贴群聊记录、直接粘贴/上传截图，或拖入 Word (.docx)、PDF、含图压缩包 (.zip)、Markdown/TXT（最高 30MB）。AI 会自动识图、脱敏、去重并覆盖旧规则。" />
          </DialogTitle>
        </DialogHeader>

        <div className="mt-3 space-y-3 text-xs">
          <div className="relative">
            <textarea
              rows={7}
              value={transcript}
              onChange={e => setTranscript(e.target.value)}
              onPaste={handlePaste}
              placeholder="粘贴群聊记录/公告，直接 Ctrl+V 粘贴截图，或拖入 Word(.docx) / PDF / 带图文档 / 图片（最高 30MB）…"
              className="w-full resize-y rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-3 pb-10 text-xs leading-relaxed placeholder:text-[var(--text-muted)] focus:border-[var(--brand)] focus:outline-none"
            />
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".docx,.pdf,.zip,.md,.markdown,.txt,.html,.htm,.log,.csv,image/*"
              className="hidden"
              onChange={e => {
                void handleLoadFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={imageInputRef}
              type="file"
              multiple
              accept="image/*"
              className="hidden"
              onChange={e => {
                void handleLoadFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <div className="absolute bottom-2.5 right-2.5 flex items-center gap-1.5">
              <button
                type="button"
                disabled={parsingFiles || ingesting}
                onClick={() => imageInputRef.current?.click()}
                className="pressable inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <ImagePlus className="h-3 w-3 text-emerald-600" />
                传图 / 截图
              </button>
              <button
                type="button"
                disabled={parsingFiles || ingesting}
                onClick={() => fileInputRef.current?.click()}
                className="pressable inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                {parsingFiles ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--brand)]" />
                ) : (
                  <FileUp className="h-3 w-3 text-[var(--brand)]" />
                )}
                {parsingFiles ? '解析中…' : '导入 Word / PDF / 文件'}
              </button>
            </div>
          </div>

          {attachments.length > 0 ? (
            <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                <span>
                  已附带 <b className="text-[var(--text-primary)]">{attachments.length}</b> 张图片（AI 将自动识图提炼并在出处中保留原图）
                </span>
                <button
                  type="button"
                  onClick={() => setAttachments([])}
                  className="text-[10.5px] text-[var(--text-muted)] hover:text-rose-500"
                >
                  清空图片
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {attachments.map(att => (
                  <div
                    key={att.url}
                    className="group relative h-14 w-14 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)]"
                    title={att.filename}
                  >
                    <img
                      src={att.url}
                      alt={att.filename}
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      aria-label={`移除 ${att.filename}`}
                      onClick={() =>
                        setAttachments(prev => prev.filter(item => item.url !== att.url))
                      }
                      className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/70 text-white opacity-90 hover:bg-rose-600"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={sourceLabel}
              onChange={e => setSourceLabel(e.target.value)}
              placeholder="来源备注（可选）"
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 text-xs focus:border-[var(--brand)] focus:outline-none"
            />
            <input
              type="text"
              value={scopeTag}
              onChange={e => setScopeTag(e.target.value)}
              placeholder="默认标签（如 通用）"
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 text-xs focus:border-[var(--brand)] focus:outline-none"
            />
          </div>

          {result ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] px-3 py-2 text-[11px]">
              <span className="text-[var(--text-primary)]">{result.summary}</span>
              <button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  onViewEvents();
                }}
                className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[var(--brand)] hover:underline"
              >
                看动态
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          ) : null}
        </div>

        <DialogFooter className="mt-4 items-center justify-between gap-2 sm:justify-between">
          <span className="text-[10.5px] text-[var(--text-muted)]">
            提交后将在右上角「任务中心」后台运行，可实时查看识图、分批进度与 Debug 日志
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!canSubmit}
              onClick={() => void handleRun()}
            >
              {ingesting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  创建任务中…
                </>
              ) : (
                <>
                  <Wand2 className="h-3.5 w-3.5" />
                  交给 AI 后台消化
                </>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== 2. FEISHU GROUPS MANAGER DIALOG ==================== */

export function FeishuGroupsDialog({
  open,
  onOpenChange,
  boundSources,
  backfillStatus,
  syncingSourceId,
  onSyncSingle,
  onToggleSource,
  onRequestBackfill,
  onRequestUnbind,
  onCancelBackfill,
  onBound,
  onBackfillStarted
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boundSources: KnowledgeSource[];
  backfillStatus?: FeishuChatBackfillStatus;
  syncingSourceId: string | null;
  onSyncSingle: (id: string, name: string) => Promise<void>;
  onToggleSource: (id: string, enabled: boolean) => Promise<void>;
  onRequestBackfill: (src: { id: string; name: string }) => void;
  onRequestUnbind: (src: { id: string; name: string }) => void;
  onCancelBackfill: () => Promise<void>;
  onBound: () => Promise<void>;
  onBackfillStarted: () => Promise<void>;
}) {
  const [tab, setTab] = useState<'bound' | 'add'>(boundSources.length > 0 ? 'bound' : 'add');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [defaultScopeTag, setDefaultScopeTag] = useState('通用');
  const [initialSync, setInitialSync] = useState<'incremental' | 'last_30d' | 'full'>('last_30d');
  const [bindingId, setBindingId] = useState<string | null>(null);
  const [manualMode, setManualMode] = useState(false);
  const [manualName, setManualName] = useState('');
  const [manualChatId, setManualChatId] = useState('');

  useEffect(() => {
    if (open) {
      setTab(boundSources.length > 0 ? 'bound' : 'add');
    }
  }, [open, boundSources.length]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 260);
    return () => clearTimeout(t);
  }, [search]);

  const {
    data: chats = [],
    isLoading,
    isFetching,
    refetch
  } = useQuery({
    queryKey: queryKeys.feishuChats(debounced),
    queryFn: () => companionApi.listFeishuChats(debounced),
    enabled: open && tab === 'add' && !manualMode,
    staleTime: 10_000
  });

  async function handleBindGroup(chatId: string, name: string) {
    setBindingId(chatId);
    try {
      const created = await companionApi.createSource({
        name: name.trim(),
        sourceType: 'feishu_chat',
        externalRef: chatId.trim(),
        scopeTag: defaultScopeTag.trim() || '通用',
        folderId: null,
        tags: [],
        enabled: true
      });
      if (initialSync === 'last_30d' || initialSync === 'full') {
        try {
          await companionApi.startFeishuChatBackfill(
            created.id,
            initialSync === 'full'
              ? { mode: 'full', maxMessages: 1000, batchSize: 45 }
              : { mode: 'since_date', sinceDate: daysAgoYmd(30), maxMessages: 600, batchSize: 45 }
          );
          toast.success(`已绑定「${created.name}」并开始回溯`);
          await onBackfillStarted();
        } catch (bfErr) {
          toast.success(`已绑定「${created.name}」`);
          toast.error(bfErr instanceof Error ? bfErr.message : '自动回溯未启动');
        }
      } else {
        toast.success(`已绑定「${created.name}」`);
      }
      await onBound();
      setTab('bound');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '绑定失败');
    } finally {
      setBindingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[var(--brand)]" />
            飞书监听群
            <HoverTip content="绑定的群每 15 分钟自动增量吸收新消息，也支持随时对任意群发起历史全量或按日期回溯。" />
          </DialogTitle>
        </DialogHeader>

        <div className="mt-3 space-y-3">
          {/* Clean 2-tab switch */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex rounded-lg bg-[var(--surface-subtle)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setTab('bound')}
                className={cn(
                  'pressable rounded-md px-3 py-1 font-medium',
                  tab === 'bound'
                    ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--text-secondary)]'
                )}
              >
                已监听 ({boundSources.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('add')}
                className={cn(
                  'pressable inline-flex items-center gap-1 rounded-md px-3 py-1 font-medium',
                  tab === 'add'
                    ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--text-secondary)]'
                )}
              >
                <Plus className="h-3 w-3" />
                绑定新群
              </button>
            </div>

            {tab === 'add' ? (
              <button
                type="button"
                onClick={() => setManualMode(v => !v)}
                className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                {manualMode ? '返回群列表' : '手动填群 ID'}
              </button>
            ) : null}
          </div>

          {/* Live Backfill Status Banner (when active or errored) */}
          {backfillStatus && backfillStatus.phase !== 'idle' ? (
            <div
              className={cn(
                'rounded-xl border p-3 text-[11px] space-y-1.5',
                backfillStatus.running
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)]'
                  : backfillStatus.phase === 'failed'
                    ? 'border-rose-500/25 bg-rose-500/[0.06]'
                    : 'border-emerald-500/25 bg-emerald-500/[0.06]'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-medium text-[var(--text-primary)] truncate">
                  {backfillStatus.running ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--brand)]" />
                  ) : backfillStatus.phase === 'failed' ? (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  )}
                  <span className="truncate">{backfillStatus.sourceName}</span>
                </span>
                {backfillStatus.running ? (
                  <button
                    type="button"
                    onClick={() => void onCancelBackfill()}
                    className="pressable inline-flex items-center gap-1 rounded-md bg-rose-500/12 px-2 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-400"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    停止
                  </button>
                ) : null}
              </div>
              {backfillStatus.running ? (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-card)]/80">
                  <div
                    className="h-full rounded-full bg-[var(--brand)] transition-[width] duration-300"
                    style={{
                      width:
                        backfillStatus.phase === 'curating' && backfillStatus.totalBatches > 0
                          ? `${Math.max(8, Math.round((backfillStatus.processedBatches / backfillStatus.totalBatches) * 100))}%`
                          : '35%'
                    }}
                  />
                </div>
              ) : null}
              <p className="break-words [overflow-wrap:anywhere] text-[var(--text-secondary)] leading-relaxed">
                {backfillStatus.summary}
              </p>
            </div>
          ) : null}

          {tab === 'bound' ? (
            boundSources.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-canvas)] py-10 text-center space-y-2">
                <p className="text-xs text-[var(--text-muted)]">暂未绑定飞书群</p>
                <Button variant="soft" size="xs" onClick={() => setTab('add')}>
                  <Plus className="h-3 w-3" />
                  去绑定一个
                </Button>
              </div>
            ) : (
              <div className="max-h-80 space-y-2 overflow-y-auto pr-0.5">
                {boundSources.map(src => (
                  <div
                    key={src.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className={cn(
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            src.enabled ? 'bg-emerald-500' : 'bg-stone-400'
                          )}
                        />
                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {src.name}
                        </span>
                        <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                          {src.scopeTag}
                        </span>
                        <span className="text-[10px] text-[var(--text-muted)]">
                          {formatRelativeTime(src.lastSyncedAt)}
                        </span>
                      </div>
                      <ToggleSwitch
                        checked={src.enabled}
                        label={`启用 ${src.name}`}
                        onCheckedChange={v => void onToggleSource(src.id, v)}
                      />
                    </div>

                    {src.lastError ? (
                      <p className="break-words [overflow-wrap:anywhere] rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-600 dark:text-rose-400">
                        {src.lastError}
                      </p>
                    ) : null}

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={syncingSourceId === src.id || Boolean(backfillStatus?.running)}
                          onClick={() => void onSyncSingle(src.id, src.name)}
                        >
                          <RefreshCw
                            className={cn(
                              'h-3 w-3',
                              syncingSourceId === src.id && 'animate-spin'
                            )}
                          />
                          增量同步
                        </Button>
                        <Button
                          variant="soft"
                          size="xs"
                          disabled={Boolean(backfillStatus?.running)}
                          onClick={() => onRequestBackfill({ id: src.id, name: src.name })}
                        >
                          <History className="h-3 w-3" />
                          历史回溯
                        </Button>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRequestUnbind({ id: src.id, name: src.name })}
                        className="rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-600"
                      >
                        解绑
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="space-y-2.5">
              {/* Compact config strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 text-[11px]">
                <div className="flex items-center gap-1">
                  {(
                    [
                      ['last_30d', '回溯30天'],
                      ['full', '全量回溯'],
                      ['incremental', '仅增量']
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setInitialSync(val)}
                      className={cn(
                        'pressable rounded-md px-2 py-1 font-medium',
                        initialSync === val
                          ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={defaultScopeTag}
                  onChange={e => setDefaultScopeTag(e.target.value)}
                  placeholder="标签：通用"
                  className="h-7 w-24 rounded-md border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 text-[11px] focus:border-[var(--brand)] focus:outline-none"
                />
              </div>

              {!manualMode ? (
                <>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder="搜索飞书群名…"
                      className="h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] pl-9 pr-14 text-xs focus:border-[var(--brand)] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void refetch()}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      {isFetching ? '…' : '刷新'}
                    </button>
                  </div>

                  <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
                    {isLoading ? (
                      <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--text-muted)]">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        读取飞书群…
                      </div>
                    ) : chats.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[var(--border-strong)] py-8 text-center text-xs text-[var(--text-muted)]">
                        未拉取到飞书群，请确认飞书已授权或切换「手动填群 ID」
                      </div>
                    ) : (
                      chats.map(chat => (
                        <div
                          key={chat.chatId}
                          className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                                {chat.name}
                              </span>
                              {chat.external ? (
                                <span className="rounded bg-amber-500/12 px-1 py-0.5 text-[9.5px] font-medium text-amber-700 dark:text-amber-300">
                                  外群
                                </span>
                              ) : null}
                            </div>
                          </div>
                          {chat.alreadyBound ? (
                            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                              <Check className="h-3 w-3" />
                              已绑定
                            </span>
                          ) : (
                            <Button
                              variant="soft"
                              size="xs"
                              disabled={bindingId === chat.chatId}
                              onClick={() => void handleBindGroup(chat.chatId, chat.name)}
                            >
                              {bindingId === chat.chatId ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <MessageSquarePlus className="h-3 w-3" />
                              )}
                              绑定
                            </Button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </>
              ) : (
                <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 text-xs">
                  <input
                    type="text"
                    value={manualName}
                    onChange={e => setManualName(e.target.value)}
                    placeholder="群名称"
                    className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 focus:border-[var(--brand)] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={manualChatId}
                    onChange={e => setManualChatId(e.target.value)}
                    placeholder="Chat ID（oc_xxxx）"
                    className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 font-mono focus:border-[var(--brand)] focus:outline-none"
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    className="w-full"
                    disabled={!manualName.trim() || !manualChatId.trim() || Boolean(bindingId)}
                    onClick={async () => {
                      await handleBindGroup(manualChatId, manualName);
                      setManualName('');
                      setManualChatId('');
                    }}
                  >
                    确认绑定
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== 3. QA CREATE / EDIT DIALOG ==================== */

export function QaEditorDialog({
  open,
  onOpenChange,
  editing,
  onSaved
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: QaEntry | null;
  onSaved: () => Promise<void>;
}) {
  const [question, setQuestion] = useState('');
  const [altQuestionsText, setAltQuestionsText] = useState('');
  const [answer, setAnswer] = useState('');
  const [scopeTag, setScopeTag] = useState('通用');
  const [riskLevel, setRiskLevel] = useState<QaRiskLevel>('low');
  const [ttlHours, setTtlHours] = useState<string>('');
  const [manualMedia, setManualMedia] = useState<MessageAttachment[]>([]);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [saving, setSaving] = useState(false);
  const mediaInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setQuestion(editing.question);
      setAltQuestionsText(editing.altQuestions.join('\n'));
      setAnswer(editing.answer);
      setScopeTag(editing.scopeTag || '通用');
      setRiskLevel(editing.riskLevel || 'low');
      const existingManualAtts = (editing.sourceEvidence ?? [])
        .filter(ev => ev.messageId === 'manual_media')
        .flatMap(ev => ev.attachments ?? []);
      setManualMedia(existingManualAtts);
      if (editing.expiresAt) {
        const hrs = Math.max(
          1,
          Math.round((Date.parse(editing.expiresAt) - Date.now()) / 3_600_000)
        );
        setTtlHours(String(hrs));
      } else {
        setTtlHours('');
      }
    } else {
      setQuestion('');
      setAltQuestionsText('');
      setAnswer('');
      setScopeTag('通用');
      setRiskLevel('low');
      setTtlHours('');
      setManualMedia([]);
    }
  }, [open, editing]);

  async function handleUploadQaMedia(files: FileList | File[] | null | undefined) {
    if (!files || files.length === 0) return;
    setUploadingMedia(true);
    try {
      for (const file of Array.from(files)) {
        const isImg = isImageFileLike(file);
        const isVid = file.type.startsWith('video/') || /\.(?:mp4|mov|webm|m4v)$/i.test(file.name);
        if (!isImg && !isVid) {
          toast.error(`「${file.name}」仅支持图片或视频素材`);
          continue;
        }
        const att = await companionApi.uploadMediaFile(
          file,
          file.name || `qa_media_${Date.now()}.${isVid ? 'mp4' : 'png'}`,
          file.type || (isVid ? 'video/mp4' : 'image/png')
        );
        setManualMedia(prev =>
          prev.some(a => a.url === att.url) || prev.length >= 6 ? prev : [...prev, att]
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '上传素材失败');
    } finally {
      setUploadingMedia(false);
    }
  }

  function handleAnswerPaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imgs: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imgs.push(f);
      }
    }
    if (imgs.length > 0) {
      e.preventDefault();
      void handleUploadQaMedia(imgs);
    }
  }

  async function handleSave() {
    if (!question.trim() || !answer.trim()) return;
    setSaving(true);
    try {
      const altQuestions = altQuestionsText
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean);
      const parsedTtl = ttlHours.trim() ? Number(ttlHours.trim()) : null;
      const expiresAt =
        parsedTtl && Number.isFinite(parsedTtl) && parsedTtl > 0
          ? new Date(Date.now() + parsedTtl * 3_600_000).toISOString()
          : null;

      const preservedEvidence = (editing?.sourceEvidence ?? []).filter(
        ev => ev.messageId !== 'manual_media'
      );
      const nextEvidence: QaSourceEvidence[] =
        manualMedia.length > 0
          ? [
              ...preservedEvidence,
              {
                messageId: 'manual_media',
                senderName: '运营配图',
                sentAt: new Date().toISOString(),
                content: '人工附带的教程配图/视频素材',
                attachments: manualMedia
              }
            ]
          : preservedEvidence;

      if (editing) {
        await companionApi.updateQa(editing.id, {
          question: question.trim(),
          altQuestions,
          answer: answer.trim(),
          scopeTag: scopeTag.trim() || '通用',
          riskLevel,
          expiresAt,
          sourceEvidence: nextEvidence
        });
        toast.success('已保存修改');
      } else {
        await companionApi.createQa({
          question: question.trim(),
          altQuestions,
          answer: answer.trim(),
          scopeTag: scopeTag.trim() || '通用',
          status: 'approved',
          sourceLabel: '人工录入',
          sanitizationNotes: '',
          riskLevel,
          autoManaged: false,
          expiresAt,
          ...(nextEvidence.length > 0 ? { sourceEvidence: nextEvidence } : {})
        });
        toast.success('已上架生效');
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? '编辑 Q&A' : '新建 Q&A'}</DialogTitle>
        </DialogHeader>

        <div className="mt-3 space-y-3 text-xs">
          <input
            type="text"
            value={question}
            onChange={e => setQuestion(e.target.value)}
            placeholder="标准问题"
            className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 focus:border-[var(--brand)] focus:outline-none"
          />

          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              value={scopeTag}
              onChange={e => setScopeTag(e.target.value)}
              placeholder="标签"
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 focus:border-[var(--brand)] focus:outline-none"
            />
            <Select
              size="sm"
              value={riskLevel}
              onValueChange={val => setRiskLevel(val as QaRiskLevel)}
              ariaLabel="风险等级"
              options={[
                { value: 'low', label: '常规' },
                { value: 'medium', label: '流程变动' },
                { value: 'high', label: '高敏规则' }
              ]}
            />
            <div className="relative">
              <Clock className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="number"
                min={1}
                max={1440}
                value={ttlHours}
                onChange={e => setTtlHours(e.target.value)}
                placeholder="有效小时"
                className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] pl-6 pr-2 focus:border-[var(--brand)] focus:outline-none"
              />
            </div>
          </div>

          <textarea
            rows={2}
            value={altQuestionsText}
            onChange={e => setAltQuestionsText(e.target.value)}
            placeholder="相似问法（每行一句，可选）"
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-2.5 focus:border-[var(--brand)] focus:outline-none"
          />

          <div className="relative">
            <textarea
              rows={5}
              value={answer}
              onChange={e => setAnswer(e.target.value)}
              onPaste={handleAnswerPaste}
              placeholder="纯文本标准回复（支持 Ctrl+V 粘贴附带教程截图）…"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-2.5 pb-9 leading-relaxed focus:border-[var(--brand)] focus:outline-none"
            />
            <input
              ref={mediaInputRef}
              type="file"
              multiple
              accept="image/*,video/*"
              className="hidden"
              onChange={e => {
                void handleUploadQaMedia(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={uploadingMedia}
              onClick={() => mediaInputRef.current?.click()}
              className="pressable absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {uploadingMedia ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <ImagePlus className="h-3 w-3 text-emerald-600" />
              )}
              附带配图 / 视频
            </button>
          </div>

          {manualMedia.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2">
              {manualMedia.map(att => (
                <div
                  key={att.url}
                  className="relative h-12 w-12 overflow-hidden rounded-md border border-[var(--border-strong)] bg-[var(--surface-card)]"
                  title={att.filename}
                >
                  {att.kind === 'video' ? (
                    <div className="flex h-full w-full items-center justify-center bg-slate-900 text-[10px] font-medium text-white">
                      视频
                    </div>
                  ) : (
                    <img src={att.url} alt={att.filename} className="h-full w-full object-cover" />
                  )}
                  <button
                    type="button"
                    aria-label={`移除 ${att.filename}`}
                    onClick={() =>
                      setManualMedia(prev => prev.filter(item => item.url !== att.url))
                    }
                    className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/70 text-white hover:bg-rose-600"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
              <span className="text-[10.5px] text-[var(--text-muted)]">
                AI 回答该问题时可直接发给学员
              </span>
            </div>
          ) : null}
        </div>

        <DialogFooter className="mt-4">
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={saving || !question.trim() || !answer.trim()}
            onClick={() => void handleSave()}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            {editing ? '保存' : '上架'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== 4. AUTOPILOT SETTINGS DIALOG ==================== */

export function AutopilotSettingsDialog({
  open,
  onOpenChange,
  config,
  onUpdate
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: QaAutopilotConfig;
  onUpdate: (patch: UpdateQaAutopilotConfigInput) => Promise<void>;
}) {
  const [confidence, setConfidence] = useState(config.minConfidence);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    setConfidence(config.minConfidence);
  }, [config.minConfidence, open]);

  async function toggle(key: keyof UpdateQaAutopilotConfigInput, value: unknown) {
    setBusyKey(String(key));
    try {
      await onUpdate({ [key]: value } as UpdateQaAutopilotConfigInput);
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-[var(--brand)]" />
            AI 托管设置
          </DialogTitle>
        </DialogHeader>

        <div className="mt-3 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void toggle('mode', 'full_auto')}
              className={cn(
                'pressable flex items-center justify-between rounded-xl border px-3 py-2.5 text-left',
                config.mode === 'full_auto'
                  ? 'border-emerald-500/50 bg-emerald-500/[0.08] text-emerald-700 dark:text-emerald-300'
                  : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)]'
              )}
            >
              <span className="flex items-center gap-1.5 font-semibold">
                <Sparkles className="h-3.5 w-3.5" />
                全自动生效
              </span>
              <HoverTip content="零日常审批，AI 直接上架/覆盖旧规则，高敏感变动推飞书播报，随时一键回滚。" />
            </button>

            <button
              type="button"
              onClick={() => void toggle('mode', 'guard_high_risk')}
              className={cn(
                'pressable flex items-center justify-between rounded-xl border px-3 py-2.5 text-left',
                config.mode === 'guard_high_risk'
                  ? 'border-amber-500/50 bg-amber-500/[0.08] text-amber-700 dark:text-amber-300'
                  : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)]'
              )}
            >
              <span className="flex items-center gap-1.5 font-semibold">
                <ShieldAlert className="h-3.5 w-3.5" />
                高敏守门
              </span>
              <HoverTip
                align="right"
                content="常规问题自动生效；涉及单价/结算/提现的高敏变动先留待确认并飞书提醒。"
              />
            </button>
          </div>

          <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
            {[
              {
                key: 'enabled' as const,
                title: 'AI 自动托管总开关',
                tip: '关闭后停止后台自动学习，仍可手动投喂',
                val: config.enabled
              },
              {
                key: 'autoSyncFeishuChats' as const,
                title: '飞书群 15 分钟巡检',
                tip: '增量拉取已绑定飞书群消息并自动更新 Q&A',
                val: config.autoSyncFeishuChats
              },
              {
                key: 'autoLearnFromHumanReplies' as const,
                title: '人工回复自动偷师',
                tip: '后台接管与企微客服真人回答自动沉淀入库',
                val: config.autoLearnFromHumanReplies
              },
              {
                key: 'autoExpireEnabled' as const,
                title: '临时通知到期归档',
                tip: '维护、顺延等带有效期的公告到点自动下架',
                val: config.autoExpireEnabled
              },
              {
                key: 'autoReconcileDocConflicts' as const,
                title: '文档更新自动清理冲突',
                tip: '飞书正式文档更新时自动归档与之矛盾的旧 Q&A',
                val: config.autoReconcileDocConflicts
              },
              {
                key: 'notifyFeishuOnHighRisk' as const,
                title: '高敏感变更飞书播报',
                tip: '单价/规则覆盖推送至系统设置里的飞书告警群',
                val: config.notifyFeishuOnHighRisk
              },
              {
                key: 'notifyFeishuOnAllAuto' as const,
                title: '全部自动变更飞书播报',
                tip: '开启后每次新增与合并均推送飞书通知',
                val: config.notifyFeishuOnAllAuto
              }
            ].map(item => (
              <div key={item.key} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                  {item.title}
                  <HoverTip align="left" content={item.tip} />
                </span>
                <ToggleSwitch
                  checked={item.val}
                  disabled={busyKey === item.key}
                  label={item.title}
                  onCheckedChange={v => void toggle(item.key, v)}
                />
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                <Bot className="h-3.5 w-3.5 text-[var(--brand)]" />
                入库置信度阈值
                <HoverTip content="低于该置信度的猜测或模糊内容会被 AI 直接过滤。" />
              </span>
              <span className="font-mono text-[11px] font-semibold text-[var(--brand)] tabular-nums">
                {Math.round(confidence * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={50}
              max={95}
              step={1}
              value={Math.round(confidence * 100)}
              onChange={e => setConfidence(Number(e.target.value) / 100)}
              onMouseUp={() => void toggle('minConfidence', Number(confidence.toFixed(2)))}
              onTouchEnd={() => void toggle('minConfidence', Number(confidence.toFixed(2)))}
              className="w-full accent-[var(--brand)]"
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== 5. FEISHU HISTORICAL BACKFILL DIALOG ==================== */

type BackfillPreset = '7d' | '30d' | '90d' | 'custom_date' | 'full';

export function FeishuChatBackfillDialog({
  open,
  onOpenChange,
  source,
  onStarted
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  source: { id: string; name: string } | null;
  onStarted: () => Promise<void>;
}) {
  const [preset, setPreset] = useState<BackfillPreset>('30d');
  const [sinceDate, setSinceDate] = useState(() => daysAgoYmd(30));
  const [untilDate, setUntilDate] = useState('');
  const [maxMessages, setMaxMessages] = useState(500);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPreset('30d');
    setSinceDate(daysAgoYmd(30));
    setUntilDate('');
    setMaxMessages(500);
  }, [open, source?.id]);

  function selectPreset(next: BackfillPreset) {
    setPreset(next);
    if (next === '7d') {
      setSinceDate(daysAgoYmd(7));
      setMaxMessages(500);
    } else if (next === '30d') {
      setSinceDate(daysAgoYmd(30));
      setMaxMessages(800);
    } else if (next === '90d') {
      setSinceDate(daysAgoYmd(90));
      setMaxMessages(1500);
    } else if (next === 'full') {
      setMaxMessages(1000);
    }
  }

  async function handleStart() {
    if (!source) return;
    if (preset !== 'full' && !sinceDate.trim()) {
      toast.error('请选择起始日期');
      return;
    }
    setSubmitting(true);
    try {
      await companionApi.startFeishuChatBackfill(source.id, {
        mode: preset === 'full' ? 'full' : 'since_date',
        sinceDate: preset === 'full' ? undefined : sinceDate.trim(),
        untilDate: untilDate.trim() || undefined,
        maxMessages,
        batchSize: 45
      });
      toast.success(`已开始回溯「${source.name}」`);
      await onStarted();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启动回溯失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="h-4 w-4 text-[var(--brand)]" />
            历史回溯 · {source?.name ?? ''}
            <HoverTip content="按时间从早到晚分批消化，新口径自动覆盖旧规则，完成后无缝衔接 15 分钟增量监听。" />
          </DialogTitle>
        </DialogHeader>

        <div className="mt-3 space-y-3 text-xs">
          <div className="grid grid-cols-5 gap-1.5">
            {(
              [
                ['7d', '7天'],
                ['30d', '30天'],
                ['90d', '90天'],
                ['custom_date', '选日期'],
                ['full', '全量']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => selectPreset(id)}
                className={cn(
                  'pressable rounded-lg border py-1.5 text-[11px] font-medium',
                  preset === id
                    ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)]'
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {preset !== 'full' ? (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                  <CalendarDays className="h-3 w-3" />
                  起始日期
                </label>
                <input
                  type="date"
                  value={sinceDate}
                  onChange={e => {
                    setSinceDate(e.target.value);
                    setPreset('custom_date');
                  }}
                  className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2 text-xs focus:border-[var(--brand)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                  <CalendarDays className="h-3 w-3" />
                  截止（空=至今）
                </label>
                <input
                  type="date"
                  value={untilDate}
                  onChange={e => setUntilDate(e.target.value)}
                  className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2 text-xs focus:border-[var(--brand)] focus:outline-none"
                />
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--text-muted)]">消息上限</span>
            <div className="flex gap-1">
              {[300, 500, 1000, 3000].map(cap => (
                <button
                  key={cap}
                  type="button"
                  onClick={() => setMaxMessages(cap)}
                  className={cn(
                    'pressable rounded-md border px-2 py-1 text-[11px] tabular-nums',
                    maxMessages === cap
                      ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] font-medium'
                      : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)]'
                  )}
                >
                  {cap}
                </button>
              ))}
            </div>
          </div>
        </div>

        <DialogFooter className="mt-4">
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={submitting || !source}
            onClick={() => void handleStart()}
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            开始回溯
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== 6. QA SOURCE EVIDENCE DIALOG ==================== */

export function buildFeishuChatAppLink(chatId?: string | null): string | null {
  const clean = (chatId ?? '').trim();
  if (!/^oc_[a-zA-Z0-9_-]+$/.test(clean)) return null;
  return `https://applink.feishu.cn/client/chat/open?openChatId=${encodeURIComponent(clean)}`;
}

function extractCleanGroupName(label?: string | null): string {
  const raw = (label ?? '').trim();
  if (!raw) return '';
  return raw.replace(/^飞书群\s*[·・:-]\s*/, '').trim();
}

function resolveEvidenceDisplay(ev: QaSourceEvidence): {
  attachments: MessageAttachment[];
  displayText: string;
  copyText: string;
} {
  const attachments: MessageAttachment[] = [...(ev.attachments ?? [])];
  const existingKeys = new Set(attachments.map(a => a.url));
  const msgId = ev.messageId?.trim() || '';
  const canProxyIm = /^om_[a-zA-Z0-9_-]+$/.test(msgId);

  const pushInlineRef = (kind: 'image' | 'video', fileKey: string, filename?: string) => {
    if (!canProxyIm || !fileKey) return;
    const alreadyInStored = attachments.some(a => a.url.includes(fileKey.slice(-16)));
    if (alreadyInStored) return;
    const resourceType = kind === 'video' ? 'file' : 'image';
    const url = `/api/media/feishu/im/${encodeURIComponent(msgId)}/${encodeURIComponent(fileKey)}?type=${resourceType}`;
    if (existingKeys.has(url)) return;
    existingKeys.add(url);
    attachments.push({
      kind,
      url,
      mediaType: kind === 'video' ? 'video/mp4' : 'image/png',
      filename: filename || (kind === 'video' ? '群视频.mp4' : '群图片.png')
    });
  };

  let text = ev.content ?? '';

  // Convert legacy raw lark-cli markdown/XML markers inside stored evidence into real proxied media
  text = text.replace(/!\[[^\]]*\]\((img_[A-Za-z0-9_-]+)\)/g, (_m, key: string) => {
    pushInlineRef('image', key);
    return '';
  });
  text = text.replace(/<image\b[^>]*\bkey="(img_[A-Za-z0-9_-]+)"[^>]*\/?>/gi, (_m, key: string) => {
    pushInlineRef('image', key);
    return '';
  });
  text = text.replace(/<(?:video|media)\b([^>]*)\/?>/gi, (_m, attrs: string) => {
    const key = attrs.match(/\b(?:key|file_key|file-key)="([^"]+)"/i)?.[1];
    const name = attrs.match(/\bname="([^"]+)"/i)?.[1];
    if (key) pushInlineRef('video', key, name);
    return '';
  });

  const displayText = text.replace(/\n{3,}/g, '\n\n').trim();
  // Strip AI-added visual summary suffix when copying so Cmd+F in Feishu matches exact original text
  const copyText = displayText
    .replace(/\n?\[群图片\/视频识别内容\][\s\S]*$/, '')
    .trim();

  return { attachments, displayText, copyText };
}

function EvidenceImageThumb({
  att,
  onZoom
}: {
  att: MessageAttachment;
  onZoom: (img: { url: string; name: string }) => void;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <a
        href={att.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
      >
        <ImageOff className="h-3.5 w-3.5 shrink-0" />
        <span>图片暂不可用</span>
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onZoom({ url: att.url, name: att.filename || '群消息图片' })}
      title="点击查看大图"
      className="group relative block cursor-pointer overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)]"
    >
      <img
        src={att.url}
        alt={att.filename}
        loading="lazy"
        onError={() => setFailed(true)}
        className="max-h-44 max-w-[240px] object-cover transition-transform duration-200 group-hover:scale-[1.02]"
      />
      <span className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex items-center gap-0.5 rounded bg-stone-950/65 px-1.5 py-0.5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100">
        <ZoomIn className="h-2.5 w-2.5" />
        大图
      </span>
    </button>
  );
}

export function QaEvidenceDialog({
  qa,
  onClose
}: {
  qa: QaEntry | null;
  onClose: () => void;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [zoomImage, setZoomImage] = useState<{ url: string; name: string } | null>(null);

  const primaryChatId =
    qa?.sourceFeishuRef?.startsWith('oc_')
      ? qa.sourceFeishuRef
      : qa?.sourceEvidence.find(e => e.chatId?.startsWith('oc_'))?.chatId ?? null;
  const primaryChatLink = buildFeishuChatAppLink(primaryChatId);
  const fallbackGroupName =
    qa?.sourceLabel?.startsWith('飞书群')
      ? extractCleanGroupName(qa.sourceLabel)
      : '';

  async function handleCopySnippet(key: string, text: string) {
    const clean = text.trim();
    if (!clean) {
      toast.info('该条消息为纯媒体，暂无可复制文字');
      return;
    }
    try {
      await navigator.clipboard.writeText(clean.slice(0, 80));
      setCopiedKey(key);
      toast.success('已复制原话，可在飞书群内 ⌘F / Ctrl+F 搜索定位');
      window.setTimeout(() => {
        setCopiedKey(cur => (cur === key ? null : cur));
      }, 1800);
    } catch {
      toast.error('复制失败，请手动选中文字复制');
    }
  }

  return (
    <>
      <Dialog open={Boolean(qa)} onOpenChange={v => !v && onClose()}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageSquareQuote className="h-4 w-4 text-[var(--brand)]" />
              原始消息出处
            </DialogTitle>
          </DialogHeader>

          {qa ? (
            <div className="mt-3 space-y-3 text-xs">
              {/* Q&A Context Summary */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="rounded-md bg-[var(--brand-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--brand)]">
                      {qa.scopeTag}
                    </span>
                    <span className="font-semibold text-[var(--text-primary)]">{qa.question}</span>
                  </div>

                  {primaryChatLink ? (
                    <a
                      href={primaryChatLink}
                      target="_blank"
                      rel="noreferrer"
                      className="pressable inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--brand)] transition-colors hover:bg-[var(--brand)] hover:text-white"
                      title="唤起飞书客户端并打开该群聊"
                    >
                      <Users className="h-3 w-3" />
                      在飞书打开群聊
                      <ExternalLink className="h-2.5 w-2.5 opacity-80" />
                    </a>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--text-muted)]">
                  <span>来源：{qa.sourceLabel || '人工录入'}</span>
                  {qa.sourceOccurredAt ? (
                    <span className="tabular-nums">
                      信息时间：{formatDateTimeFull(qa.sourceOccurredAt)}
                    </span>
                  ) : null}
                  {qa.expiresAt ? (
                    <span className="tabular-nums text-amber-700 dark:text-amber-300">
                      有效期至：{formatDateTimeFull(qa.expiresAt)}
                    </span>
                  ) : null}
                </div>

                {qa.curatedReason ? (
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    AI 说明：{qa.curatedReason}
                  </div>
                ) : null}

                {primaryChatLink ? (
                  <div className="text-[10.5px] text-[var(--text-muted)]">
                    飞书暂未开放单条消息直达接口；点「在飞书打开群聊」可直接唤起飞书进群，点单条消息「复制」可在群内搜索原话定位。
                  </div>
                ) : null}
              </div>

              {/* Verbatim Original Messages */}
              {qa.sourceEvidence.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] px-4 py-8 text-center text-[11px] text-[var(--text-muted)]">
                  该条目暂无关联的原始聊天消息（人工录入或旧版本提取）。重新执行历史回溯或增量同步后，新条目会自动附带原始出处。
                </div>
              ) : (
                <div className="max-h-[48dvh] space-y-2 overflow-y-auto pr-0.5">
                  {qa.sourceEvidence.map((ev, idx) => {
                    const sender = ev.senderName || '群成员';
                    const initial = sender.slice(0, 1);
                    const rowKey = `${ev.messageId || idx}-${idx}`;
                    const evChatId = ev.chatId || primaryChatId;
                    const evChatLink = buildFeishuChatAppLink(evChatId);
                    const evGroupName = ev.chatName || fallbackGroupName;
                    const { attachments, displayText, copyText } = resolveEvidenceDisplay(ev);
                    const isCopied = copiedKey === rowKey;

                    return (
                      <div
                        key={rowKey}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--brand-soft)] text-[10px] font-semibold text-[var(--brand)]">
                              {initial}
                            </span>
                            <span className="font-medium text-[var(--text-primary)]">{sender}</span>
                            {ev.sentAt ? (
                              <span className="tabular-nums text-[var(--text-muted)]">
                                {formatDateTimeFull(ev.sentAt)}
                              </span>
                            ) : null}
                            {evGroupName ? (
                              evChatLink ? (
                                <a
                                  href={evChatLink}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={`在飞书打开群聊「${evGroupName}」`}
                                  className="inline-flex max-w-[180px] items-center gap-1 rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--brand-soft)] hover:text-[var(--brand)]"
                                >
                                  <Users className="h-2.5 w-2.5 shrink-0 opacity-75" />
                                  <span className="truncate">{evGroupName}</span>
                                  <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-65" />
                                </a>
                              ) : (
                                <span className="inline-flex max-w-[180px] items-center gap-1 rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  <Users className="h-2.5 w-2.5 shrink-0 opacity-75" />
                                  <span className="truncate">{evGroupName}</span>
                                </span>
                              )
                            ) : null}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {copyText ? (
                              <button
                                type="button"
                                onClick={() => void handleCopySnippet(rowKey, copyText)}
                                title="复制原话，便于在飞书群内搜索定位"
                                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                              >
                                {isCopied ? (
                                  <>
                                    <Check className="h-2.5 w-2.5 text-emerald-500" />
                                    <span className="text-emerald-600 dark:text-emerald-400">已复制</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-2.5 w-2.5" />
                                    <span>复制</span>
                                  </>
                                )}
                              </button>
                            ) : null}
                            {ev.messageId && !ev.messageId.startsWith('line_') ? (
                              <span
                                title={ev.messageId}
                                className="font-mono text-[10px] text-[var(--text-muted)]"
                              >
                                #{ev.messageId.slice(-8)}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {attachments.length > 0 ? (
                          <div className="flex flex-wrap gap-2 pt-0.5">
                            {attachments.map((att, aIdx) => {
                              const isVideo =
                                att.kind === 'video' || att.mediaType?.startsWith('video/');
                              if (isVideo) {
                                return (
                                  <div
                                    key={`${rowKey}-att-${aIdx}`}
                                    className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-stone-950"
                                  >
                                    <video
                                      src={att.url}
                                      controls
                                      playsInline
                                      preload="metadata"
                                      className="max-h-44 max-w-[240px] bg-black"
                                    />
                                  </div>
                                );
                              }
                              return (
                                <EvidenceImageThumb
                                  key={`${rowKey}-att-${aIdx}`}
                                  att={att}
                                  onZoom={setZoomImage}
                                />
                              );
                            })}
                          </div>
                        ) : null}

                        {displayText ? (
                          <p className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-secondary)]">
                            {displayText}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          <DialogFooter className="mt-4">
            <Button variant="secondary" size="sm" onClick={onClose}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Lightbox for zooming evidence screenshots */}
      <Dialog open={Boolean(zoomImage)} onOpenChange={open => !open && setZoomImage(null)}>
        <DialogContent className="max-w-3xl p-3">
          <DialogTitle className="truncate pr-8 text-xs font-medium text-[var(--text-secondary)]">
            {zoomImage?.name ?? '群消息图片'}
          </DialogTitle>
          {zoomImage ? (
            <div className="mt-2 flex max-h-[78vh] items-center justify-center overflow-auto rounded-xl bg-[var(--surface-canvas)] p-2">
              <img
                src={zoomImage.url}
                alt={zoomImage.name}
                className="max-h-[74vh] max-w-full rounded-lg object-contain"
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
