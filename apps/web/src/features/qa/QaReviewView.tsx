import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QaStatus } from '@companion/protocol';
import { Check, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { queryKeys } from '../../lib/query-client';
import { cn } from '../../lib/utils';

export function QaReviewView() {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<QaStatus>('draft');
  const [question, setQuestion] = useState('');
  const [altQuestionsText, setAltQuestionsText] = useState('');
  const [answer, setAnswer] = useState('');
  const [scopeTag, setScopeTag] = useState('通用');
  const [saving, setSaving] = useState(false);

  const { data: items = [], isLoading } = useQuery({
    queryKey: queryKeys.qa(statusFilter),
    queryFn: () => companionApi.listQa(statusFilter)
  });

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['qa'] }),
      qc.invalidateQueries({ queryKey: queryKeys.overview })
    ]);
  }

  async function handleCreate() {
    if (!question.trim() || !answer.trim()) return;
    setSaving(true);
    try {
      const altQuestions = altQuestionsText
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean);
      await companionApi.createQa({
        question: question.trim(),
        altQuestions,
        answer: answer.trim(),
        scopeTag: scopeTag.trim() || '通用',
        status: 'approved',
        sourceLabel: '运营人工录入',
        sanitizationNotes: ''
      });
      setQuestion('');
      setAltQuestionsText('');
      setAnswer('');
      setStatusFilter('approved');
      await refresh();
      toast.success('标准 Q&A 已上架生效');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleSetStatus(id: string, status: QaStatus) {
    await companionApi.updateQa(id, { status });
    await refresh();
    toast.success(status === 'approved' ? '已审核通过并上架' : '已下架归档');
  }

  async function handleDelete(id: string) {
    await companionApi.deleteQa(id);
    await refresh();
    toast.success('已删除该条 Q&A');
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left: Review & list */}
      <div className="space-y-3 lg:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">Q&A 脱敏审核与标准话术库</h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                飞书内部群提炼的草稿必须经此处点「审核上架」，才会对外部微信学员可见
              </p>
            </div>
          </div>

          <div className="flex gap-1 rounded-xl bg-[var(--surface-canvas)] p-1">
            {(
              [
                ['draft', '待审核草稿'],
                ['approved', '已上架生效'],
                ['archived', '已归档']
              ] as const
            ).map(([st, label]) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={cn(
                  'pressable rounded-lg px-2.5 py-1 text-xs font-medium',
                  statusFilter === st
                    ? 'bg-[var(--surface-card)] text-[var(--brand)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {isLoading ? (
          <div className="space-y-2.5">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-28 w-full rounded-2xl" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-card)] p-12 text-center text-xs text-[var(--text-muted)]">
            当前分类下暂无 Q&A 条目
          </div>
        ) : (
          <div className="space-y-2.5">
            {items.map(item => (
              <article
                key={item.id}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md bg-[var(--brand-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--brand)]">
                        {item.scopeTag}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)]">
                        {item.sourceLabel}
                      </span>
                    </div>
                    <h3 className="text-xs font-semibold">{item.question}</h3>
                    {item.altQuestions.length > 0 ? (
                      <div className="text-[11px] text-[var(--text-muted)]">
                        相似问法：{item.altQuestions.join(' / ')}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {item.status !== 'approved' ? (
                      <Button
                        variant="emerald"
                        size="xs"
                        onClick={() => void handleSetStatus(item.id, 'approved')}
                      >
                        <Check className="h-3 w-3" />
                        审核上架
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => void handleSetStatus(item.id, 'archived')}
                      >
                        下架
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="hover:text-rose-500"
                      onClick={() => void handleDelete(item.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                <p className="whitespace-pre-wrap rounded-xl bg-[var(--surface-canvas)] p-3 text-xs leading-relaxed">
                  {item.answer}
                </p>

                {item.sanitizationNotes ? (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    脱敏提示：{item.sanitizationNotes}
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </div>

      {/* Right: Quick add */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] space-y-3 h-fit lg:col-span-5">
        <div className="flex items-center gap-2">
          <Plus className="h-4 w-4 text-[var(--brand)]" />
          <h3 className="text-sm font-semibold">直接录入一条精选标准 Q&A</h3>
        </div>

        <div className="space-y-2.5 text-xs">
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">标准问题</label>
            <input
              type="text"
              value={question}
              onChange={e => setQuestion(e.target.value)}
              placeholder="例如：在绘唐/漫像工坊报备后多久审核通过？"
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 focus:border-[var(--brand)] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
              学员口语变体（每行一句，可选）
            </label>
            <textarea
              rows={2}
              value={altQuestionsText}
              onChange={e => setAltQuestionsText(e.target.value)}
              placeholder={'报备审核要等多久\n提交口令一直审核中怎么办'}
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-2.5 focus:border-[var(--brand)] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">适用标签</label>
            <input
              type="text"
              value={scopeTag}
              onChange={e => setScopeTag(e.target.value)}
              placeholder="例如：通用 / 报备开白 / 回填结算"
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 focus:border-[var(--brand)] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">标准回复话术</label>
            <textarea
              rows={5}
              value={answer}
              onChange={e => setAnswer(e.target.value)}
              placeholder="写下准确、通俗、可直接发给小白学员的标准答复…"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-2.5 focus:border-[var(--brand)] focus:outline-none"
            />
          </div>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={saving || !question.trim() || !answer.trim()}
            onClick={() => void handleCreate()}
          >
            {saving ? '向量化入库中…' : '保存并立即上架生效'}
          </Button>
        </div>
      </div>
    </div>
  );
}
