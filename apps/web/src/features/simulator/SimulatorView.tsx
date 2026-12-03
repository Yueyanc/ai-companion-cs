import type { ClientTier, SimulatorTesterSummary } from '@companion/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Bot,
  Brain,
  Check,
  History,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Sparkles,
  Tag,
  Trash2,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { ConfirmDialog } from '../../components/ui/alert-dialog';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog';
import { Select } from '../../components/ui/select';
import { Skeleton } from '../../components/ui/skeleton';
import { useTagsQuery } from '../../hooks/use-knowledge-queries';
import { queryKeys } from '../../lib/query-client';
import { cn, formatShortDate } from '../../lib/utils';
import { SimulatorThread } from './SimulatorThread';

const TESTER_PRESETS: Array<{
  label: string;
  nickname: string;
  tier: ClientTier;
  allowedScopes: string[];
}> = [
  {
    label: '纯小白新手',
    nickname: '新手小白小陈',
    tier: 'personal',
    allowedScopes: ['*']
  },
  {
    label: 'CapCut 出单推客',
    nickname: '海外推客阿杰',
    tier: 'personal',
    allowedScopes: ['*']
  },
  {
    label: '团长代理达人',
    nickname: '合作团长琳姐',
    tier: 'agency',
    allowedScopes: ['*']
  }
];

