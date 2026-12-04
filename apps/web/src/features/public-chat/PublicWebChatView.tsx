import type {
  ConversationMode,
  MessageAttachment,
  PublicChatMessage,
  PublicChatSessionResponse
} from '@companion/protocol';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Headphones,
  ImagePlus,
  Loader2,
  MessageSquarePlus,
  Moon,
  Sparkles,
  Square,
  Sun,
  X
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import { toast } from 'sonner';
import { useTheme } from '../../lib/theme';
import { cn } from '../../lib/utils';

const VISITOR_TOKEN_STORAGE_KEY = 'companion_web_visitor_token_v1';

const QUICK_PROMPTS = [
  '新手小白适合从哪个项目开始？',
  '海外项目起步需要准备什么？',
  '怎么提交报备和作品回填？',
  '审核通过后多久结算打款？'
];

const URL_LINK_REGEX = /(https?:\/\/[^\s\u4e00-\u9fff<>'"）)】」》]+)/gi;

function renderLinkifiedText(text: string, isCustomerBubble: boolean): ReactNode {
  const parts = text.split(URL_LINK_REGEX);
  return parts.map((part, idx) => {
    if (idx % 2 === 1 && /^https?:\/\//i.test(part)) {
      // Trim trailing punctuation that might have been glued onto the URL
      const trailingMatch = part.match(/([.,;:!?，。；：！？]+)$/);
      const cleanUrl = trailingMatch ? part.slice(0, -trailingMatch[1]!.length) : part;
      const suffix = trailingMatch ? trailingMatch[1] : '';
      return (
        <span key={idx}>
          <a
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              'underline underline-offset-2 break-all transition-opacity',
              isCustomerBubble
                ? 'text-white/95 hover:opacity-80'
                : 'text-[var(--brand)] hover:opacity-80'
            )}
          >
            {cleanUrl}
          </a>
          {suffix}
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function formatMessageTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(d);
  } catch {
    return '';
  }
}

function readStoredVisitorToken(): string {
  try {
    return window.localStorage.getItem(VISITOR_TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveStoredVisitorToken(token: string): void {
  try {
    window.localStorage.setItem(VISITOR_TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore restricted storage environments (e.g. private iframe)
  }
}

export function PublicWebChatView() {
  const { resolvedTheme, setTheme } = useTheme();
  const toggleTheme = useCallback(() => {
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  }, [resolvedTheme, setTheme]);

  const [visitorToken, setVisitorToken] = useState<string>(() => readStoredVisitorToken());
  const [brandName, setBrandName] = useState<string>('绘唐 / 漫像工坊');
  const [mode, setMode] = useState<ConversationMode>('ai_active');
  const [messages, setMessages] = useState<PublicChatMessage[]>([]);
  const [initializing, setInitializing] = useState(true);

  const [input, setInput] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<MessageAttachment[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null);
  const [handoffPending, setHandoffPending] = useState(false);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isNearBottomRef = useRef(true);
  const tokenRef = useRef(visitorToken);
  tokenRef.current = visitorToken;

  useEffect(() => {
    document.title = `${brandName} · 在线客服`;
  }, [brandName]);

  const buildHeaders = useCallback((extra?: Record<string, string>): Record<string, string> => {
    const headers: Record<string, string> = { ...(extra ?? {}) };
    if (tokenRef.current) {
      headers['x-visitor-token'] = tokenRef.current;
    }
    return headers;
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto'
    });
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 96;
    isNearBottomRef.current = nearBottom;
    setShowScrollBottom(!nearBottom);
  }, []);

  const initSession = useCallback(
    async (reset = false) => {
      try {
        const res = await fetch('/api/public/chat/session', {
          method: 'POST',
          credentials: 'include',
          headers: buildHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(reset ? { reset: true } : {})
        });
        if (!res.ok) {
          throw new Error(`初始化会话失败 (${res.status})`);
        }
        const data = (await res.json()) as PublicChatSessionResponse;
        setVisitorToken(data.visitorToken);
        tokenRef.current = data.visitorToken;
        saveStoredVisitorToken(data.visitorToken);
        setBrandName(data.brandName || '绘唐 / 漫像工坊');
        setMode(data.mode || 'ai_active');
        setMessages(Array.isArray(data.messages) ? data.messages : []);
        if (reset) {
          setPendingAttachments([]);
          setInput('');
          setStreamingText('');
          setStreamingStatus(null);
          toast.success('已开启新的匿名对话');
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '连接客服失败，请刷新重试');
      } finally {
        setInitializing(false);
      }
    },
    [buildHeaders]
  );

  useEffect(() => {
    void initSession(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [initSession]);

  // Poll messages lightly while idle & visible so live human mentor replies appear in real time
  useEffect(() => {
    if (initializing || isStreaming || !visitorToken) return;
    const interval = window.setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/public/chat/messages', {
          credentials: 'include',
          headers: buildHeaders()
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          mode?: ConversationMode;
          brandName?: string;
          messages?: PublicChatMessage[];
        };
        if (data.brandName) setBrandName(data.brandName);
        if (data.mode) setMode(data.mode);
        if (Array.isArray(data.messages)) {
          setMessages(prev => {
            if (
              prev.length === data.messages!.length &&
              prev[prev.length - 1]?.id === data.messages![data.messages!.length - 1]?.id &&
              prev[prev.length - 1]?.content === data.messages![data.messages!.length - 1]?.content
            ) {
              return prev;
            }
            return data.messages!;
          });
        }
      } catch {
        // Silent background poll failure
      }
    }, 3000);
    return () => window.clearInterval(interval);
  }, [initializing, isStreaming, visitorToken, buildHeaders]);

  // Keep pinned to bottom on new messages / streaming chunks when user hasn't scrolled up
  useEffect(() => {
    if (isNearBottomRef.current) {
      scrollToBottom(false);
    }
  }, [messages.length, streamingText, streamingStatus, scrollToBottom]);

  // Auto-grow composer textarea
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 136)}px`;
  }, [input]);

  const uploadImageFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files).filter(f => f.type.startsWith('image/'));
      if (list.length === 0) {
        toast.error('当前仅支持发送图片或截图（PNG / JPG / WebP）');
        return;
      }
      const remaining = Math.max(0, 4 - pendingAttachments.length);
      if (remaining === 0) {
        toast.info('单条消息最多附带 4 张图片');
        return;
      }
      const batch = list.slice(0, remaining);
      setUploadingCount(c => c + batch.length);

      for (const file of batch) {
        if (file.size > 10 * 1024 * 1024) {
          toast.error(`「${file.name}」超过 10MB 限制`);
          setUploadingCount(c => Math.max(0, c - 1));
          continue;
        }
        try {
          const res = await fetch('/api/public/chat/upload', {
            method: 'POST',
            credentials: 'include',
            headers: buildHeaders({
              'Content-Type': file.type || 'image/png',
              'X-Filename': encodeURIComponent(file.name || 'screenshot.png')
            }),
            body: file
          });
          const data = (await res.json().catch(() => ({}))) as {
            attachment?: MessageAttachment;
            message?: string;
          };
          if (!res.ok || !data.attachment) {
            throw new Error(data.message || '图片上传失败');
          }
          setPendingAttachments(prev => [...prev, data.attachment!]);
        } catch (err) {
          toast.error(err instanceof Error ? err.message : '图片上传失败');
        } finally {
          setUploadingCount(c => Math.max(0, c - 1));
        }
      }
    },
    [pendingAttachments.length, buildHeaders]
  );

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        void uploadImageFiles(imageFiles);
      }
    },
    [uploadImageFiles]
  );

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDraggingFile(false);
      if (e.dataTransfer?.files?.length) {
        void uploadImageFiles(e.dataTransfer.files);
      }
    },
    [uploadImageFiles]
  );

  const handleSend = useCallback(
    async (overrideText?: string) => {
      const text = (overrideText !== undefined ? overrideText : input).trim();
      const attachmentsToSend = overrideText !== undefined ? [] : [...pendingAttachments];
      if (!text && attachmentsToSend.length === 0) return;
      if (isStreaming || uploadingCount > 0) return;

      if (overrideText === undefined) {
        setInput('');
        setPendingAttachments([]);
      }

      const tempCustomerId = `temp_u_${Date.now()}`;
      const optimisticCustomer: PublicChatMessage = {
        id: tempCustomerId,
        role: 'customer',
        content: text,
        attachments: attachmentsToSend,
        createdAt: new Date().toISOString()
      };

      isNearBottomRef.current = true;
      setMessages(prev => [...prev, optimisticCustomer]);
      setIsStreaming(true);
      setStreamingText('');
      setStreamingStatus(mode === 'human_handoff' ? null : '正在思考回复…');

      const controller = new AbortController();
      abortRef.current = controller;

      let accumulated = '';
      try {
        const res = await fetch('/api/public/chat/stream', {
          method: 'POST',
          credentials: 'include',
          headers: buildHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            content: text,
            attachments: attachmentsToSend
          }),
          signal: controller.signal
        });

        if (!res.ok || !res.body) {
          const errJson = (await res.json().catch(() => ({}))) as { message?: string };
          throw new Error(errJson.message || `发送失败 (${res.status})`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';
        let finalMessageReceived = false;

        const processLine = (rawLine: string) => {
          const line = rawLine.replace(/\r$/, '');
          if (!line) {
            currentEvent = 'message';
            return;
          }
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
            return;
          }
          if (!line.startsWith('data:')) return;
          const payloadStr = line.slice(5).trim();
          if (!payloadStr) return;

          let data: Record<string, unknown>;
          try {
            data = JSON.parse(payloadStr) as Record<string, unknown>;
          } catch {
            return;
          }

          if (currentEvent === 'start') {
            if (typeof data.mode === 'string') setMode(data.mode as ConversationMode);
            if (data.customerMessage && typeof data.customerMessage === 'object') {
              const savedCustomer = data.customerMessage as PublicChatMessage;
              setMessages(prev =>
                prev.map(m => (m.id === tempCustomerId ? savedCustomer : m))
              );
            }
          } else if (currentEvent === 'status' && typeof data.label === 'string') {
            setStreamingStatus(data.label);
          } else if (currentEvent === 'delta' && typeof data.text === 'string') {
            accumulated += data.text;
            setStreamingStatus(null);
            setStreamingText(accumulated);
          } else if (currentEvent === 'done') {
            finalMessageReceived = true;
            if (typeof data.mode === 'string') setMode(data.mode as ConversationMode);
            if (data.message && typeof data.message === 'object') {
              const savedAssistant = data.message as PublicChatMessage;
              setMessages(prev => {
                if (prev.some(m => m.id === savedAssistant.id)) return prev;
                return [...prev, savedAssistant];
              });
            }
          } else if (currentEvent === 'error' && typeof data.message === 'string') {
            toast.error(data.message);
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            processLine(line);
          }
        }
        if (buffer.trim()) {
          processLine(buffer);
        }

        if (!finalMessageReceived && accumulated.trim()) {
          setMessages(prev => [
            ...prev,
            {
              id: `temp_a_${Date.now()}`,
              role: 'assistant',
              content: accumulated.trim(),
              attachments: [],
              createdAt: new Date().toISOString()
            }
          ]);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          if (accumulated.trim()) {
            setMessages(prev => [
              ...prev,
              {
                id: `aborted_${Date.now()}`,
                role: 'assistant',
                content: accumulated.trim(),
                attachments: [],
                createdAt: new Date().toISOString()
              }
            ]);
          }
        } else {
          toast.error(err instanceof Error ? err.message : '网络开小差了，请稍后重试');
        }
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
        setStreamingText('');
        setStreamingStatus(null);
      }
    },
    [input, pendingAttachments, isStreaming, uploadingCount, mode, buildHeaders]
  );

  const handleRequestHandoff = useCallback(async () => {
    if (handoffPending || mode === 'human_handoff') return;
    setHandoffPending(true);
    try {
      const res = await fetch('/api/public/chat/handoff', {
        method: 'POST',
        credentials: 'include',
        headers: buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ reason: '网页访客主动点击联系人工老师' })
      });
      if (!res.ok) throw new Error('转接人工失败，请稍后再试');
      const data = (await res.json()) as {
        mode?: ConversationMode;
        message?: PublicChatMessage | null;
      };
      if (data.mode) setMode(data.mode);
      if (data.message) {
        setMessages(prev => {
          if (prev.some(m => m.id === data.message!.id)) return prev;
          return [...prev, data.message!];
        });
      }
      isNearBottomRef.current = true;
      toast.success('已为你呼叫真人老师');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '转接人工失败');
    } finally {
      setHandoffPending(false);
    }
  }, [handoffPending, mode, buildHeaders]);

  const handleCopy = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(curr => (curr === id ? null : curr)), 1600);
    } catch {
      toast.error('复制失败，请手动长按选择文字');
    }
  }, []);

  const handleTextareaKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.nativeEvent.isComposing || e.key !== 'Enter') return;
      const isCoarsePointer =
        typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
      // On desktop fine pointer: Enter sends, Shift+Enter inserts newline.
      // On phone/touch: Return inserts newline naturally; user taps Send button.
      if (!isCoarsePointer && !e.shiftKey) {
        e.preventDefault();
        void handleSend();
      }
    },
    [handleSend]
  );

  const canSend = useMemo(
    () =>
      !isStreaming &&
      uploadingCount === 0 &&
      (input.trim().length > 0 || pendingAttachments.length > 0),
    [isStreaming, uploadingCount, input, pendingAttachments.length]
  );

  return (
    <div
      className="h-[100dvh] w-full overflow-hidden overscroll-none bg-[var(--surface-canvas)] text-[var(--text-primary)] md:flex md:items-center md:justify-center md:px-4 md:py-5"
      onDragOver={e => {
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={e => {
        if (e.currentTarget === e.target) setIsDraggingFile(false);
      }}
      onDrop={handleDrop}
    >
      {/* Main Chat Container: Full-bleed native app on mobile, elevated centered card on desktop */}
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--surface-card)] md:h-[min(860px,calc(100dvh-2.5rem))] md:max-w-[820px] md:rounded-[24px] md:border md:border-[var(--border-subtle)] md:shadow-[var(--shadow-md)]">
        {/* Drag-and-drop overlay (desktop) */}
        {isDraggingFile ? (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[var(--brand)]/10 backdrop-blur-[2px]">
            <div className="rounded-2xl border-2 border-dashed border-[var(--brand)] bg-[var(--surface-card)] px-6 py-4 text-sm font-medium text-[var(--brand)] shadow-[var(--shadow-md)]">
              松手即可上传截图发送给老师
            </div>
          </div>
        ) : null}

        {/* Sticky Translucent Header */}
        <header
          className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-card)]/92 backdrop-blur-md"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-14 items-center justify-between gap-2 px-3.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--brand)] text-white shadow-[var(--shadow-xs)]">
                <Sparkles className="h-4.5 w-4.5" />
                <span
                  className={cn(
                    'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--surface-card)]',
                    mode === 'human_handoff' ? 'bg-amber-500' : 'bg-emerald-500'
                  )}
                />
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-[15px] font-semibold leading-tight text-[var(--text-primary)]">
                  {brandName} · 在线客服
                </h1>
                <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                  {mode === 'human_handoff'
                    ? '真人运营老师接待中 · 消息实时送达'
                    : '匿名免登录 · 支持发文字与截图'}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
              {mode === 'ai_active' ? (
                <button
                  type="button"
                  disabled={handoffPending}
                  onClick={() => void handleRequestHandoff()}
                  className="pressable inline-flex h-9 items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/75 px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                  title="呼叫真人老师"
                >
                  {handoffPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Headphones className="h-3.5 w-3.5" />
                  )}
                  <span className="text-[11px] sm:text-xs">转人工</span>
                </button>
              ) : (
                <span className="inline-flex h-7 items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  <Headphones className="h-3 w-3" />
                  人工中
                </span>
              )}

              <button
                type="button"
                onClick={() => {
                  if (messages.length > 0) {
                    setResetConfirmOpen(true);
                  } else {
                    void initSession(true);
                  }
                }}
                className="pressable inline-flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                title="开启新对话"
                aria-label="开启新对话"
              >
                <MessageSquarePlus className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={toggleTheme}
                className="pressable inline-flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                title={resolvedTheme === 'dark' ? '切换浅色模式' : '切换深色模式'}
                aria-label="切换明暗主题"
              >
                {resolvedTheme === 'dark' ? (
                  <Sun className="h-4 w-4" />
                ) : (
                  <Moon className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {mode === 'human_handoff' ? (
            <div className="flex items-center justify-between gap-2 border-t border-emerald-500/15 bg-emerald-500/8 px-4 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
              <span>已为你转接真人老师，请直接在此发送问题或截图，老师回复将实时显示。</span>
            </div>
          ) : null}
        </header>

        {/* Message Scroll Area */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="relative flex-1 overflow-y-auto overscroll-contain px-3.5 py-4 sm:px-5"
        >
          {initializing ? (
            <div className="flex h-full items-center justify-center">
              <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--brand)]" />
                正在连接在线客服…
              </div>
            </div>
          ) : messages.length === 0 && !isStreaming ? (
            <div className="mx-auto flex min-h-full max-w-[560px] flex-col items-center justify-center py-6 text-center">
              <div className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)] ring-1 ring-[var(--brand-border)]">
                <Sparkles className="h-6 w-6" />
              </div>
              <h2 className="text-base font-semibold text-[var(--text-primary)] sm:text-lg">
                你好，有什么可以帮你？
              </h2>
              <p className="mt-1.5 max-w-[420px] text-xs leading-relaxed text-[var(--text-muted)] sm:text-[13px]">
                无需注册登录，直接提问或发送页面截图即可。涉及报备开白、海外起步、视频教程或回填结算，都能直接问我。
              </p>

              <div className="mt-6 grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                {QUICK_PROMPTS.map(prompt => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void handleSend(prompt)}
                    className="pressable group flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-3.5 py-3 text-left text-[13px] leading-snug text-[var(--text-primary)] hover:border-[var(--brand-border)] hover:bg-[var(--brand-soft)]/50"
                  >
                    <span>{prompt}</span>
                    <ArrowUp className="h-3.5 w-3.5 shrink-0 rotate-45 text-[var(--text-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--brand)]" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto flex max-w-[700px] flex-col gap-4 pb-2">
              {messages.map(msg => {
                const isCustomer = msg.role === 'customer';
                const isHumanMentor = msg.role === 'human_agent';
                return (
                  <div
                    key={msg.id}
                    className={cn(
                      'flex flex-col',
                      isCustomer ? 'items-end' : 'items-start'
                    )}
                  >
                    <div className="mb-1 flex items-center gap-1.5 px-1 text-[11px] text-[var(--text-muted)]">
                      {isCustomer ? (
                        <span>我</span>
                      ) : isHumanMentor ? (
                        <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                          <Headphones className="h-3 w-3" />
                          真人陪跑老师
                        </span>
                      ) : (
                        <span>陪跑老师</span>
                      )}
                      {msg.createdAt ? (
                        <span className="tabular-nums opacity-75">
                          {formatMessageTime(msg.createdAt)}
                        </span>
                      ) : null}
                    </div>

                    <div
                      className={cn(
                        'max-w-[88%] space-y-2 break-words rounded-2xl px-3.5 py-2.5 text-[14px] leading-[1.6] whitespace-pre-wrap sm:max-w-[82%]',
                        isCustomer
                          ? 'rounded-br-[6px] bg-[var(--brand)] text-white shadow-[var(--shadow-xs)]'
                          : isHumanMentor
                            ? 'rounded-bl-[6px] border border-emerald-500/20 bg-emerald-500/8 text-[var(--text-primary)]'
                            : 'rounded-bl-[6px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/85 text-[var(--text-primary)]'
                      )}
                    >
                      {msg.attachments && msg.attachments.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {msg.attachments.map((att, idx) => {
                            const isVideo =
                              att.kind === 'video' || att.mediaType?.startsWith('video/');
                            if (isVideo) {
                              return (
                                <div
                                  key={`${msg.id}-att-${idx}`}
                                  className="overflow-hidden rounded-xl border border-black/10 bg-black"
                                >
                                  <video
                                    src={att.url}
                                    controls
                                    playsInline
                                    preload="metadata"
                                    className="max-h-60 max-w-[260px] sm:max-w-[320px]"
                                  />
                                </div>
                              );
                            }
                            return (
                              <button
                                key={`${msg.id}-att-${idx}`}
                                type="button"
                                onClick={() => setLightboxUrl(att.url)}
                                className="pressable block overflow-hidden rounded-xl border border-black/10 bg-black/5"
                              >
                                <img
                                  src={att.url}
                                  alt={att.filename || '图片'}
                                  loading="lazy"
                                  className="max-h-56 max-w-[240px] object-cover sm:max-w-[280px]"
                                />
                              </button>
                            );
                          })}
                        </div>
                      ) : null}

                      {msg.content ? (
                        <div className="select-text">
                          {renderLinkifiedText(msg.content, isCustomer)}
                        </div>
                      ) : null}
                    </div>

                    {!isCustomer && msg.content ? (
                      <button
                        type="button"
                        onClick={() => void handleCopy(msg.id, msg.content)}
                        className="pressable mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-secondary)]"
                      >
                        {copiedId === msg.id ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-500" />
                            <span>已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                    ) : null}
                  </div>
                );
              })}

              {/* Live Streaming Bubble */}
              {isStreaming && mode !== 'human_handoff' ? (
                <div className="flex flex-col items-start">
                  <div className="mb-1 px-1 text-[11px] text-[var(--text-muted)]">陪跑老师</div>
                  <div className="max-w-[88%] break-words rounded-2xl rounded-bl-[6px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/85 px-3.5 py-2.5 text-[14px] leading-[1.6] whitespace-pre-wrap text-[var(--text-primary)] sm:max-w-[82%]">
                    {streamingText ? (
                      <div className="select-text">
                        {renderLinkifiedText(streamingText, false)}
                        <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-[var(--brand)] align-middle" />
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 py-0.5 text-[13px] text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-1">
                          <span className="typing-dot h-1.5 w-1.5 rounded-full bg-[var(--brand)]" />
                          <span className="typing-dot h-1.5 w-1.5 rounded-full bg-[var(--brand)]" />
                          <span className="typing-dot h-1.5 w-1.5 rounded-full bg-[var(--brand)]" />
                        </span>
                        <span>{streamingStatus || '正在整理回复…'}</span>
                      </div>
                    )}
                  </div>
                </div>
              ) : null}

              <div ref={bottomAnchorRef} />
            </div>
          )}

          {/* Floating Scroll-to-Bottom Pill */}
          {showScrollBottom ? (
            <div className="sticky bottom-2 flex justify-center pointer-events-none">
              <button
                type="button"
                onClick={() => {
                  isNearBottomRef.current = true;
                  scrollToBottom(true);
                }}
                className="pressable pointer-events-auto inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)]/95 px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] shadow-[var(--shadow-sm)] backdrop-blur-md hover:text-[var(--text-primary)]"
              >
                <ArrowDown className="h-3.5 w-3.5" />
                回到底部
              </button>
            </div>
          ) : null}
        </div>

        {/* Bottom Composer */}
        <div
          className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 pt-2.5 sm:px-4"
          style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))' }}
        >
          <div className="mx-auto max-w-[700px]">
            {/* Pending image attachments preview */}
            {pendingAttachments.length > 0 || uploadingCount > 0 ? (
              <div className="mb-2 flex flex-wrap items-center gap-2">
                {pendingAttachments.map((att, idx) => (
                  <div
                    key={`${att.url}-${idx}`}
                    className="relative h-14 w-14 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-subtle)]"
                  >
                    <img
                      src={att.url}
                      alt={att.filename}
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAttachments(prev => prev.filter((_, i) => i !== idx))
                      }
                      className="pressable absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/65 text-white"
                      aria-label="移除图片"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
                {uploadingCount > 0 ? (
                  <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)]">
                    <Loader2 className="h-4 w-4 animate-spin text-[var(--brand)]" />
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex items-end gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-canvas)]/75 px-2 py-1.5 focus-within:border-[var(--brand)] focus-within:bg-[var(--surface-card)] focus-within:ring-2 focus-within:ring-[var(--brand-soft)] transition-colors">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={e => {
                  if (e.target.files?.length) {
                    void uploadImageFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                disabled={isStreaming || pendingAttachments.length >= 4}
                onClick={() => fileInputRef.current?.click()}
                className="pressable mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
                title="上传图片或截图（支持粘贴或拖拽）"
                aria-label="上传图片"
              >
                <ImagePlus className="h-4.5 w-4.5" />
              </button>

              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={handleTextareaKeyDown}
                onPaste={handlePaste}
                enterKeyHint="send"
                placeholder={
                  mode === 'human_handoff'
                    ? '发消息或截图给真人老师…'
                    : '输入你想咨询的问题，或粘贴截图…'
                }
                className="public-chat-input max-h-[136px] min-h-[38px] flex-1 resize-none bg-transparent py-2 text-[16px] leading-[1.45] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none md:text-[14px]"
              />

              {isStreaming ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="pressable mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-600 hover:bg-rose-500/25 dark:text-rose-300"
                  title="停止生成"
                  aria-label="停止生成"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={() => void handleSend()}
                  className={cn(
                    'pressable mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors',
                    canSend
                      ? 'bg-[var(--brand)] text-white shadow-[var(--shadow-xs)] hover:bg-[var(--brand-hover)]'
                      : 'bg-[var(--surface-subtle)] text-[var(--text-muted)] opacity-60'
                  )}
                  title="发送消息"
                  aria-label="发送消息"
                >
                  <ArrowUp className="h-4.5 w-4.5" />
                </button>
              )}
            </div>

            <div className="mt-1.5 hidden items-center justify-between px-1 text-[11px] text-[var(--text-muted)] md:flex">
              <span>Enter 发送 · Shift + Enter 换行 · 支持直接粘贴或拖拽截图</span>
              <span>匿名加密对话 · 仅当前浏览器可见</span>
            </div>
          </div>
        </div>
      </div>

      {/* Tap-to-close Fullscreen Image Lightbox */}
      {lightboxUrl ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/82 p-4 backdrop-blur-sm"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="pressable absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
            style={{ top: 'calc(1rem + env(safe-area-inset-top, 0px))' }}
            aria-label="关闭大图"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxUrl}
            alt="预览大图"
            className="max-h-[88dvh] max-w-[94vw] rounded-xl object-contain shadow-2xl"
            onClick={e => e.stopPropagation()}
          />
        </div>
      ) : null}

      {/* New Anonymous Conversation Confirm Sheet/Modal */}
      {resetConfirmOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-3 backdrop-blur-[2px] sm:items-center"
          onClick={() => setResetConfirmOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-5 shadow-[var(--shadow-md)]"
            style={{ marginBottom: 'env(safe-area-inset-bottom, 0px)' }}
            onClick={e => e.stopPropagation()}
          >
            <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
              开启新的匿名对话？
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
              将生成全新的匿名会话，当前页面的聊天记录会被清空（不影响其他设备或历史工单）。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetConfirmOpen(false)}
                className="pressable rounded-xl border border-[var(--border-strong)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setResetConfirmOpen(false);
                  void initSession(true);
                }}
                className="pressable rounded-xl bg-[var(--brand)] px-3.5 py-2 text-xs font-medium text-white hover:bg-[var(--brand-hover)]"
              >
                确认新对话
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
