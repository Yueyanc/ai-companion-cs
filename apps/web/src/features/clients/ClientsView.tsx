import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Brain, Clock, Play, Trash2, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { queryKeys } from '../../lib/query-client';
import { cn } from '../../lib/utils';

export function ClientsView() {
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data: clients = [], isLoading } = useQuery({
    queryKey: queryKeys.clients,
    queryFn: () => companionApi.listClients()
  });

  useEffect(() => {
    if (clients.length > 0 && !selectedId) {
      setSelectedId(clients[0]!.id);
    }
  }, [clients, selectedId]);

  const { data: detail } = useQuery({
    queryKey: queryKeys.client(selectedId ?? ''),
    queryFn: () => companionApi.getClientDetail(selectedId!),
    enabled: Boolean(selectedId)
  });

  async function handleDispatchDue() {
    const { outcome } = await companionApi.dispatchDueFollowups();
    toast.success('主动陪跑调度完成', {
      description: `已发送 ${outcome.sent} 条 · 超 48h 需人工唤醒 ${outcome.needWakeup} 条 · 失败 ${outcome.failed} 条`
    });
    if (selectedId) {
      await qc.invalidateQueries({ queryKey: queryKeys.client(selectedId) });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)]">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
            <Users className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold">学员陪跑档案、Mem0 记忆与 48h 主动跟进</h2>
            <p className="text-[11px] text-[var(--text-muted)]">
              每位拉新学员独立隔离档案，AI 自动记录主推项目与卡点并按微信客服 48h 窗口安全推送跟进
            </p>
          </div>
        </div>
        <Button variant="primary" size="sm" onClick={() => void handleDispatchDue()}>
          <Play className="h-3.5 w-3.5" />
          立即检查到期跟进任务
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)] divide-y divide-[var(--border-subtle)] lg:col-span-4">
          {isLoading ? (
            <div className="p-3 space-y-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full rounded-xl" />
              ))}
            </div>
          ) : clients.length === 0 ? (
            <div className="p-10 text-center text-xs text-[var(--text-muted)]">暂无学员档案</div>
          ) : (
            clients.map(c => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedId(c.id)}
                className={cn(
                  'w-full p-3.5 text-left transition-colors',
                  selectedId === c.id
                    ? 'bg-[var(--brand-soft)]'
                    : 'hover:bg-[var(--surface-canvas)]'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold">{c.nickname}</span>
                  <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10px]">
                    {c.tier === 'agency' ? '合作团长' : '陪跑学员'}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                  <span>
                    今日额度 {c.dailyUsedCount}/{c.dailyQuota}
                  </span>
                  <span>48h 余量 {c.windowQuotaLeft}/5</span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="space-y-4 lg:col-span-8">
          {detail ? (
            <>
              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">{detail.client.nickname}</h3>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      外部 ID：{detail.client.externalUserId} · 可访问标签：
                      {detail.client.allowedScopes.join('、')}
                    </p>
                  </div>
                  <div className="text-right text-[11px] text-[var(--text-secondary)]">
                    <div>
                      今日额度：{detail.client.dailyUsedCount} / {detail.client.dailyQuota}
                    </div>
                    <div>
                      有效期：
                      {detail.client.planExpiresAt ? detail.client.planExpiresAt.slice(0, 10) : '不限'}
                    </div>
                  </div>
                </div>
              </section>

              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] space-y-2.5">
                <div className="flex items-center gap-2">
                  <Brain className="h-4 w-4 text-emerald-500" />
                  <h4 className="text-xs font-semibold">长期事实记忆（{detail.memories.length} 条）</h4>
                </div>
                {detail.memories.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">暂无已沉淀记忆</p>
                ) : (
                  <div className="space-y-2">
                    {detail.memories.map(m => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 text-xs"
                      >
                        <div>
                          <span className="mr-1.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                            {m.category}
                          </span>
                          <span>{m.fact}</span>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await companionApi.deleteClientMemory(detail.client.id, m.id);
                            await qc.invalidateQueries({
                              queryKey: queryKeys.client(detail.client.id)
                            });
                            toast.success('已移除该条记忆');
                          }}
                          className="text-[var(--text-muted)] hover:text-rose-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] space-y-2.5">
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-amber-500" />
                  <h4 className="text-xs font-semibold">主动陪跑跟进队列（{detail.followups.length}）</h4>
                </div>
                {detail.followups.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">暂无预约跟进任务</p>
                ) : (
                  <div className="space-y-2">
                    {detail.followups.map(job => (
                      <div
                        key={job.id}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium">{job.topic}</span>
                          <span className="rounded-full bg-[var(--surface-card)] px-2 py-0.5 text-[10px]">
                            {job.status}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          计划时间：{new Date(job.scheduledAt).toLocaleString('zh-CN')}
                        </div>
                        {job.errorMessage ? (
                          <div className="text-[11px] text-amber-700 dark:text-amber-300">
                            {job.errorMessage}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          ) : (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-12 text-center text-xs text-[var(--text-muted)]">
              选择一位学员查看长期记忆与陪跑日程
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
