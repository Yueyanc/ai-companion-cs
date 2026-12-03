import { useChat, type UIMessage } from '@ai-sdk/react';
import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  AttachmentPrimitive,
  AuiIf,
  ComposerPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
  type AttachmentAdapter,
  type CompleteAttachment,
  type FileMessagePartProps,
  type PendingAttachment,
  type ReasoningMessagePartProps,
  type ToolCallMessagePartProps
} from '@assistant-ui/react';
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import type {
  Client,
  Conversation,
  ConversationMessage,
  MessageAttachment
} from '@companion/protocol';
import { DefaultChatTransport } from 'ai';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Brain,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  CornerDownRight,
  Eye,
  FileText,
  Film,
  History,
  ImagePlus,
  KeyRound,
  Loader2,
  Maximize2,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  UserCheck,
  Wrench,
  X,
  ZoomIn
} from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '../../components/ui/dialog';
import { cn } from '../../lib/utils';

type PreviewMediaItem = { kind: 'image' | 'video'; url: string; name: string };

const MediaPreviewContext = createContext<((media: PreviewMediaItem) => void) | null>(null);

const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|mkv|avi)(?:$|\?)/i;

function isVideoFileOrMeta(mediaType?: string, filename?: string): boolean {
  if (mediaType?.toLowerCase().startsWith('video/')) return true;
  if (filename && VIDEO_EXT_RE.test(filename)) return true;
  return false;
}

function toAbsoluteMediaUrl(url: string): string {
  if (!url) return '';
  if (url.startsWith('/') && typeof window !== 'undefined') {
    return new URL(url, window.location.origin).toString();
  }
  return url;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

async function compressImageToBlob(file: File): Promise<{ blob: Blob; mediaType: string }> {
  // Keep small files and animated GIFs untouched
  if (file.type === 'image/gif' || file.size <= 450 * 1024) {
    return { blob: file, mediaType: file.type || 'image/png' };
  }

  try {
    const bitmap = await createImageBitmap(file);
    const MAX_EDGE = 1600;
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return { blob: file, mediaType: file.type || 'image/png' };
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(b => resolve(b), 'image/jpeg', 0.86)
    );
    if (!blob) {
      return { blob: file, mediaType: file.type || 'image/png' };
    }
    return { blob, mediaType: 'image/jpeg' };
  } catch {
    return { blob: file, mediaType: file.type || 'image/png' };
  }
}

async function uploadMediaBinary(
  blob: Blob,
  mediaType: string,
  filename: string
): Promise<{ url: string; mediaType: string; filename: string; kind: 'image' | 'video' }> {
  const res = await fetch('/api/media/upload', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': mediaType || 'application/octet-stream',
      'x-filename': encodeURIComponent(filename)
    },
    body: blob
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(errBody?.message || `媒体上传失败 (${res.status})`);
  }
  const data = (await res.json()) as {
    attachment: { url: string; mediaType: string; filename: string; kind: 'image' | 'video' };
  };
  return data.attachment;
}

class MultimodalMediaAttachmentAdapter implements AttachmentAdapter {
  accept = 'image/*,video/*';

