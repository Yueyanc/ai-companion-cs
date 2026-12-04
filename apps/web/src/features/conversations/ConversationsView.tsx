import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Conversation, ConversationMode } from '@companion/protocol';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { queryKeys } from '../../lib/query-client';
import { cn } from '../../lib/utils';

function renderChannelBadge(openKfId: string) {
  if (openKfId.startsWith('web_')) {
    return (
      <span className="inline-flex items-center gap-0.5 rounded-md bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
        <Globe className="h-2.5 w-2.5" />
        网页访客
      </span>
    );
  }
  if (openKfId.startsWith('sim_')) {
    return (
      <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
        模拟器
      </span>
    );
  }
  return (
    <span className="rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
      微信客服
    </span>
  );
}

export function ConversationsView({ canPromoteQa = true }: { canPromoteQa?: boolean }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<'all' | ConversationMode>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [copiedChatLink, setCopiedChatLink] = useState(false);

  const publicChatUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/chat` : '/chat';

  async function handleCopyPublicChatLink() {
    try {
      await navigator.clipboard.writeText(publicChatUrl);
      setCopiedChatLink(true);
      toast.success('已复制匿名网页客服链接', { description: publicChatUrl });
      window.setTimeout(() => setCopiedChatLink(false), 1800);
    } catch {
      toast.error('复制失败，请手动打开 /chat');
    }
  }

  const {
    data: conversations = [],
    isLoading,
    isFetching,
    refetch
  } = useQuery({
    queryKey: queryKeys.conversations(filter),
    queryFn: () => companionApi.listConversations(filter === 'all' ? undefined : filter),
    refetchInterval: 5000
  });

  useEffect(() => {
    if (conversations.length > 0 && !selectedId) {
      setSelectedId(conversations[0]!.id);
    }
  }, [conversations, selectedId]);

  const { data: detail } = useQuery({
    queryKey: queryKeys.conversation(selectedId ?? ''),
    queryFn: () => companionApi.getConversationDetail(selectedId!),
    enabled: Boolean(selectedId),
    refetchInterval: 5000
  });

  async function handleSendHumanReply() {
    if (!selectedId || !replyText.trim()) return;
    setSending(true);
    try {
      const sent = await companionApi.sendHumanReply(selectedId, replyText.trim());
      setReplyText('');
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.conversation(selectedId) }),
        qc.invalidateQueries({ queryKey: ['conversations'] }),
        qc.invalidateQueries({ queryKey: queryKeys.overview })
      ]);
      if (sent.message.delivery?.state === 'failed') {
        toast.error('微信未送达', {
          description: sent.message.delivery.failReason || '企微客服下发失败'
        });
      } else {
        toast.success('人工回复已发送');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  }

  async function handleToggleMode(conv: Conversation) {
    if (conv.mode === 'human_handoff') {
      await companionApi.releaseConversationToAi(conv.id);
      toast.success('已交还 AI 自动陪跑接待');
    } else {
      await companionApi.takeoverConversation(conv.id);
      toast.info('已切换为人工接管（AI 已静音）');
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.conversation(conv.id) }),
      qc.invalidateQueries({ queryKey: ['conversations'] }),
      qc.invalidateQueries({ queryKey: queryKeys.overview })
    ]);
  }

  async function handlePromote(messageId: string) {
    await companionApi.promoteMessageToQa(messageId, '通用');
    await qc.invalidateQueries({ queryKey: ['qa'] });
    await qc.invalidateQueries({ queryKey: queryKeys.overview });
    toast.success('已沉淀为待审核 Q&A 草稿', {
      description: '可前往「Q&A 脱敏审核」一键上架'
    });
  }

  return (
    <div className="grid h-[calc(100vh-8rem)] min-h-[540px] grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left list */}
      <div className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-sm)] lg:col-span-4">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 p-3">
          <div className="flex items-center gap-1">
            {(
              [
                ['all', '全部'],
                ['human_handoff', '待人工'],
                ['ai_active', 'AI 接待']
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setFilter(val)}
                className={cn(
                  'pressable rounded-lg px-2.5 py-1 text-xs font-medium',
                  filter === val
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px] text-[var(--text-secondary)]"
              onClick={() => void handleCopyPublicChatLink()}
              title={`复制匿名客服网页链接：${publicChatUrl}`}
            >
              {copiedChatLink ? (
                <Check className="h-3 w-3 text-emerald-500" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              网页客服
            </Button>
            <a
              href="/chat"
              target="_blank"
              rel="noopener noreferrer"
              className="pressable inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              title="新标签页打开匿名网页客服"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <Button variant="ghost" size="icon" onClick={() => void refetch()}>
              <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} />
            </Button>
          </div>
        </div>

        <div className="flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto">
          {isLoading ? (
            <div className="p-3 space-y-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full rounded-xl" />
              ))}
            </div>
          ) : conversations.length === 0 ? (
            <div className="p-10 text-center text-xs text-[var(--text-muted)]">暂无会话记录</div>
          ) : (
            conversations.map(conv => (
              <button
                key={conv.id}
                type="button"
                onClick={() => setSelectedId(conv.id)}
                className={cn(
                  'w-full p-3.5 text-left transition-colors',
                  selectedId === conv.id
                    ? 'bg-[var(--brand-soft)]'
                    : 'hover:bg-[var(--surface-canvas)]'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-xs font-semibold">
                      {conv.clientNickname || conv.externalUserId}
                    </span>
                    {renderChannelBadge(conv.openKfId)}
                  </div>
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium',
                      conv.mode === 'human_handoff'
                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                        : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    )}
                  >
                    {conv.mode === 'human_handoff' ? '人工接管' : 'AI 接待'}
                  </span>
                </div>
                <p className="mt-1 truncate text-[11px] text-[var(--text-muted)]">
                  {conv.lastMessagePreview || '（空消息）'}
                </p>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Right detail */}
      <div className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-sm)] lg:col-span-8">
        {detail ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 p-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold">{detail.conversation.clientNickname}</h3>
                  {renderChannelBadge(detail.conversation.openKfId)}
                  <span className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                    {detail.conversation.clientTier === 'agency' ? '重点合作团长' : 'C 端陪跑学员'}
                  </span>
                </div>
                {detail.conversation.handoffReason ? (
                  <p className="mt-0.5 flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-300">
                    <AlertCircle className="h-3 w-3" />
                    转人工原因：{detail.conversation.handoffReason}
                  </p>
                ) : null}
              </div>

              <Button
                variant={detail.conversation.mode === 'human_handoff' ? 'emerald' : 'danger-soft'}
                size="sm"
                onClick={() => void handleToggleMode(detail.conversation)}
              >
                {detail.conversation.mode === 'human_handoff' ? (
                  <>
                    <Bot className="h-3.5 w-3.5" />
                    交还 AI 陪跑
                  </>
                ) : (
                  <>
                    <UserCheck className="h-3.5 w-3.5" />
                    人工立即接管
                  </>
                )}
              </Button>
            </div>

            {detail.conversation.rollingSummary ? (
              <details className="border-b border-[var(--border-subtle)] bg-sky-500/5 px-4 py-2 text-xs">
                <summary className="cursor-pointer select-none font-medium text-sky-700 dark:text-sky-300">
                  早期对话滚动摘要（已压缩 {detail.conversation.compactedMessageCount} 条）
                </summary>
                <div className="mt-2 max-h-36 overflow-y-auto whitespace-pre-wrap leading-relaxed text-[var(--text-secondary)]">
                  {detail.conversation.rollingSummary}
                </div>
              </details>
            ) : null}

            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {detail.messages.map(msg => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === 'customer' ? 'items-start' : 'items-end'
                  }`}
                >
                  <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                    {msg.role === 'customer' ? (
                      detail.conversation.clientNickname
                    ) : msg.role === 'human_agent' ? (
                      '真人导师回复'
                    ) : msg.modelUsed === 'wecom-safe-retry' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                        <ShieldCheck className="h-3 w-3" />
                        AI 陪跑 · 合规自动补发
                      </span>
                    ) : (
                      `AI 陪跑 (${msg.modelUsed || 'agent'})`
                    )}
                  </div>
                  <div
                    className={cn(
                      'max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap space-y-2',
                      msg.role === 'customer'
                        ? 'border border-[var(--border-subtle)] bg-[var(--surface-canvas)]'
                        : msg.role === 'human_agent'
                          ? 'bg-emerald-600 text-white shadow-[var(--shadow-xs)]'
                          : 'bg-[var(--brand)] text-white shadow-[var(--shadow-xs)]',
                      msg.delivery?.state === 'failed' && 'ring-2 ring-rose-500/50 opacity-85',
                      msg.delivery?.state === 'recovered' && 'ring-1 ring-amber-500/50 opacity-75'
                    )}
                  >
                    {msg.attachments && msg.attachments.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {msg.attachments.map((att, idx) => {
                          const isVideo =
                            att.kind === 'video' || att.mediaType?.startsWith('video/');
                          if (isVideo) {
                            return (
                              <div
                                key={`${msg.id}-att-${idx}`}
                                className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-stone-950"
                              >
                                <video
                                  src={att.url}
                                  controls
                                  playsInline
                                  preload="metadata"
                                  className="max-h-52 max-w-[260px] bg-black"
                                />
                              </div>
                            );
                          }
                          return (
                            <a
                              key={`${msg.id}-att-${idx}`}
                              href={att.url}
                              target="_blank"
                              rel="noreferrer"
                              className="block overflow-hidden rounded-lg border border-[var(--border-subtle)]"
                            >
                              <img
                                src={att.url}
                                alt={att.filename}
                                className="max-h-44 max-w-[220px] object-cover"
                              />
                            </a>
                          );
                        })}
                      </div>
                    ) : null}
                    {msg.content ? <div>{msg.content}</div> : null}
                  </div>
                  {msg.delivery?.state === 'failed' ? (
                    <div className="mt-1 inline-flex max-w-[82%] items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-300">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      <span>
                        微信未送达：{msg.delivery.failReason || '企微下发失败'}
                        {msg.delivery.failType !== null && msg.delivery.failType !== undefined
                          ? ` (fail_type=${msg.delivery.failType})`
                          : ''}
                      </span>
                    </div>
                  ) : msg.delivery?.state === 'recovered' ? (
                    <div className="mt-1 inline-flex max-w-[82%] items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      <span>
                        原消息被微信拦截
                        {msg.delivery.failType !== null && msg.delivery.failType !== undefined
                          ? ` (fail_type=${msg.delivery.failType})`
                          : ''}
                        {' · 已自动脱敏补发'}
                      </span>
                    </div>
                  ) : null}
                  {canPromoteQa && msg.role === 'human_agent' ? (
                    <button
                      type="button"
                      onClick={() => void handlePromote(msg.id)}
                      className="mt-1 inline-flex items-center gap-1 text-[10px] text-[var(--brand)] hover:underline"
                    >
                      <Sparkles className="h-2.5 w-2.5" />
                      一键沉淀为 Q&A 知识库
                    </button>
                  ) : null}
                </div>
              ))}
            </div>

            <div className="border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]/40 p-3 flex gap-2">
              <input
                type="text"
                value={replyText}
                onChange={e => setReplyText(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') void handleSendHumanReply();
                }}
                placeholder="以真人导师身份回复学员（发送后将自动接管并静音 AI）…"
                className="h-10 flex-1 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] px-3.5 text-xs focus:border-[var(--brand)] focus:outline-none"
              />
              <Button
                variant="emerald"
                size="lg"
                disabled={sending || !replyText.trim()}
                onClick={() => void handleSendHumanReply()}
              >
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                人工发送
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-12 text-xs text-[var(--text-muted)]">
            在左侧选择一个会话查看完整对话轨迹与人工接管
          </div>
        )}
      </div>
    </div>
  );
}
