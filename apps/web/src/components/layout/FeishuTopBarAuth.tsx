import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FeishuQrAuthSession, FeishuQrScopePreset } from '@companion/protocol';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Loader2,
  Plus,
  QrCode,
  RefreshCw,
  Settings,
  Trash2
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { queryKeys } from '../../lib/query-client';
import { cn } from '../../lib/utils';

export function triggerGlobalFeishuQrAuth(scopePreset: FeishuQrScopePreset = 'docs_and_groups') {
  window.dispatchEvent(
    new CustomEvent('open-feishu-qr-auth', { detail: { scopePreset } })
  );
}

const SCOPE_PRESET_OPTIONS: ReadonlyArray<{
  id: FeishuQrScopePreset;
  label: string;
  hint: string;
}> = [
  {
    id: 'docs_and_groups',
    label: '文档 + 群聊',
    hint: '仅云文档只读 + 群聊记录只读 + 图片/视频下载（无写入与单聊权限）'
  },
  {
    id: 'groups_only',
    label: '仅群消息',
    hint: '仅群聊记录只读 + 群内图片/视频下载（无发消息与单聊权限）'
  },
  {
    id: 'docs_only',
    label: '仅云文档',
    hint: '仅云文档/Wiki/云盘只读 + 图片/视频下载（无编辑删除权限）'
  }
];