export function SimulatorView() {
  const qc = useQueryClient();
  const { data: testers = [], isLoading: testersLoading } = useQuery({
    queryKey: queryKeys.simulatorTesters,
    queryFn: () => companionApi.listSimulatorTesters()
  });
  const { data: allTags = [] } = useTagsQuery();

  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [testerSearch, setTesterSearch] = useState('');
  const [threadRevision, setThreadRevision] = useState(0);
  const autoSeededRef = useRef(false);

  // Modals
  const [createOpen, setCreateOpen] = useState(false);
  const [newNickname, setNewNickname] = useState('');
  const [newExternalId, setNewExternalId] = useState('');
  const [newTier, setNewTier] = useState<ClientTier>('personal');
  const [newAllScopes, setNewAllScopes] = useState(true);
  const [newSelectedTags, setNewSelectedTags] = useState<string[]>(['通用']);

  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SimulatorTesterSummary | null>(null);

  const createTesterMutation = useMutation({
    mutationFn: companionApi.createSimulatorTester,
    onSuccess: created => {
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTesters });
      void qc.invalidateQueries({ queryKey: queryKeys.clients });
      void qc.invalidateQueries({ queryKey: queryKeys.overview });
      setSelectedClientId(created.client.id);
      setCreateOpen(false);
      setNewNickname('');
      setNewExternalId('');
      setNewAllScopes(true);
      toast.success(`已创建测试员「${created.client.nickname}」`);
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '创建测试员失败');
    }
  });

  // Auto-select first tester or seed one default starter tester when list is empty
  useEffect(() => {
    if (testersLoading) return;
    if (testers.length > 0) {
      if (!selectedClientId || !testers.some(t => t.client.id === selectedClientId)) {
        setSelectedClientId(testers[0]!.client.id);
      }
      return;
    }
    if (!autoSeededRef.current && !createTesterMutation.isPending) {
      autoSeededRef.current = true;
      createTesterMutation.mutate({
        externalUserId: 'sim_creator_001',
        nickname: '测试学员小陈',
        tier: 'personal',
        allowedScopes: ['*']
      });
    }
  }, [testers, testersLoading, selectedClientId, createTesterMutation]);

  const { data: detail, isLoading: detailLoading } = useQuery({
    queryKey: selectedClientId ? queryKeys.simulatorTester(selectedClientId) : ['simulator', 'none'],
    queryFn: () => companionApi.getSimulatorTesterDetail(selectedClientId!),
    enabled: Boolean(selectedClientId)
  });

  const updateClientMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof companionApi.updateClient>[1] }) =>
      companionApi.updateClient(id, patch),
    onSuccess: updated => {
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTesters });
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTester(updated.id) });
      void qc.invalidateQueries({ queryKey: queryKeys.clients });
      toast.success('测试员权限/画像已更新');
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '更新失败');
    }
  });

  const clearHistoryMutation = useMutation({
    mutationFn: (clientId: string) => companionApi.clearSimulatorTesterHistory(clientId),
    onSuccess: (_data, clientId) => {
      setConfirmClearOpen(false);
      setThreadRevision(r => r + 1);
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTesters });
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTester(clientId) });
      void qc.invalidateQueries({ queryKey: ['conversations'] });
      toast.success('已清空该测试员的聊天记录');
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '清空失败');
    }
  });

  const deleteTesterMutation = useMutation({
    mutationFn: (clientId: string) => companionApi.deleteSimulatorTester(clientId),
    onSuccess: (_data, deletedId) => {
      setDeleteTarget(null);
      if (selectedClientId === deletedId) {
        const next = testers.find(t => t.client.id !== deletedId);
        setSelectedClientId(next?.client.id ?? null);
      }
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTesters });
      void qc.invalidateQueries({ queryKey: queryKeys.clients });
      void qc.invalidateQueries({ queryKey: queryKeys.overview });
      toast.success('已删除测试员');
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '删除测试员失败');
    }
  });

  const deleteMemoryMutation = useMutation({
    mutationFn: ({ clientId, memoryId }: { clientId: string; memoryId: string }) =>
      companionApi.deleteClientMemory(clientId, memoryId),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTester(vars.clientId) });
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTesters });
      toast.success('已移除该条记忆');
    }
  });

  const compactConversationMutation = useMutation({
    mutationFn: ({ conversationId }: { conversationId: string; clientId: string }) =>
      companionApi.compactConversation(conversationId),
    onSuccess: (res, vars) => {
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTester(vars.clientId) });
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTesters });
      if (res.compacted) {
        toast.success(`已压缩 ${res.compactedBatchCount} 条早期对话进滚动摘要`);
      } else {
        toast.info(res.message || '当前暂无需压缩');
      }
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '压缩上下文失败');
    }
  });

  async function handleReleaseToAi() {
    if (!detail?.conversation) return;
    await companionApi.releaseConversationToAi(detail.conversation.id);
    toast.success('已交还 AI 陪跑接待');
    if (selectedClientId) {
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTester(selectedClientId) });
    }
    void qc.invalidateQueries({ queryKey: queryKeys.simulatorTesters });
    void qc.invalidateQueries({ queryKey: queryKeys.overview });
  }

  function handleTurnFinished() {
    if (selectedClientId) {
      void qc.invalidateQueries({ queryKey: queryKeys.simulatorTester(selectedClientId) });
    }
    void qc.invalidateQueries({ queryKey: queryKeys.simulatorTesters });
    void qc.invalidateQueries({ queryKey: queryKeys.overview });
    void qc.invalidateQueries({ queryKey: ['conversations'] });
    void qc.invalidateQueries({ queryKey: queryKeys.clients });
  }

  const filteredTesters = useMemo(() => {
    const q = testerSearch.trim().toLowerCase();
    if (!q) return testers;
    return testers.filter(
      t =>
        t.client.nickname.toLowerCase().includes(q) ||
        t.client.externalUserId.toLowerCase().includes(q)
    );
  }, [testers, testerSearch]);

  const activeClient = detail?.client ?? null;
  const activeConversation = detail?.conversation ?? null;
  const activeMessages = detail?.messages ?? [];
  const activeMemories = detail?.memories ?? [];

  function toggleScope(scope: string) {
    if (!activeClient) return;
    let next: string[];
    if (scope === '*') {
      next = ['*'];
    } else {
      const current = activeClient.allowedScopes.filter(s => s !== '*');
      next = current.includes(scope)
        ? current.filter(s => s !== scope)
        : [...current, scope];
      if (next.length === 0) next = ['*'];
    }
    updateClientMutation.mutate({ id: activeClient.id, patch: { allowedScopes: next } });
  }

  function submitCreateTester() {
    if (!newNickname.trim()) return;
    createTesterMutation.mutate({
      externalUserId: newExternalId.trim() || undefined,
      nickname: newNickname.trim(),
      tier: newTier,
      allowedScopes: newAllScopes
        ? ['*']
        : newSelectedTags.length > 0
          ? newSelectedTags
          : ['*']
    });
  }

  const availableTagNames = useMemo(() => {
    const set = new Set<string>(allTags.map(t => t.name));
    if (activeClient) {
      for (const s of activeClient.allowedScopes) {
        if (s !== '*') set.add(s);
      }
    }
    return Array.from(set).slice(0, 24);
  }, [allTags, activeClient]);

  return (
    <div className="grid h-[calc(100vh-7.25rem)] min-h-[580px] grid-cols-1 gap-3.5 lg:grid-cols-[248px_minmax(0,1fr)_296px]">
      {/* LEFT COLUMN: Simulator Testers List */}
      <aside className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="h-4 w-4 shrink-0 text-[var(--brand)]" />
            <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
              测试员列表
            </span>
            <span className="rounded-full bg-[var(--surface-hover)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--text-secondary)]">
              {testers.length}
            </span>
          </div>
          <Button variant="soft" size="xs" onClick={() => setCreateOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            新建
          </Button>
        </div>

        <div className="shrink-0 border-b border-[var(--border-subtle)] px-2.5 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={testerSearch}
              onChange={e => setTesterSearch(e.target.value)}
              placeholder="搜索测试员昵称 / ID…"
              className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] pl-8 pr-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--brand)] focus:outline-none"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-1">
          {testersLoading ? (
            <div className="space-y-2 p-1">
              <Skeleton className="h-16 w-full rounded-xl" />
              <Skeleton className="h-16 w-full rounded-xl" />
              <Skeleton className="h-16 w-full rounded-xl" />
            </div>
          ) : filteredTesters.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)] space-y-2">
              <p>暂无匹配的测试员</p>
              <Button variant="secondary" size="xs" onClick={() => setCreateOpen(true)}>
                <UserPlus className="h-3.5 w-3.5" />
                新建一个测试员
              </Button>
            </div>
          ) : (
            filteredTesters.map(item => {
              const active = item.client.id === selectedClientId;
              const isHandoff = item.conversation?.mode === 'human_handoff';
              const initials = item.client.nickname.slice(0, 1) || '测';
              return (
                <div
                  key={item.client.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedClientId(item.client.id)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedClientId(item.client.id);
                    }
                  }}
                  className={cn(
                    'group relative flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 transition-colors',
                    active
                      ? 'border-[var(--brand-border)] bg-[var(--brand-soft)]/70 shadow-[var(--shadow-xs)]'
                      : 'border-transparent hover:bg-[var(--surface-hover)]/80'
                  )}
                >
                  <div
                    className={cn(
                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-xs font-semibold',
                      item.client.tier === 'agency'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'bg-[var(--brand)]/12 text-[var(--brand)]'
                    )}
                  >
                    {initials}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                        {item.client.nickname}
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                        {formatShortDate(item.conversation?.lastMessageAt ?? item.client.updatedAt)}
                      </span>
                    </div>

                    <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px]">
                      <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                        {item.client.tier === 'agency' ? '团长' : 'C端'}
                      </span>
                      <span className="inline-flex items-center gap-0.5 text-[var(--text-muted)] tabular-nums">
                        <MessageSquare className="h-2.5 w-2.5" />
                        {item.messageCount}
                      </span>
                      {item.memoryCount > 0 ? (
                        <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400 tabular-nums">
                          <Brain className="h-2.5 w-2.5" />
                          {item.memoryCount}
                        </span>
                      ) : null}
                      {isHandoff ? (
                        <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.5 font-medium text-amber-700 dark:text-amber-300">
                          <AlertTriangle className="h-2.5 w-2.5" />
                          人工
                        </span>
                      ) : null}
                    </div>

                    <p className="mt-1 truncate text-[11px] text-[var(--text-muted)]">
                      {item.conversation?.lastMessagePreview || '点击开始测试对话…'}
                    </p>
                  </div>

                  <button
                    type="button"
                    title="删除测试员"
                    onClick={e => {
                      e.stopPropagation();
                      setDeleteTarget(item);
                    }}
                    className="absolute right-1.5 bottom-1.5 hidden rounded-md p-1 text-[var(--text-muted)] hover:bg-rose-500/15 hover:text-rose-500 group-hover:inline-flex"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* CENTER COLUMN: assistant-ui Real-time SSE Streaming Chat */}
      <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-sm)]">
        {detailLoading || !activeClient ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--brand)]" />
            <span>正在加载测试员的历史对话记录…</span>
          </div>
        ) : (
          <SimulatorThread
            key={`${activeClient.id}:${threadRevision}`}
            client={activeClient}
            conversation={activeConversation}
            initialMessages={activeMessages}
            onTurnFinished={handleTurnFinished}
            onReleaseToAi={() => void handleReleaseToAi()}
            onRequestClear={() => setConfirmClearOpen(true)}
          />
        )}
      </section>

      {/* RIGHT COLUMN: Live Tester Profile, Tag Scopes & AI Memories */}
      <aside className="flex min-h-0 flex-col gap-3.5 overflow-y-auto">
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bot className="h-4 w-4 text-[var(--brand)]" />
              <h3 className="text-xs font-semibold text-[var(--text-primary)]">学员画像与身份</h3>
            </div>
            {activeClient ? (
              <Select
                size="xs"
                align="end"
                value={activeClient.tier}
                ariaLabel="切换学员身份"
                className="w-auto min-w-[112px] border-[var(--border-subtle)] font-medium"
                options={[
                  { value: 'personal', label: 'C 端陪跑学员' },
                  { value: 'agency', label: '重点合作团长' }
                ]}
                onValueChange={val =>
                  updateClientMutation.mutate({
                    id: activeClient.id,
                    patch: { tier: val as ClientTier }
                  })
                }
              />
            ) : null}
          </div>

          {activeClient ? (
            <>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-xl bg-[var(--surface-canvas)] p-2.5">
                  <div className="text-[10px] text-[var(--text-muted)]">今日对话额度</div>
                  <div className="mt-0.5 font-medium tabular-nums text-[var(--text-primary)]">
                    {activeClient.dailyUsedCount} / {activeClient.dailyQuota}
                  </div>
                </div>
                <div className="rounded-xl bg-[var(--surface-canvas)] p-2.5">
                  <div className="text-[10px] text-[var(--text-muted)]">48h 互动余量</div>
                  <div className="mt-0.5 font-medium tabular-nums text-[var(--text-primary)]">
                    {activeClient.windowQuotaLeft} / 5 条
                  </div>
                </div>
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  <Tag className="h-3 w-3 text-[var(--brand)]" />
                  <span>可检索知识标签（点击切换）</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => toggleScope('*')}
                    className={cn(
                      'pressable inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer',
                      activeClient.allowedScopes.includes('*')
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                        : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    {activeClient.allowedScopes.includes('*') ? <Check className="h-2.5 w-2.5" /> : null}
                    全部文档 (*)
                  </button>
                  {availableTagNames.map(tagName => {
                    const selected =
                      !activeClient.allowedScopes.includes('*') &&
                      activeClient.allowedScopes.includes(tagName);
                    return (
                      <button
                        key={tagName}
                        type="button"
                        onClick={() => toggleScope(tagName)}
                        className={cn(
                          'pressable inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer',
                          selected
                            ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                            : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                        )}
                      >
                        {selected ? <Check className="h-2.5 w-2.5" /> : null}
                        {tagName}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <Skeleton className="h-28 w-full rounded-xl" />
          )}
        </section>

        {activeConversation ? (
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="h-4 w-4 text-sky-500" />
                <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                  会话滚动摘要
                </h3>
              </div>
              <div className="flex items-center gap-1.5">
                {activeConversation.compactedMessageCount > 0 ? (
                  <span className="rounded-full bg-sky-500/12 px-2 py-0.5 text-[10.5px] font-semibold tabular-nums text-sky-700 dark:text-sky-300">
                    已压 {activeConversation.compactedMessageCount} 条
                  </span>
                ) : null}
                {activeMessages.length >= 8 && activeClient ? (
                  <button
                    type="button"
                    disabled={compactConversationMutation.isPending}
                    onClick={() =>
                      compactConversationMutation.mutate({
                        conversationId: activeConversation.id,
                        clientId: activeClient.id
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--brand-border)] hover:text-[var(--brand)] disabled:opacity-50"
                  >
                    {compactConversationMutation.isPending ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    ) : null}
                    立即压缩
                  </button>
                ) : null}
              </div>
            </div>

            {activeConversation.rollingSummary ? (
              <div className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                {activeConversation.rollingSummary}
              </div>
            ) : (
              <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                对话超过 26 条或 8K token 时会在后台自动滚动压缩早期内容，防止长对话遗忘。
              </p>
            )}
          </section>
        ) : null}

        <section className="flex min-h-[200px] flex-1 flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Brain className="h-4 w-4 text-emerald-500" />
              <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                AI 沉淀的长期记忆
              </h3>
            </div>
            <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
              {activeMemories.length} 条
            </span>
          </div>

          {activeMemories.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center text-center text-xs leading-relaxed text-[var(--text-muted)] py-4">
              <Sparkles className="mb-1.5 h-4 w-4 opacity-50" />
              <p>聊到主推项目、发布平台或卡点时，AI 会自动沉淀并更新学员记忆档案。</p>
            </div>
          ) : (
            <div className="space-y-2 overflow-y-auto pr-0.5">
              {activeMemories.map(m => (
                <div
                  key={m.id}
                  className="group relative rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5 pr-7 text-xs leading-relaxed"
                >
                  <span className="mr-1.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                    {m.category}
                  </span>
                  <span className="text-[var(--text-primary)]">{m.fact}</span>
                  {activeClient ? (
                    <button
                      type="button"
                      title="删除此条记忆"
                      onClick={() =>
                        deleteMemoryMutation.mutate({
                          clientId: activeClient.id,
                          memoryId: m.id
                        })
                      }
                      className="absolute right-1.5 top-2 hidden rounded p-0.5 text-[var(--text-muted)] hover:bg-rose-500/15 hover:text-rose-500 group-hover:inline-flex"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </section>
      </aside>

      {/* Create Simulator Tester Modal */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md space-y-4">
          <DialogHeader>
            <DialogTitle>新建模拟测试员</DialogTitle>
            <DialogDescription>
              不同测试员拥有独立的历史聊天记录、AI 长期记忆与知识标签权限
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">
              快速套用测试角色
            </div>
            <div className="flex flex-wrap gap-1.5">
              {TESTER_PRESETS.map(p => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setNewNickname(p.nickname);
                    setNewTier(p.tier);
                    setNewAllScopes(true);
                  }}
                  className="pressable rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] cursor-pointer"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-medium">测试员昵称 *</span>
              <input
                type="text"
                autoFocus
                value={newNickname}
                onChange={e => setNewNickname(e.target.value)}
                placeholder="例如：纯小白学员小张"
                className="h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-xs focus:border-[var(--brand)] focus:outline-none"
              />
            </label>

            <div className="block space-y-1">
              <span className="text-xs font-medium">学员身份</span>
              <Select
                value={newTier}
                onValueChange={val => setNewTier(val as ClientTier)}
                ariaLabel="学员身份"
                className="rounded-xl text-xs"
                options={[
                  { value: 'personal', label: 'C 端陪跑学员' },
                  { value: 'agency', label: '重点合作团长' }
                ]}
              />
            </div>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium">自定义 ID（留空自动生成）</span>
            <input
              type="text"
              value={newExternalId}
              onChange={e => setNewExternalId(e.target.value)}
              placeholder="sim_..."
              className="h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 font-mono text-xs focus:border-[var(--brand)] focus:outline-none"
            />
          </label>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium">知识库检索范围</span>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={newAllScopes}
                  onChange={e => setNewAllScopes(e.target.checked)}
                />
                允许检索全部生效文档 (*)
              </label>
            </div>
            {!newAllScopes ? (
              <div className="flex flex-wrap gap-1 pt-1">
                {allTags.slice(0, 18).map(tag => {
                  const picked = newSelectedTags.includes(tag.name);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() =>
                        setNewSelectedTags(prev =>
                          picked ? prev.filter(n => n !== tag.name) : [...prev, tag.name]
                        )
                      }
                      className={cn(
                        'rounded-md border px-2 py-0.5 text-[10.5px] cursor-pointer',
                        picked
                          ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                          : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)]'
                      )}
                    >
                      {tag.name}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!newNickname.trim() || createTesterMutation.isPending}
              onClick={submitCreateTester}
            >
              {createTesterMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UserPlus className="h-3.5 w-3.5" />
              )}
              创建并进入对话
            </Button>
          </DialogFooter>
        </div>
        </DialogContent>
      </Dialog>

      {/* Clear History Confirm Dialog */}
      <ConfirmDialog
        open={confirmClearOpen}
        onOpenChange={setConfirmClearOpen}
        title="清空聊天记录"
        description={`确定清空「${activeClient?.nickname ?? ''}」的全部历史消息并恢复为 AI 接待状态吗？已沉淀的学员长期记忆将保留。`}
        confirmLabel="确认清空"
        destructive
        onConfirm={() => {
          if (activeClient) clearHistoryMutation.mutate(activeClient.id);
        }}
      />

      {/* Delete Tester Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={open => {
          if (!open) setDeleteTarget(null);
        }}
        title="删除测试员"
        description={`确定删除测试员「${deleteTarget?.client.nickname ?? ''}」及其全部聊天记录与记忆吗？此操作不可撤销。`}
        confirmLabel="确认删除"
        destructive
        onConfirm={() => {
          if (deleteTarget) deleteTesterMutation.mutate(deleteTarget.client.id);
        }}
      />
    </div>
  );
}
