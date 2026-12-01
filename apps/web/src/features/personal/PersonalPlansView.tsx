import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ClientTier } from '@companion/protocol';
import { KeyRound, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import { queryKeys } from '../../lib/query-client';

export function PersonalPlansView() {
  const qc = useQueryClient();
  const [customCode, setCustomCode] = useState('');
  const [tier, setTier] = useState<ClientTier>('personal');
  const [durationDays, setDurationDays] = useState(30);
  const [dailyQuota, setDailyQuota] = useState(50);
  const [maxUses, setMaxUses] = useState(1);
  const [scopesText, setScopesText] = useState('通用, AI工具拉新, 小说推文');
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);

  const { data: codes = [] } = useQuery({
    queryKey: queryKeys.activationCodes,
    queryFn: () => companionApi.listActivationCodes()
  });

  async function handleCreate() {
    setCreating(true);
    try {
      const allowedScopes = scopesText
        .split(/[,，\s]+/)
        .map(s => s.trim())
        .filter(Boolean);
      const created = await companionApi.createActivationCode({
        code: customCode.trim() || undefined,
        tier,
        durationDays,
        dailyQuota,
        allowedScopes: allowedScopes.length > 0 ? allowedScopes : ['通用'],
        maxUses,
        note: note.trim()
      });
      setCustomCode('');
      setNote('');
      await qc.invalidateQueries({ queryKey: queryKeys.activationCodes });
      toast.success(`已生成激活码「${created.code}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成激活码失败');
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] space-y-3 h-fit lg:col-span-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
            <KeyRound className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold">生成绘唐陪跑营激活码</h2>
            <p className="text-[11px] text-[var(--text-muted)]">
              学员在微信客服回复「激活码 XXX」即可自助开通陪跑周期、每日额度与专属教程权限
            </p>
          </div>
        </div>

        <div className="space-y-2.5 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                自定义激活码（留空自动生成）
              </label>
              <input
                type="text"
                value={customCode}
                onChange={e => setCustomCode(e.target.value)}
                placeholder="例如：HUITANG30"
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 focus:border-[var(--brand)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">学员身份</label>
              <select
                value={tier}
                onChange={e => setTier(e.target.value as ClientTier)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2 focus:border-[var(--brand)] focus:outline-none"
              >
                <option value="personal">C 端陪跑学员</option>
                <option value="agency">重点合作团长</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">陪跑天数</label>
              <input
                type="number"
                min={1}
                value={durationDays}
                onChange={e => setDurationDays(Number(e.target.value) || 30)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">每日对话额度</label>
              <input
                type="number"
                min={1}
                value={dailyQuota}
                onChange={e => setDailyQuota(Number(e.target.value) || 50)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">可用次数</label>
              <input
                type="number"
                min={1}
                value={maxUses}
                onChange={e => setMaxUses(Number(e.target.value) || 1)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
              授权开放的文档标签（逗号分隔）
            </label>
            <input
              type="text"
              value={scopesText}
              onChange={e => setScopesText(e.target.value)}
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">备注说明</label>
            <input
              type="text"
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder="例如：漫像工坊 30 天新手拉新陪跑营第 1 期"
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3"
            />
          </div>

          <Button
            variant="primary"
            size="md"
            className="w-full"
            disabled={creating}
            onClick={() => void handleCreate()}
          >
            <Plus className="h-4 w-4" />
            生成激活码
          </Button>
        </div>
      </div>

      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-xs)] space-y-3 lg:col-span-7">
        <h3 className="text-sm font-semibold">已签发激活码（{codes.length}）</h3>
        {codes.length === 0 ? (
          <p className="py-10 text-center text-xs text-[var(--text-muted)]">暂未生成激活码</p>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
            {codes.map(item => (
              <div key={item.code} className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-[var(--brand)]">{item.code}</span>
                    <span className="rounded bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px]">
                      {item.durationDays} 天 · {item.dailyQuota} 条/日
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      标签：{item.allowedScopes.join('、')}
                    </span>
                  </div>
                  {item.note ? (
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{item.note}</div>
                  ) : null}
                </div>
                <div className="text-xs font-medium tabular-nums">
                  已用 {item.usedCount} / {item.maxUses}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