  async add({ file }: { file: File }): Promise<PendingAttachment> {
    const isImage = file.type.startsWith('image/');
    const isVideo = isVideoFileOrMeta(file.type, file.name);
    if (!isImage && !isVideo) {
      toast.error('支持发送图片（PNG/JPG/WebP/GIF）或视频（MP4/MOV/WebM）');
      throw new Error('不支持的文件格式');
    }
    if (isImage && file.size > 15 * 1024 * 1024) {
      toast.error('单张图片请小于 15MB');
      throw new Error('图片体积过大');
    }
    if (isVideo && file.size > 50 * 1024 * 1024) {
      toast.error('单个视频请小于 50MB');
      throw new Error('视频体积过大');
    }
    return {
      id: `${isVideo ? 'vid' : 'img'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type: isVideo ? 'file' : 'image',
      name: file.name || (isVideo ? `video-${Date.now()}.mp4` : `screenshot-${Date.now()}.png`),
      contentType: file.type || (isVideo ? 'video/mp4' : 'image/png'),
      file,
      status: { type: 'requires-action', reason: 'composer-send' }
    };
  }

  async send(attachment: PendingAttachment): Promise<CompleteAttachment> {
    const isVideo = isVideoFileOrMeta(
      attachment.contentType || attachment.file.type,
      attachment.name
    );

    if (isVideo) {
      const mime = attachment.file.type || attachment.contentType || 'video/mp4';
      const uploaded = await uploadMediaBinary(attachment.file, mime, attachment.name);
      const wireUrl = toAbsoluteMediaUrl(uploaded.url);
      return {
        id: attachment.id,
        type: 'file',
        name: uploaded.filename || attachment.name,
        contentType: uploaded.mediaType || mime,
        content: [
          {
            type: 'file',
            data: wireUrl,
            mimeType: uploaded.mediaType || mime,
            filename: uploaded.filename || attachment.name
          }
        ],
        status: { type: 'complete' }
      };
    }

    const { blob, mediaType } = await compressImageToBlob(attachment.file);
    try {
      const uploaded = await uploadMediaBinary(blob, mediaType, attachment.name);
      const wireUrl = toAbsoluteMediaUrl(uploaded.url);
      return {
        id: attachment.id,
        type: 'image',
        name: uploaded.filename || attachment.name,
        contentType: uploaded.mediaType || mediaType,
        content: [{ type: 'image', image: wireUrl }],
        status: { type: 'complete' }
      };
    } catch {
      // Fallback to inline data URL for small images if upload fails
      const dataUrl = await readFileAsDataUrl(
        blob instanceof File ? blob : new File([blob], attachment.name, { type: mediaType })
      );
      return {
        id: attachment.id,
        type: 'image',
        name: attachment.name,
        contentType: mediaType,
        content: [{ type: 'image', image: dataUrl }],
        status: { type: 'complete' }
      };
    }
  }

  async remove(): Promise<void> {
    // No-op: local object URLs are revoked on unmount
  }
}

function useAttachmentMediaPreview(): { kind: 'image' | 'video'; url: string; name: string } {
  const name = useAuiState(s => s.attachment.name || '媒体文件');
  const contentType = useAuiState(s => s.attachment.contentType || '');
  const file = useAuiState(s => s.attachment.file);
  // IMPORTANT: useAuiState uses React 19 useSyncExternalStore (Object.is equality).
  // Selectors MUST return primitives or stable store references — never fresh `{}` literals!
  const directUrl = useAuiState(s => {
    const parts = s.attachment.content;
    if (!parts) return '';
    for (const p of parts) {
      if (p.type === 'image' && typeof p.image === 'string') return p.image;
      if (p.type === 'file' && typeof p.data === 'string') return p.data;
    }
    return '';
  });
  const directMimeType = useAuiState(s => {
    const parts = s.attachment.content;
    if (!parts) return '';
    for (const p of parts) {
      if (p.type === 'image' && typeof p.image === 'string') {
        return s.attachment.contentType || 'image/jpeg';
      }
      if (p.type === 'file' && typeof p.data === 'string') {
        return p.mimeType || s.attachment.contentType || '';
      }
    }
    return '';
  });

  const [blobUrl, setBlobUrl] = useState('');
  useEffect(() => {
    if (directUrl || !file) {
      setBlobUrl('');
      return;
    }
    const created = URL.createObjectURL(file);
    setBlobUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [directUrl, file]);

  const kind: 'image' | 'video' = isVideoFileOrMeta(
    directMimeType || contentType || file?.type,
    name
  )
    ? 'video'
    : 'image';

  return { kind, url: directUrl || blobUrl, name };
}

function ComposerMediaThumb() {
  const { kind, url, name } = useAttachmentMediaPreview();
  const openPreview = useContext(MediaPreviewContext);

  return (
    <AttachmentPrimitive.Root className="group relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-subtle)] shadow-[var(--shadow-xs)]">
      {url ? (
        <button
          type="button"
          onClick={() => openPreview?.({ kind, url, name })}
          title={`预览 ${name}`}
          className="relative h-full w-full cursor-pointer"
        >
          {kind === 'video' ? (
            <>
              <video
                src={url}
                muted
                playsInline
                preload="metadata"
                className="h-full w-full bg-stone-950 object-cover"
              />
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-white">
                  <Play className="h-3 w-3 translate-x-[0.5px] fill-current" />
                </span>
              </span>
            </>
          ) : (
            <img src={url} alt={name} className="h-full w-full object-cover" />
          )}
        </button>
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-0.5 text-[10px] text-[var(--text-muted)]">
          {kind === 'video' ? <Film className="h-4 w-4" /> : null}
          <span>{kind === 'video' ? '视频' : '图片'}</span>
        </div>
      )}
      <AttachmentPrimitive.Remove asChild>
        <button
          type="button"
          title={kind === 'video' ? '移除视频' : '移除图片'}
          className="pressable absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-stone-900/75 text-white shadow hover:bg-rose-600 cursor-pointer"
        >
          <X className="h-3 w-3" />
        </button>
      </AttachmentPrimitive.Remove>
    </AttachmentPrimitive.Root>
  );
}

function MessageMediaAttachment() {
  const { kind, url, name } = useAttachmentMediaPreview();
  const openPreview = useContext(MediaPreviewContext);
  if (!url) return null;

  if (kind === 'video') {
    return (
      <AttachmentPrimitive.Root className="group relative overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-stone-950 shadow-[var(--shadow-xs)]">
        <video
          src={url}
          controls
          playsInline
          preload="metadata"
          className="max-h-60 max-w-[300px] bg-black"
        />
        <button
          type="button"
          onClick={() => openPreview?.({ kind: 'video', url, name })}
          title={`全屏播放：${name}`}
          className="pressable absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-stone-950/70 px-1.5 py-0.5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 cursor-pointer"
        >
          <Maximize2 className="h-2.5 w-2.5" />
          放大
        </button>
      </AttachmentPrimitive.Root>
    );
  }

  return (
    <AttachmentPrimitive.Root className="group relative overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] shadow-[var(--shadow-xs)]">
      <button
        type="button"
        onClick={() => openPreview?.({ kind: 'image', url, name })}
        title={`查看大图：${name}`}
        className="relative block max-h-56 max-w-[260px] cursor-pointer overflow-hidden"
      >
        <img
          src={url}
          alt={name}
          className="max-h-56 max-w-[260px] object-cover transition-transform duration-200 group-hover:scale-[1.02]"
        />
        <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-stone-950/65 px-1.5 py-0.5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100">
          <ZoomIn className="h-2.5 w-2.5" />
          查看大图
        </span>
      </button>
    </AttachmentPrimitive.Root>
  );
}

const TOOL_META: Record<
  string,
  { label: string; runningLabel: string; icon: React.ComponentType<{ className?: string }> }
> = {
  search_qa: { label: '检索精选 Q&A', runningLabel: '正在检索精选 Q&A…', icon: Search },
  search_docs: { label: '检索飞书知识库', runningLabel: '正在检索飞书知识库…', icon: BookOpen },
  read_full_doc: { label: '通读完整 SOP', runningLabel: '正在通读完整 SOP…', icon: FileText },
  inspect_doc_media: {
    label: '识别文档图片/视频',
    runningLabel: '正在看图识别 SOP 内容…',
    icon: Eye
  },
  send_media_to_user: {
    label: '发送图片/视频给学员',
    runningLabel: '正在准备发送图片/视频…',
    icon: ImagePlus
  },
  verify_project_status: {
    label: '二次核验项目在推状态',
    runningLabel: '正在二次确认项目是否在正常运行…',
    icon: ShieldCheck
  },
  search_conversation_history: {
    label: '回溯历史聊天记录',
    runningLabel: '正在检索历史聊天记录…',
    icon: History
  },
  update_client_memory: {
    label: '更新学员长期记忆',
    runningLabel: '正在更新学员记忆…',
    icon: Brain
  },
  schedule_followup: {
    label: '预约主动跟进',
    runningLabel: '正在预约主动跟进…',
    icon: CalendarClock
  },
  handoff_to_human: {
    label: '转人工运营接待',
    runningLabel: '正在转人工并发送告警…',
    icon: UserCheck
  },
  redeem_activation_code: {
    label: '核销陪跑激活码',
    runningLabel: '正在核销激活码…',
    icon: KeyRound
  }
};

const STARTER_PROMPTS = [
  {
    title: '问单价与报备',
    prompt: 'CapCut 拉新美区多少钱一单？怎么开白报备？'
  },
  {
    title: '纯小白起步',
    prompt: '我是纯小白想做番茄小说推文，手机和账号怎么准备？'
  },
  {
    title: '测查单转人工',
    prompt: '我昨天回填了 5 单怎么后台没统计到，帮我查一下转人工'
  }
];

function dbMessagesToUiMessages(dbMessages: ConversationMessage[]): UIMessage[] {
  return dbMessages
    .filter(m => m.role === 'customer' || m.role === 'assistant' || m.role === 'human_agent')
    .map(m => {
      if (m.role === 'customer') {
        const parts: UIMessage['parts'] = [];
        for (const att of m.attachments ?? []) {
          parts.push({
            type: 'file',
            url: toAbsoluteMediaUrl(att.url),
            mediaType: att.mediaType,
            filename: att.filename
          });
        }
        if (m.content.trim()) {
          parts.push({ type: 'text', text: m.content });
        }
        return {
          id: m.id,
          role: 'user' as const,
          parts
        };
      }
      const parts: UIMessage['parts'] = [];
      if (m.reasoningText && m.reasoningText.trim()) {
        parts.push({
          type: 'reasoning',
          text: m.reasoningText.trim(),
          state: 'done'
        });
      }
      m.toolTraces.forEach((tr, idx) => {
        parts.push({
          type: 'dynamic-tool',
          toolName: tr.toolName,
          toolCallId: `${m.id}_tr_${idx}`,
          state: 'output-available',
          input: tr.args,
          output: { summary: tr.resultPreview, durationMs: tr.durationMs }
        });
      });
      parts.push({
        type: 'text',
        text: m.role === 'human_agent' ? `**【人工运营回复】**\n\n${m.content}` : m.content
      });
      for (const att of m.attachments ?? []) {
        parts.push({
          type: 'file',
          url: toAbsoluteMediaUrl(att.url),
          mediaType: att.mediaType,
          filename: att.filename
        });
      }
      return {
        id: m.id,
        role: 'assistant' as const,
        parts
      };
    });
}

function summarizeToolResult(toolName: string, result: unknown): {
  summary: string;
  docTitles: string[];
} {
  if (!result || typeof result !== 'object') {
    return { summary: result ? String(result).slice(0, 100) : '', docTitles: [] };
  }
  const obj = result as Record<string, unknown>;
  if (typeof obj.summary === 'string') {
    return { summary: obj.summary, docTitles: [] };
  }
  if (typeof obj.error === 'string') {
    return { summary: obj.error, docTitles: [] };
  }
  if ((toolName === 'search_docs' || toolName === 'search_qa') && Array.isArray(obj.hits)) {
    const hits = obj.hits as Array<Record<string, unknown>>;
    const rerank = obj.rerank as
      | { applied?: boolean; filteredCount?: number; topScore?: number }
      | undefined;
    const titles = Array.from(
      new Set(
        hits
          .map(h => String(h.docTitle ?? h.question ?? '').trim())
          .filter(Boolean)
      )
    ).slice(0, 4);
    if (hits.length === 0) {
      if (rerank?.applied && (rerank.filteredCount ?? 0) > 0) {
        return {
          summary: `未命中高相关条目（Rerank 已过滤 ${rerank.filteredCount} 条无关结果）`,
          docTitles: []
        };
      }
      return { summary: '未命中相关条目', docTitles: [] };
    }
    const rerankSuffix = rerank?.applied
      ? ` · Rerank 精排 (最高 ${Number(rerank.topScore ?? 0).toFixed(2)}${(rerank.filteredCount ?? 0) > 0 ? `，过滤 ${rerank.filteredCount} 条无关` : ''})`
      : '';
    return {
      summary: `命中 ${hits.length} 条${rerankSuffix}`,
      docTitles: titles
    };
  }
  if (toolName === 'read_full_doc' && typeof obj.title === 'string') {
    const mediaCount = Array.isArray(obj.mediaRefs) ? obj.mediaRefs.length : 0;
    return {
      summary:
        mediaCount > 0
          ? `已通读《${obj.title}》（含 ${mediaCount} 个图片/视频）`
          : `已通读《${obj.title}》`,
      docTitles: []
    };
  }
  if (toolName === 'inspect_doc_media') {
    const count = Number(obj.inspectedCount ?? 0);
    return {
      summary: count > 0 ? `已看图识别 ${count} 个文档素材` : '未识别到有效画面信息',
      docTitles: []
    };
  }
  if (toolName === 'send_media_to_user') {
    const attached = Array.isArray(obj.attached)
      ? (obj.attached as Array<{ kind?: string }>)
      : [];
    const imgCount = attached.filter(a => a.kind !== 'video').length;
    const vidCount = attached.filter(a => a.kind === 'video').length;
    const parts: string[] = [];
    if (imgCount > 0) parts.push(`${imgCount} 张图片`);
    if (vidCount > 0) parts.push(`${vidCount} 段视频`);
    return {
      summary: parts.length > 0 ? `已发送 ${parts.join('、')}` : '未附带有效图片/视频',
      docTitles: []
    };
  }
  if (toolName === 'verify_project_status' && Array.isArray(obj.results)) {
    const labelMap: Record<string, string> = {
      active: '在推',
      active_no_pause_notice: '活跃',
      likely_paused_or_delisted: '已暂停/下架',
      conflicting_check_dates: '⚠️冲突/疑似停推',
      unverified: '未确认'
    };
    const items = (obj.results as Array<Record<string, unknown>>).map(r => {
      const name = String(r.projectName ?? '').trim();
      const hint = String(r.statusHint ?? '');
      return `${name}(${labelMap[hint] ?? hint})`;
    });
    return {
      summary: items.length > 0 ? items.join('、') : '未核验到项目状态',
      docTitles: []
    };
  }
  if (toolName === 'update_client_memory') {
    const added = Number(obj.addedCount ?? 0);
    const superseded = Number(obj.supersededCount ?? 0);
    return { summary: `新增 ${added} 条记忆，归档 ${superseded} 条`, docTitles: [] };
  }
  if (toolName === 'schedule_followup' && obj.ok) {
    return { summary: '已创建 48h 窗口内跟进任务', docTitles: [] };
  }
  if (toolName === 'handoff_to_human' && obj.ok) {
    return { summary: '已切换人工接待并推送飞书告警', docTitles: [] };
  }
  return { summary: '执行完成', docTitles: [] };
}

function extractReasoningHeadline(raw: string): string {
  const firstLine = raw
    .split('\n')
    .map(l => l.replace(/^[#>*\s`]+/, '').replace(/\*+/g, '').trim())
    .find(Boolean);
  if (!firstLine) return '';
  return firstLine.length > 42 ? `${firstLine.slice(0, 42)}…` : firstLine;
}