export function FeishuTopBarAuth() {
  const qc = useQueryClient();
  const navigate = useNavigate();

  const { data: feishuAuth } = useQuery({
    queryKey: queryKeys.feishuAuth,
    queryFn: () => companionApi.getFeishuAuthStatus()
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  // QR Modal state
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [scopePreset, setScopePreset] = useState<FeishuQrScopePreset>('docs_and_groups');
  const [startingQr, setStartingQr] = useState(false);
  const [qrSession, setQrSession] = useState<FeishuQrAuthSession | null>(null);

  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number } | null>(null);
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

  // Measure trigger button rect for viewport-level Portal positioning (never clipped by stacking contexts)
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const right = Math.max(12, window.innerWidth - rect.right);
      const top = rect.bottom + 6;
      setMenuPos({ top, right });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [menuOpen]);

  // Close popover on click outside or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const inTrigger = Boolean(triggerRef.current?.contains(target));
      const inPopover = Boolean(popoverRef.current?.contains(target));
      if (!inTrigger && !inPopover) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const invalidateFeishuQueries = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.feishuAuth }),
      qc.invalidateQueries({ queryKey: ['feishu', 'chats'] }),
      qc.invalidateQueries({ queryKey: queryKeys.feishuBulkSync }),
      qc.invalidateQueries({ queryKey: queryKeys.overview })
    ]);
  }, [qc]);

  const startQrFlow = useCallback(async (preset: FeishuQrScopePreset) => {
    if (activeQrSessionIdRef.current) {
      void companionApi.cancelFeishuQrAuth(activeQrSessionIdRef.current).catch(() => {});
    }
    setScopePreset(preset);
    setMenuOpen(false);
    setQrModalOpen(true);
    setStartingQr(true);
    setQrSession(null);
    try {
      const session = await companionApi.startFeishuQrAuth(preset);
      setQrSession(session);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起飞书扫码授权失败');
      setQrModalOpen(false);
    } finally {
      setStartingQr(false);
    }
  }, []);

  // Allow any page (/knowledge, /qa, etc.) to trigger the global Feishu QR dialog
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ scopePreset?: FeishuQrScopePreset }>).detail;
      void startQrFlow(detail?.scopePreset ?? 'docs_and_groups');
    };
    window.addEventListener('open-feishu-qr-auth', handler);
    return () => window.removeEventListener('open-feishu-qr-auth', handler);
  }, [startQrFlow]);

  // Poll QR status every 2s while pending
  const qrSessionId = qrSession?.sessionId ?? null;
  const qrStatus = qrSession?.status ?? null;
  useEffect(() => {
    if (!qrModalOpen || !qrSessionId || qrStatus !== 'pending') return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const latest = await companionApi.pollFeishuQrAuth(qrSessionId);
          if (cancelled) return;
          setQrSession(latest);
          if (latest.status === 'authorized') {
            await invalidateFeishuQueries();
            toast.success(
              `飞书账号${latest.userName ? `「${latest.userName}」` : ''}授权成功`
            );
          }
        } catch (err) {
          if (cancelled) return;
          const msg = err instanceof Error ? err.message : '';
          if (msg.includes('不存在') || msg.includes('已清理')) {
            setQrSession(prev =>
              prev ? { ...prev, status: 'expired', message: '扫码会话已失效，请点击刷新重试' } : prev
            );
          }
        }
      })();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [qrModalOpen, qrSessionId, qrStatus, invalidateFeishuQueries]);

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

  async function handleSwitchAccount(accountId: string, userName: string) {
    setSwitchingId(accountId);
    try {
      await companionApi.switchFeishuAccount(accountId);
      await invalidateFeishuQueries();
      setMenuOpen(false);
      toast.success(`已切换飞书账号：${userName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换失败');
    } finally {
      setSwitchingId(null);
    }
  }

  async function handleRemoveAccount(accountId: string, userName: string) {
    setRemovingId(accountId);
    try {
      await companionApi.removeFeishuAccount(accountId);
      await invalidateFeishuQueries();
      toast.success(`已移除「${userName}」的飞书授权`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '移除失败');
    } finally {
      setRemovingId(null);
    }
  }

  const accounts = feishuAuth?.accounts ?? [];
  const isDisabled = feishuAuth?.driver === 'disabled';
  const isAuthorized = Boolean(feishuAuth?.userAuthorized);
  const allReady = Boolean(
    isAuthorized && feishuAuth?.hasDocsScopes && feishuAuth?.hasGroupMsgScope
  );

  return (
    <>
      <div ref={triggerRef} className="relative">
        <button
          type="button"
          onClick={() => {
            if (isDisabled) {
              navigate('/settings?tab=feishu');
              return;
            }
            setMenuOpen(o => !o);
          }}
          title={
            isDisabled
              ? '未配置飞书，前往系统设置'
              : isAuthorized
                ? `当前飞书账号：${feishuAuth?.userName || '已授权'}（点击切换或扫码新增）`
                : '飞书扫码授权'
          }
          className={cn(
            'pressable inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors',
            menuOpen
              ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
              : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
          )}
        >
          <span
            className={cn(
              'h-1.5 w-1.5 shrink-0 rounded-full',
              isDisabled
                ? 'bg-stone-400'
                : allReady
                  ? 'bg-emerald-500'
                  : isAuthorized
                    ? 'bg-amber-500'
                    : 'bg-amber-500'
            )}
          />
          <QrCode className="h-3.5 w-3.5 shrink-0 opacity-80" />
          <span className="hidden max-w-[100px] truncate sm:inline">
            {isDisabled
              ? '飞书未配置'
              : isAuthorized
                ? feishuAuth?.userName || '飞书已连'
                : '飞书扫码'}
          </span>
          {accounts.length > 1 ? (
            <span className="hidden rounded-full bg-[var(--brand-soft)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--brand)] tabular-nums sm:inline">
              {accounts.length}
            </span>
          ) : null}
          {!isDisabled ? (
            <ChevronDown
              className={cn(
                'h-3 w-3 shrink-0 opacity-60 transition-transform duration-150',
                menuOpen && 'rotate-180'
              )}
            />
          ) : null}
        </button>

        {/* Compact Top-Bar Account Switcher Popover (Portaled to document.body above all stacking contexts) */}
        {menuOpen && !isDisabled && menuPos
          ? createPortal(
              <div
                ref={popoverRef}
                style={{ top: menuPos.top, right: menuPos.right }}
                className="ui-popover fixed z-50 w-72 origin-top-right rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] p-2 shadow-[var(--shadow-md)]"
              >
            <div className="flex items-center justify-between px-2 py-1.5">
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                飞书授权账号
              </span>
              <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                {feishuAuth?.supportsMultiAccount ? '支持多人切换' : '本机 CLI'}
              </span>
            </div>

            {accounts.length === 0 ? (
              <div className="mx-1 my-1.5 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-canvas)] py-5 text-center text-[11px] text-[var(--text-muted)]">
                暂未扫码授权飞书账号
              </div>
            ) : (
              <div className="my-1 max-h-60 space-y-1 overflow-y-auto">
                {accounts.map(acct => (
                  <div
                    key={acct.id}
                    className={cn(
                      'group flex items-center justify-between gap-2 rounded-xl px-2 py-2 transition-colors',
                      acct.active
                        ? 'bg-[var(--brand-soft)]'
                        : 'hover:bg-[var(--surface-subtle)]'
                    )}
                  >
                    <button
                      type="button"
                      disabled={acct.active || switchingId === acct.id}
                      onClick={() => void handleSwitchAccount(acct.id, acct.userName)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
                    >
                      {acct.avatarUrl ? (
                        <img
                          src={acct.avatarUrl}
                          alt={acct.userName}
                          className="h-7 w-7 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <div
                          className={cn(
                            'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                            acct.active
                              ? 'bg-[var(--brand)] text-white'
                              : 'bg-[var(--surface-hover)] text-[var(--text-primary)]'
                          )}
                        >
                          {(acct.userName || '飞').slice(0, 1)}
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                            {acct.userName || '飞书用户'}
                          </span>
                          {!acct.valid ? (
                            <span className="rounded bg-rose-500/12 px-1 py-0.5 text-[9.5px] text-rose-600 dark:text-rose-400">
                              已过期
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 text-[10px]">
                          <span
                            className={
                              acct.hasDocsScopes
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-[var(--text-muted)]'
                            }
                          >
                            文档{acct.hasDocsScopes ? '✓' : '×'}
                          </span>
                          <span className="text-[var(--text-muted)]">·</span>
                          <span
                            className={
                              acct.hasGroupMsgScope
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }
                          >
                            群消息{acct.hasGroupMsgScope ? '✓' : '待补权'}
                          </span>
                        </div>
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      {switchingId === acct.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--brand)]" />
                      ) : acct.active ? (
                        <Check className="h-3.5 w-3.5 text-[var(--brand)]" />
                      ) : null}

                      <button
                        type="button"
                        title="移除该账号授权"
                        disabled={removingId === acct.id}
                        onClick={() => void handleRemoveAccount(acct.id, acct.userName)}
                        className="rounded-md p-1 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-rose-500/10 hover:text-rose-500 group-hover:opacity-100"
                      >
                        {removingId === acct.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Trash2 className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1.5 space-y-1">
              <Button
                variant="soft"
                size="sm"
                className="w-full justify-center"
                disabled={startingQr}
                onClick={() => void startQrFlow('docs_and_groups')}
              >
                <Plus className="h-3.5 w-3.5" />
                {feishuAuth?.supportsMultiAccount ? '扫码添加 / 刷新账号' : '扫码授权 / 补授权限'}
              </Button>

              {!feishuAuth?.supportsMultiAccount ? (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    navigate('/settings?tab=feishu');
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[10.5px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                >
                  <span className="flex items-center gap-1">
                    <Settings className="h-3 w-3" />
                    配置飞书 App ID/Secret 解锁多人切换
                  </span>
                  <span>→</span>
                </button>
              ) : null}
            </div>
          </div>,
              document.body
            )
          : null}
      </div>

      {/* Global Centered Feishu QR Auth Dialog */}
      <Dialog open={qrModalOpen} onOpenChange={handleCloseQrModal}>
        <DialogContent className="max-w-sm space-y-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-[var(--brand)]" />
              飞书扫码授权
            </DialogTitle>
          </DialogHeader>

          {/* Privacy Scope Preset Selector */}
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-canvas)] p-1 text-[11px]">
            {SCOPE_PRESET_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                disabled={startingQr}
                title={opt.hint}
                onClick={() => void startQrFlow(opt.id)}
                className={cn(
                  'pressable rounded-lg py-1.5 font-medium transition-colors',
                  scopePreset === opt.id
                    ? 'bg-[var(--surface-card)] text-[var(--brand)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {startingQr ? (
            <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--text-muted)]">
              <Loader2 className="h-6 w-6 animate-spin text-[var(--brand)]" />
              正在生成二维码…
            </div>
          ) : qrSession?.status === 'authorized' ? (
            <div className="flex flex-col items-center space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.07] p-6 text-center">
              <CheckCircle2 className="h-10 w-10 text-emerald-500" />
              <div className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                已授权{qrSession.userName ? ` · ${qrSession.userName}` : ''}
              </div>
              <div className="flex w-full gap-2 pt-1">
                {feishuAuth?.supportsMultiAccount ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="flex-1"
                    onClick={() => void startQrFlow(scopePreset)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    再添一人
                  </Button>
                ) : null}
                <Button
                  variant="primary"
                  size="sm"
                  className="flex-1"
                  onClick={() => handleCloseQrModal(false)}
                >
                  完成
                </Button>
              </div>
            </div>
          ) : qrSession ? (
            <div className="flex flex-col items-center space-y-3">
              <div className="rounded-2xl border border-stone-200 bg-white p-3 shadow-[var(--shadow-xs)]">
                <img
                  src={qrSession.qrCodeDataUrl}
                  alt="飞书授权二维码"
                  className="h-48 w-48 object-contain"
                />
              </div>

              <div className="flex flex-col items-center gap-1.5 text-center text-xs">
                {qrSession.userCode ? (
                  <span className="rounded-md bg-[var(--surface-canvas)] px-2.5 py-0.5 font-mono font-semibold tracking-wider text-[var(--text-primary)]">
                    {qrSession.userCode}
                  </span>
                ) : null}
                <span className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {SCOPE_PRESET_OPTIONS.find(o => o.id === scopePreset)?.hint}
                </span>
              </div>

              <div className="flex items-center gap-1.5 text-xs">
                {qrSession.status === 'pending' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--brand)]" />
                    <span className="text-[var(--text-secondary)]">等待飞书扫码确认…</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3.5 w-3.5 text-rose-500" />
                    <span className="text-rose-500">{qrSession.message || '二维码已失效'}</span>
                  </>
                )}
              </div>

              <div className="flex w-full items-center justify-between pt-1 text-xs">
                <a
                  href={qrSession.verificationUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[var(--brand)] hover:underline"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  浏览器打开
                </a>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={startingQr}
                  onClick={() => void startQrFlow(scopePreset)}
                >
                  <RefreshCw className="h-3 w-3" />
                  刷新
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