function AssistantLiveStatus({
  label,
  hasPrecedingContent
}: {
  label: string;
  hasPrecedingContent: boolean;
}) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const started = Date.now();
    setElapsedSec(0);
    const timer = window.setInterval(() => {
      setElapsedSec((Date.now() - started) / 1000);
    }, 150);
    return () => window.clearInterval(timer);
  }, [label]);

  return (
    <div
      className={cn(
        'flex items-center gap-2.5 text-[12.5px]',
        hasPrecedingContent ? 'mt-2.5 border-t border-[var(--border-subtle)]/70 pt-2.5' : 'py-0.5'
      )}
    >
      <span className="inline-flex items-center gap-1" aria-hidden="true">
        <span className="typing-dot" />
        <span className="typing-dot" />
        <span className="typing-dot" />
      </span>
      <span className="text-shimmer font-medium">{label}</span>
      {elapsedSec >= 0.5 ? (
        <span className="ml-auto font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
          {elapsedSec.toFixed(1)}s
        </span>
      ) : null}
    </div>
  );
}

const SuppressEmptyPart = () => null;

function SimulatorReasoning({ text, status }: ReasoningMessagePartProps) {
  const isRunning = status.type === 'running';
  const [userPinned, setUserPinned] = useState<boolean | null>(null);
  const [autoOpen, setAutoOpen] = useState<boolean>(isRunning);
  const [elapsedSec, setElapsedSec] = useState(0);
  const startedAtRef = useRef<number | null>(null);
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isRunning) return;
    setAutoOpen(true);
    if (startedAtRef.current === null) {
      startedAtRef.current = Date.now();
    }
    const timer = window.setInterval(() => {
      if (startedAtRef.current !== null) {
        setElapsedSec((Date.now() - startedAtRef.current) / 1000);
      }
    }, 150);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  useEffect(() => {
    if (isRunning) return;
    if (!autoOpen) return;
    const t = window.setTimeout(() => setAutoOpen(false), 650);
    return () => window.clearTimeout(t);
  }, [isRunning, autoOpen]);

  useEffect(() => {
    if (isRunning && scrollBoxRef.current) {
      scrollBoxRef.current.scrollTop = scrollBoxRef.current.scrollHeight;
    }
  }, [isRunning, text]);

  const isOpen = userPinned !== null ? userPinned : autoOpen;
  const trimmed = text.trim();
  const charCount = trimmed.length;
  const headline = useMemo(() => extractReasoningHeadline(trimmed), [trimmed]);

  if (!trimmed && !isRunning) return null;

  return (
    <div
      className={cn(
        'chat-msg-enter my-1.5 rounded-xl border transition-colors',
        isRunning
          ? 'border-[var(--brand-border)] bg-[var(--brand-soft)]/35'
          : 'border-[var(--border-subtle)] bg-[var(--surface-subtle)]/55'
      )}
    >
      <button
        type="button"
        onClick={() => setUserPinned(!isOpen)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] hover:bg-[var(--surface-hover)]/50 rounded-xl cursor-pointer"
      >
        {isRunning ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--brand)]" />
        ) : (
          <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--brand)] opacity-80" />
        )}

        {isRunning ? (
          <span className="text-shimmer font-medium shrink-0">正在深度思考…</span>
        ) : (
          <span className="font-medium text-[var(--text-secondary)] shrink-0">深度思考</span>
        )}

        {!isOpen && headline ? (
          <span className="truncate text-[11px] text-[var(--text-muted)]">· {headline}</span>
        ) : null}

        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {elapsedSec > 0.2 ? (
            <span className="rounded-md bg-[var(--surface-card)]/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
              {elapsedSec.toFixed(1)}s
            </span>
          ) : null}
          {!isRunning && charCount > 0 ? (
            <span className="text-[10.5px] tabular-nums text-[var(--text-muted)]">
              {charCount} 字
            </span>
          ) : null}
          <ChevronRight
            className={cn(
              'h-3.5 w-3.5 text-[var(--text-muted)] transition-transform duration-150',
              isOpen && 'rotate-90'
            )}
          />
        </span>
      </button>

      <div className="collapse-grid" data-open={isOpen ? 'true' : 'false'}>
        <div>
          <div
            ref={scrollBoxRef}
            className="max-h-56 overflow-y-auto border-t border-[var(--border-subtle)] px-3 py-2.5"
          >
            <div className="md-prose border-l-2 border-[var(--brand-border)] pl-2.5 text-[12px] leading-relaxed text-[var(--text-secondary)] [&_p]:text-[var(--text-secondary)] [&_p]:my-1 [&_strong]:text-[var(--text-primary)]">
              {trimmed ? (
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{trimmed}</ReactMarkdown>
              ) : (
                <span>正在推演检索策略与回复思路…</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function SimulatorToolCall({
  toolName,
  args,
  result,
  isError: isToolResultError,
  status
}: ToolCallMessagePartProps<Record<string, unknown>, unknown>) {
  const [expanded, setExpanded] = useState(false);

  // Dedicated T3-Code style inline pill for live mid-turn user steering
  if (toolName === 'user_steer') {
    const steerText =
      args && typeof args === 'object' && typeof args.message === 'string'
        ? args.message.trim()
        : '';
    return (
      <div className="chat-msg-enter my-1.5 flex items-start gap-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)]/55 px-3 py-2 text-[12px]">
        <CornerDownRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--brand)]" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-[var(--brand)]">实时引导已送达</span>
            <span className="text-[10.5px] text-[var(--text-muted)]">模型已即时吸收并调整回复</span>
          </div>
          {steerText ? (
            <div className="mt-0.5 break-words text-[12px] text-[var(--text-primary)]">
              {steerText}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const meta = TOOL_META[toolName] ?? {
    label: toolName,
    runningLabel: `正在调用 ${toolName}…`,
    icon: Wrench
  };
  const Icon = meta.icon;
  const isRunning = status.type === 'running';
  const isError =
    Boolean(isToolResultError) ||
    (status.type === 'incomplete' &&
      (status.reason === 'error' || status.reason === 'other'));
  const isAbortedWithoutResult =
    !isRunning && !isError && (status.type === 'incomplete' || result === undefined);
  const statusErrorText =
    status.type === 'incomplete' && 'error' in status && status.error != null
      ? typeof status.error === 'string'
        ? status.error
        : status.error instanceof Error
          ? status.error.message
          : JSON.stringify(status.error)
      : isToolResultError && typeof result === 'string'
        ? result
        : '';
  const { summary: rawSummary, docTitles } = useMemo(
    () => (isRunning ? { summary: '', docTitles: [] } : summarizeToolResult(toolName, result)),
    [isRunning, toolName, result]
  );
  const summary =
    rawSummary ||
    (isError
      ? statusErrorText.slice(0, 80) || '调用失败'
      : isAbortedWithoutResult
        ? '未执行完成（调用中断）'
        : '');

  const queryPreview =
    args && typeof args === 'object'
      ? Array.isArray(args.projectNames)
        ? args.projectNames.map(v => String(v)).join('、')
        : String(args.query ?? args.question ?? args.topic ?? args.reason ?? args.code ?? '').trim()
      : '';

  return (
    <div
      className={cn(
        'my-1.5 rounded-xl border text-[11.5px] transition-colors',
        isRunning
          ? 'border-[var(--brand-border)] bg-[var(--brand-soft)]/35'
          : isError
            ? 'border-rose-500/30 bg-rose-500/5'
            : isAbortedWithoutResult
              ? 'border-amber-500/30 bg-amber-500/5'
              : 'border-[var(--border-subtle)] bg-[var(--surface-subtle)]/70'
      )}
    >
      <button
        type="button"
        onClick={() => setExpanded(e => !e)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--surface-hover)]/60 rounded-xl cursor-pointer"
      >
        {isRunning ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--brand)]" />
        ) : isError ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
        ) : isAbortedWithoutResult ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
        )}
        <Icon className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
        <span
          className={cn(
            'font-medium',
            isRunning ? 'text-shimmer' : 'text-[var(--text-primary)]'
          )}
        >
          {isRunning ? meta.runningLabel : meta.label}
        </span>
        {queryPreview ? (
          <span className="truncate rounded bg-[var(--surface-card)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
            {queryPreview}
          </span>
        ) : null}
        {!isRunning && summary ? (
          <span className="truncate text-[11px] text-[var(--text-muted)]">· {summary}</span>
        ) : null}
        <ChevronRight
          className={cn(
            'ml-auto h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150',
            expanded && 'rotate-90'
          )}
        />
      </button>

      {!isRunning && docTitles.length > 0 ? (
        <div className="flex flex-wrap gap-1 px-2.5 pb-2">
          {docTitles.map(title => (
            <span
              key={title}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300"
            >
              <FileText className="h-2.5 w-2.5" />
              {title}
            </span>
          ))}
        </div>
      ) : null}

      <div className="collapse-grid" data-open={expanded ? 'true' : 'false'}>
        <div>
          <div className="border-t border-[var(--border-subtle)] px-3 py-2 space-y-1.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
            <div>
              <div className="mb-0.5 text-[10px] font-sans font-semibold text-[var(--text-muted)]">
                调用参数
              </div>
              <pre className="max-h-32 overflow-auto rounded-lg bg-[var(--surface-canvas)] p-2">
                {JSON.stringify(args ?? {}, null, 2)}
              </pre>
            </div>
            {!isRunning && result !== undefined ? (
              <div>
                <div className="mb-0.5 text-[10px] font-sans font-semibold text-[var(--text-muted)]">
                  返回结果
                </div>
                <pre className="max-h-44 overflow-auto rounded-lg bg-[var(--surface-canvas)] p-2">
                  {JSON.stringify(result, null, 2).slice(0, 2000)}
                </pre>
              </div>
            ) : !isRunning && (isError || isAbortedWithoutResult) ? (
              <div>
                <div className="mb-0.5 text-[10px] font-sans font-semibold text-rose-500">
                  异常说明
                </div>
                <pre className="max-h-32 overflow-auto rounded-lg bg-[var(--surface-canvas)] p-2 whitespace-pre-wrap break-words">
                  {statusErrorText || '该工具未收到返回结果（模型调用提前中断或参数异常）'}
                </pre>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function SimulatorMarkdownText() {
  return (
    <MarkdownTextPrimitive
      remarkPlugins={[remarkGfm]}
      smooth
      className="md-prose text-[13px] leading-relaxed text-[var(--text-primary)]"
    />
  );
}

function SimulatorAssistantMediaPart({ data, mimeType, filename }: FileMessagePartProps) {
  const openPreview = useContext(MediaPreviewContext);
  const rawUrl = typeof data === 'string' ? data.trim() : '';
  if (!rawUrl) return null;

  const url = toAbsoluteMediaUrl(rawUrl);
  const isVideo =
    isVideoFileOrMeta(mimeType, filename) || VIDEO_EXT_RE.test(rawUrl) || /#video$/i.test(rawUrl);
  const displayName = filename?.trim() || (isVideo ? 'AI 发送的视频' : 'AI 发送的图片');

  if (isVideo) {
    return (
      <div className="my-2 mr-2 inline-block max-w-full align-top">
        <div className="group relative overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-stone-950 shadow-[var(--shadow-xs)]">
          <video
            src={url}
            controls
            playsInline
            preload="metadata"
            className="block max-h-72 max-w-[360px] bg-black"
          />
          <button
            type="button"
            onClick={() => openPreview?.({ kind: 'video', url, name: displayName })}
            title={`全屏播放：${displayName}`}
            className="pressable absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-stone-950/70 px-1.5 py-0.5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 cursor-pointer"
          >
            <Maximize2 className="h-2.5 w-2.5" />
            放大
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="my-2 mr-2 inline-block max-w-full align-top">
      <button
        type="button"
        onClick={() => openPreview?.({ kind: 'image', url, name: displayName })}
        title={`查看大图：${displayName}`}
        className="group relative block max-h-64 max-w-[320px] cursor-pointer overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] shadow-[var(--shadow-xs)]"
      >
        <img
          src={url}
          alt={displayName}
          loading="lazy"
          className="block max-h-64 max-w-[320px] object-contain transition-transform duration-200 group-hover:scale-[1.015]"
        />
        <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-stone-950/65 px-1.5 py-0.5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100">
          <ZoomIn className="h-2.5 w-2.5" />
          查看大图
        </span>
      </button>
    </div>
  );
}

function UserMessage() {
  const hasAttachments = useAuiState(s => (s.message.attachments?.length ?? 0) > 0);
  const hasText = useAuiState(s =>
    s.message.content.some(p => p.type === 'text' && p.text.trim().length > 0)
  );

  return (
    <MessagePrimitive.Root className="chat-msg-enter group flex flex-col items-end gap-1.5 py-1.5">
      {hasAttachments ? (
        <div className="flex max-w-[82%] flex-wrap justify-end gap-1.5">
          <MessagePrimitive.Attachments
            components={{
              Image: MessageMediaAttachment,
              File: MessageMediaAttachment,
              Attachment: MessageMediaAttachment
            }}
          />
        </div>
      ) : null}

      {hasText ? (
        <div className="max-w-[82%] rounded-2xl rounded-tr-md bg-[var(--brand)] px-3.5 py-2.5 text-[13px] leading-relaxed text-white shadow-[var(--shadow-xs)] whitespace-pre-wrap break-words">
          <MessagePrimitive.Parts />
        </div>
      ) : null}

      {hasText ? (
        <ActionBarPrimitive.Root
          hideWhenRunning
          autohide="not-last"
          className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100"
        >
          <ActionBarPrimitive.Copy asChild>
            <button
              type="button"
              title="复制消息"
              className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[10.5px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <AuiIf condition={s => s.message.isCopied}>
                <Check className="h-3 w-3 text-emerald-500" />
              </AuiIf>
              <AuiIf condition={s => !s.message.isCopied}>
                <Copy className="h-3 w-3" />
              </AuiIf>
            </button>
          </ActionBarPrimitive.Copy>
        </ActionBarPrimitive.Root>
      ) : null}
    </MessagePrimitive.Root>
  );
}

function AssistantMessage() {
  const isRunning = useAuiState(s => s.message.status?.type === 'running');

  const liveStatusCode = useAuiState(s => {
    if (s.message.status?.type !== 'running') return '';
    const content = s.message.content;
    if (content.length === 0) return 'init';

    const hasActiveTool = content.some(p => p.type === 'tool-call' && p.result === undefined);
    if (hasActiveTool) return '';

    const last = content[content.length - 1];
    if (last?.type === 'text' && last.text.trim().length > 0) return '';
    if (last?.type === 'reasoning') return '';

    const hasCompletedTools = content.some(p => p.type === 'tool-call');
    const hasPreceding = content.some(p => p.type !== 'text' || p.text.trim().length > 0);
    if (hasCompletedTools) return hasPreceding ? 'after_tools_sep' : 'after_tools';
    return hasPreceding ? 'composing_sep' : 'composing';
  });

  const liveStatusLabel =
    liveStatusCode === 'init'
      ? '正在思考并分析学员问题…'
      : liveStatusCode.startsWith('after_tools')
        ? '正在结合检索结果思考并组织回复…'
        : liveStatusCode.startsWith('composing')
          ? '正在组织回复…'
          : '';
  const liveStatusHasPreceding = liveStatusCode.endsWith('_sep');

  return (
    <MessagePrimitive.Root className="chat-msg-enter group flex items-start gap-2.5 py-2">
      <div
        className={cn(
          'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 text-white shadow-[var(--shadow-xs)] transition-shadow',
          isRunning && 'avatar-pulse'
        )}
      >
        <Sparkles className={cn('h-3.5 w-3.5', isRunning && 'animate-pulse')} />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div
          className={cn(
            'rounded-2xl rounded-tl-md border px-4 py-3 transition-colors',
            isRunning
              ? 'border-[var(--brand-border)]/70 bg-[var(--surface-canvas)]/90'
              : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)]/75'
          )}
        >
          <MessagePrimitive.Parts
            components={{
              Empty: SuppressEmptyPart,
              Reasoning: SimulatorReasoning,
              Text: SimulatorMarkdownText,
              File: SimulatorAssistantMediaPart,
              tools: { Fallback: SimulatorToolCall }
            }}
          />

          {liveStatusLabel ? (
            <AssistantLiveStatus
              label={liveStatusLabel}
              hasPrecedingContent={liveStatusHasPreceding}
            />
          ) : null}

          <MessagePrimitive.Error>
            <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-700 dark:text-rose-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <ErrorPrimitive.Message />
            </div>
          </MessagePrimitive.Error>
        </div>

        <ActionBarPrimitive.Root
          hideWhenRunning
          className="flex items-center gap-1 pl-1 opacity-0 transition-opacity group-hover:opacity-100"
        >
          <ActionBarPrimitive.Copy asChild>
            <button
              type="button"
              className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <AuiIf condition={s => s.message.isCopied}>
                <Check className="h-3 w-3 text-emerald-500" />
                <span>已复制</span>
              </AuiIf>
              <AuiIf condition={s => !s.message.isCopied}>
                <Copy className="h-3 w-3" />
                <span>复制</span>
              </AuiIf>
            </button>
          </ActionBarPrimitive.Copy>

          <ActionBarPrimitive.Reload asChild>
            <button
              type="button"
              className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className="h-3 w-3" />
              <span>重新生成</span>
            </button>
          </ActionBarPrimitive.Reload>
        </ActionBarPrimitive.Root>
      </div>
    </MessagePrimitive.Root>
  );
}

function ComposerAttachmentStrip() {
  const count = useAuiState(s => s.composer.attachments.length);
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap gap-2 px-1 pb-2">
      <ComposerPrimitive.Attachments
        components={{
          Image: ComposerMediaThumb,
          File: ComposerMediaThumb,
          Attachment: ComposerMediaThumb
        }}
      />
    </div>
  );
}

function SimulatorComposer({
  client,
  mediaAdapter,
  onFallbackSend
}: {
  client: Client;
  mediaAdapter: MultimodalMediaAttachmentAdapter;
  onFallbackSend: (text: string, attachments: MessageAttachment[]) => Promise<void>;
}) {
  const aui = useAui();
  const isRunning = useAuiState(s => s.thread.isRunning);
  const isEmpty = useAuiState(s => s.composer.isEmpty);
  const [steeringPending, setSteeringPending] = useState(false);

  const handleSteerSubmit = useCallback(async () => {
    if (steeringPending) return;
    const composerState = aui.composer().getState();
    const text = composerState.text.trim();
    const pendingAtts = composerState.attachments;
    if (!text && pendingAtts.length === 0) return;

    setSteeringPending(true);
    try {
      const uploadedAttachments: MessageAttachment[] = [];
      for (const att of pendingAtts) {
        let completed: CompleteAttachment | null = null;
        if (att.status.type === 'complete' && 'content' in att) {
          completed = att as CompleteAttachment;
        } else if (att.file) {
          completed = await mediaAdapter.send(att as PendingAttachment);
        }
        if (!completed) continue;
        for (const part of completed.content) {
          if (part.type === 'image' && typeof part.image === 'string') {
            uploadedAttachments.push({
              kind: 'image',
              url: part.image,
              mediaType: completed.contentType || 'image/jpeg',
              filename: completed.name || 'image.jpg'
            });
          } else if (part.type === 'file' && typeof part.data === 'string') {
            const isVid = isVideoFileOrMeta(part.mimeType || completed.contentType, completed.name);
            uploadedAttachments.push({
              kind: isVid ? 'video' : 'image',
              url: part.data,
              mediaType: part.mimeType || completed.contentType || (isVid ? 'video/mp4' : 'image/jpeg'),
              filename: completed.name || (isVid ? 'video.mp4' : 'image.jpg')
            });
          }
        }
      }

      // Clear composer immediately for snappy T3-Code-style responsiveness
      aui.composer().reset();

      const res = await companionApi.steerSimulatorMessage({
        externalUserId: client.externalUserId,
        content: text,
        attachments: uploadedAttachments
      });

      if (res.mode === 'steered') {
        toast.success('已实时引导发送给模型');
      } else if (res.mode === 'handoff') {
        toast.info('当前会话正由人工接管，AI 已静音');
      } else {
        // Stream finished just before steering arrived — seamlessly submit as a normal turn
        await onFallbackSend(text, uploadedAttachments);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发送实时引导失败');
    } finally {
      setSteeringPending(false);
    }
  }, [aui, client.externalUserId, mediaAdapter, onFallbackSend, steeringPending]);

  const handleInputKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!isRunning) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      if (!isEmpty && !steeringPending) {
        e.preventDefault();
        void handleSteerSubmit();
      }
    }
  };

  return (
    <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]/45 p-3">
      <ComposerPrimitive.Root
        className={cn(
          'rounded-2xl border bg-[var(--surface-card)] p-2 shadow-[var(--shadow-xs)] transition-all focus-within:border-[var(--brand)] focus-within:ring-2 focus-within:ring-[var(--brand)]/15',
          isRunning ? 'border-[var(--brand-border)]' : 'border-[var(--border-strong)]'
        )}
      >
        <ComposerAttachmentStrip />

        <div className="flex items-end gap-1.5">
          <ComposerPrimitive.AddAttachment asChild>
            <button
              type="button"
              title="发送图片或视频（也可直接 Ctrl+V 粘贴截图或拖拽文件）"
              className="pressable inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--brand)] cursor-pointer"
            >
              <ImagePlus className="h-4 w-4" />
            </button>
          </ComposerPrimitive.AddAttachment>

          <ComposerPrimitive.Input
            rows={1}
            autoFocus
            addAttachmentOnPaste
            onKeyDown={handleInputKeyDown}
            placeholder={
              isRunning
                ? 'AI 回复中，直接输入并回车可实时引导模型…'
                : `以「${client.nickname}」身份提问，或粘贴/拖拽截图与视频…`
            }
            className="max-h-36 min-h-[36px] flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />

          <AuiIf condition={s => !s.thread.isRunning}>
            <ComposerPrimitive.Send asChild>
              <button
                type="button"
                title="发送"
                className="pressable inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--brand)] text-white shadow-[var(--shadow-xs)] transition-colors hover:bg-[var(--brand-hover)] disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </ComposerPrimitive.Send>
          </AuiIf>

          <AuiIf condition={s => s.thread.isRunning}>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={isEmpty || steeringPending}
                onClick={() => void handleSteerSubmit()}
                title="立即发送给正在回复的模型（实时引导）"
                className="pressable inline-flex h-8 shrink-0 items-center gap-1 rounded-xl bg-[var(--brand)] px-2.5 text-[11.5px] font-medium text-white shadow-[var(--shadow-xs)] transition-colors hover:bg-[var(--brand-hover)] disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
              >
                {steeringPending ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <CornerDownRight className="h-3 w-3" />
                )}
                引导
              </button>

              <ComposerPrimitive.Cancel asChild>
                <button
                  type="button"
                  title="停止生成"
                  className="pressable inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-600/12 text-rose-600 transition-colors hover:bg-rose-600 hover:text-white dark:text-rose-400 cursor-pointer"
                >
                  <Square className="h-3 w-3 fill-current" />
                </button>
              </ComposerPrimitive.Cancel>
            </div>
          </AuiIf>
        </div>
      </ComposerPrimitive.Root>
    </div>
  );
}

export interface SimulatorThreadProps {
  client: Client;
  conversation: Conversation | null;
  initialMessages: ConversationMessage[];
  onTurnFinished: () => void;
  onReleaseToAi: () => void;
  onRequestClear: () => void;
}

export function SimulatorThread({
  client,
  conversation,
  initialMessages,
  onTurnFinished,
  onReleaseToAi,
  onRequestClear
}: SimulatorThreadProps) {
  const clientRef = useRef(client);
  clientRef.current = client;

  const [previewMedia, setPreviewMedia] = useState<PreviewMediaItem | null>(null);

  const initialUiMessages = useMemo(
    () => dbMessagesToUiMessages(initialMessages),
    // Only evaluate on mount (parent remounts via key when switching testers or clearing history)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const mediaAdapter = useMemo(() => new MultimodalMediaAttachmentAdapter(), []);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/simulator/stream',
        credentials: 'include',
        body: () => ({
          externalUserId: clientRef.current.externalUserId,
          nickname: clientRef.current.nickname,
          tier: clientRef.current.tier,
          allowedScopes: clientRef.current.allowedScopes
        })
      }),
    []
  );

  const chat = useChat({
    id: client.id,
    messages: initialUiMessages,
    transport,
    onFinish: () => {
      onTurnFinished();
    },
    onError: err => {
      toast.error(err.message || '流式对话请求失败');
    }
  });

  const runtime = useAISDKRuntime(chat, {
    joinStrategy: 'none',
    adapters: { attachments: mediaAdapter }
  });

  const handleFallbackSend = useCallback(
    async (text: string, attachments: MessageAttachment[]) => {
      const parts: UIMessage['parts'] = [];
      for (const att of attachments) {
        parts.push({
          type: 'file',
          url: toAbsoluteMediaUrl(att.url),
          mediaType: att.mediaType,
          filename: att.filename
        });
      }
      if (text.trim()) {
        parts.push({ type: 'text', text: text.trim() });
      }
      if (parts.length === 0) return;
      await chat.sendMessage({ parts });
    },
    [chat]
  );

  return (
    <MediaPreviewContext.Provider value={setPreviewMedia}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ComposerPrimitive.AttachmentDropzone className="group/drop flex h-full min-h-0 flex-col bg-[var(--surface-card)] transition-colors data-[dragging=true]:bg-[var(--brand-soft)]/25 data-[dragging=true]:ring-2 data-[dragging=true]:ring-inset data-[dragging=true]:ring-[var(--brand)]">
          <ThreadPrimitive.Root className="flex h-full min-h-0 flex-col">
            {/* Compact Active Tester Header */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                    {client.nickname}
                  </h2>
                  <span className="rounded-md bg-[var(--surface-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                    {client.externalUserId}
                  </span>
                  <span className="hidden items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700 sm:inline-flex dark:text-emerald-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    SSE · 支持图/视频
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                  支持选图/视频、Ctrl+V 粘贴截图或拖拽录屏，实时测试多模态 AI 排查与知识库陪跑
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {conversation?.mode === 'human_handoff' ? (
                  <Button variant="amber-soft" size="xs" onClick={onReleaseToAi}>
                    <AlertTriangle className="h-3 w-3" />
                    人工接管中 · 交还 AI
                  </Button>
                ) : null}

                <Button
                  variant="ghost"
                  size="xs"
                  onClick={onRequestClear}
                  title="清空当前测试员的历史聊天记录"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清空记录
                </Button>
              </div>
            </div>

            {/* Auto-scrolling Message Viewport */}
            <div className="relative min-h-0 flex-1">
              <ThreadPrimitive.Viewport className="flex h-full flex-col overflow-y-auto px-4 py-3 scroll-smooth">
                <ThreadPrimitive.Empty>
                  <div className="my-auto flex flex-col items-center justify-center py-10 text-center space-y-4">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)] shadow-[var(--shadow-xs)]">
                      <Sparkles className="h-5 w-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-[var(--text-primary)]">
                        以「{client.nickname}」身份开始实时 SSE 陪跑调试
                      </p>
                      <p className="max-w-md text-xs text-[var(--text-muted)]">
                        绘唐 · 漫像工坊拉新教程与 Q&A 已就绪；可直接发文字，或粘贴/拖拽报错截图与操作录屏视频测试多模态 AI 诊断
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2 pt-1 max-w-xl">
                      {STARTER_PROMPTS.map(item => (
                        <ThreadPrimitive.Suggestion
                          key={item.prompt}
                          prompt={item.prompt}
                          send
                          className="pressable rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 text-left text-[11.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--brand-border)] hover:bg-[var(--brand-soft)]/50 hover:text-[var(--brand)] cursor-pointer"
                        >
                          <div className="text-[10px] font-semibold text-[var(--brand)]">
                            {item.title}
                          </div>
                          <div className="mt-0.5 line-clamp-1">{item.prompt}</div>
                        </ThreadPrimitive.Suggestion>
                      ))}
                    </div>
                  </div>
                </ThreadPrimitive.Empty>

                <ThreadPrimitive.Messages
                  components={{
                    UserMessage,
                    AssistantMessage
                  }}
                />
              </ThreadPrimitive.Viewport>

              {/* Subtle Drop Indicator Overlay */}
              <div className="pointer-events-none absolute inset-3 hidden items-center justify-center rounded-2xl border-2 border-dashed border-[var(--brand)] bg-[var(--surface-card)]/90 backdrop-blur-xs group-data-[dragging=true]/drop:flex">
                <div className="flex flex-col items-center gap-1.5 text-[var(--brand)]">
                  <ImagePlus className="h-7 w-7" />
                  <span className="text-xs font-semibold">松开即可添加图片或视频到对话</span>
                </div>
              </div>

              <ThreadPrimitive.ScrollToBottom asChild>
                <button
                  type="button"
                  title="回到底部"
                  className="pressable absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)]/95 px-2.5 text-[11px] font-medium text-[var(--text-secondary)] shadow-[var(--shadow-sm)] backdrop-blur-sm hover:text-[var(--text-primary)] disabled:hidden"
                >
                  <ArrowDown className="h-3 w-3" />
                  最新消息
                </button>
              </ThreadPrimitive.ScrollToBottom>
            </div>

            {/* Composer Input with Image/Video Attachment + Mid-Turn Live Steering */}
            <SimulatorComposer
              client={client}
              mediaAdapter={mediaAdapter}
              onFallbackSend={handleFallbackSend}
            />
          </ThreadPrimitive.Root>
        </ComposerPrimitive.AttachmentDropzone>
      </AssistantRuntimeProvider>

      {/* Full-size Image & Video Lightbox */}
      <Dialog open={Boolean(previewMedia)} onOpenChange={open => !open && setPreviewMedia(null)}>
        <DialogContent className="max-w-3xl p-3">
          <DialogTitle className="truncate pr-8 text-xs font-medium text-[var(--text-secondary)]">
            {previewMedia?.name ?? (previewMedia?.kind === 'video' ? '视频播放' : '图片预览')}
          </DialogTitle>
          {previewMedia ? (
            <div className="mt-2 flex max-h-[78vh] items-center justify-center overflow-auto rounded-xl bg-[var(--surface-canvas)] p-2">
              {previewMedia.kind === 'video' ? (
                <video
                  src={previewMedia.url}
                  controls
                  autoPlay
                  playsInline
                  className="max-h-[74vh] max-w-full rounded-lg bg-black"
                />
              ) : (
                <img
                  src={previewMedia.url}
                  alt={previewMedia.name}
                  className="max-h-[74vh] max-w-full rounded-lg object-contain"
                />
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </MediaPreviewContext.Provider>
  );
}
