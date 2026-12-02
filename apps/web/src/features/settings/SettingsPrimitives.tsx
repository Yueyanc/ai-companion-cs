import type { SecretFieldStatus, SettingsTestResult } from '@companion/protocol';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Eye,
  EyeOff,
  Trash2,
  X
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { HelpTip } from '../../components/ui/tooltip';
import { cn } from '../../lib/utils';

export type SecretDraft = string | null | undefined; // undefined=unchanged, string=new secret, null=clear UI override

export const SETTING_INPUT_CLASS =
  'h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)]/75 px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/75 transition-colors focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none focus:ring-2 focus:ring-[var(--brand)]/15';

export const SETTING_SELECT_CLASS =
  'h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)]/75 px-2.5 text-[13px] text-[var(--text-primary)] transition-colors focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none focus:ring-2 focus:ring-[var(--brand)]/15 disabled:opacity-50';

export function StatusPill({
  tone,
  label,
  pulse
}: {
  tone: 'ready' | 'pending' | 'brand' | 'muted';
  label: string;
  pulse?: boolean;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium',
        tone === 'ready' && 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
        tone === 'pending' && 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
        tone === 'brand' && 'bg-[var(--brand-soft)] text-[var(--brand)]',
        tone === 'muted' && 'bg-[var(--surface-subtle)] text-[var(--text-muted)]'
      )}
    >
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          tone === 'ready' && 'bg-emerald-500',
          tone === 'pending' && 'bg-amber-500',
          tone === 'brand' && 'bg-[var(--brand)]',
          tone === 'muted' && 'bg-stone-400',
          pulse && 'animate-pulse'
        )}
      />
      {label}
    </span>
  );
}

export function SettingsPaneHeader({
  title,
  help,
  badge,
  action
}: {
  title: string;
  help?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
          {title}
        </h2>
        {help ? <HelpTip content={help} align="start" /> : null}
        {badge ? <div className="ml-0.5">{badge}</div> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}

export function SettingGroup({
  title,
  help,
  action,
  children,
  className
}: {
  title?: string;
  help?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('space-y-1', className)}>
      {title || action ? (
        <div className="flex items-center justify-between gap-2 pb-1.5">
          <div className="flex items-center gap-1.5">
            {title ? (
              <h3 className="text-[12px] font-medium text-[var(--text-muted)]">{title}</h3>
            ) : null}
            {help ? <HelpTip content={help} align="start" /> : null}
          </div>
          {action}
        </div>
      ) : null}
      <div className="divide-y divide-[var(--border-subtle)]">{children}</div>
    </section>
  );
}

export function SettingRow({
  label,
  help,
  badge,
  extra,
  layout = 'horizontal',
  children
}: {
  label: string;
  help?: ReactNode;
  badge?: ReactNode;
  extra?: ReactNode;
  layout?: 'horizontal' | 'vertical';
  children: ReactNode;
}) {
  if (layout === 'vertical') {
    return (
      <div className="py-3.5 first:pt-1 last:pb-1 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] font-medium text-[var(--text-primary)]">{label}</span>
            {help ? <HelpTip content={help} align="start" /> : null}
            {badge}
          </div>
          {extra}
        </div>
        <div>{children}</div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 py-3.5 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="flex min-w-0 items-center gap-1.5 sm:max-w-[240px]">
        <span className="text-[13px] font-medium text-[var(--text-primary)]">{label}</span>
        {help ? <HelpTip content={help} align="start" /> : null}
        {badge}
      </div>
      <div className="w-full sm:w-[340px] sm:shrink-0">
        {children}
        {extra ? <div className="mt-1.5 flex items-center justify-end gap-2">{extra}</div> : null}
      </div>
    </div>
  );
}

export function SettingDisclosure({
  title,
  help,
  summary,
  action,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  children
}: {
  title: string;
  help?: ReactNode;
  summary?: ReactNode;
  action?: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = controlledOpen ?? internalOpen;

  function toggle() {
    const next = !isOpen;
    if (controlledOpen === undefined) {
      setInternalOpen(next);
    }
    onOpenChange?.(next);
  }

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/45">
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={toggle}
            aria-expanded={isOpen}
            className="flex min-w-0 shrink-0 cursor-pointer items-center gap-2 text-left"
          >
            <ChevronRight
              className={cn(
                'h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-[180ms] ease-out',
                isOpen && 'rotate-90 text-[var(--text-primary)]'
              )}
            />
            <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
              {title}
            </span>
          </button>
          {help ? <HelpTip content={help} align="start" /> : null}
          {summary ? (
            <button
              type="button"
              onClick={toggle}
              tabIndex={-1}
              className="ml-1 min-w-0 flex-1 cursor-pointer truncate text-left text-[11.5px] text-[var(--text-muted)]"
            >
              {summary}
            </button>
          ) : (
            <button
              type="button"
              onClick={toggle}
              tabIndex={-1}
              aria-label={`展开或收起${title}`}
              className="h-5 flex-1 cursor-pointer"
            />
          )}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      <div className="collapse-grid" data-open={isOpen ? 'true' : 'false'}>
        <div>
          <div className="border-t border-[var(--border-subtle)] px-3.5 py-2.5">{children}</div>
        </div>
      </div>
    </div>
  );
}

export function SecretFieldRow({
  label,
  help,
  status,
  draftValue,
  onChange,
  placeholder,
  extraAction
}: {
  label: string;
  help?: ReactNode;
  status: SecretFieldStatus;
  draftValue: SecretDraft;
  onChange: (next: SecretDraft) => void;
  placeholder: string;
  extraAction?: ReactNode;
}) {
  const [revealed, setRevealed] = useState(false);
  const clearing = draftValue === null;

  const badge = clearing ? (
    <span className="rounded-md bg-rose-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-600 dark:text-rose-400">
      待清除
    </span>
  ) : status.configured ? (
    <HelpTip
      content={
        status.source === 'ui'
          ? `已保存于本地库（${status.masked}），留空提交保持不变`
          : `来自环境变量（${status.masked}），填写新值可覆盖`
      }
    >
      <span
        className={cn(
          'inline-flex cursor-help items-center rounded-md px-1.5 py-0.5 font-mono text-[10.5px]',
          status.source === 'ui'
            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            : 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
        )}
      >
        {status.source === 'ui' ? status.masked : `ENV · ${status.masked}`}
      </span>
    </HelpTip>
  ) : null;

  return (
    <SettingRow
      label={label}
      help={help}
      badge={badge}
      extra={
        extraAction || clearing ? (
          <>
            {extraAction}
            {clearing ? (
              <button
                type="button"
                onClick={() => onChange(undefined)}
                className="text-[11px] font-medium text-[var(--brand)] hover:underline"
              >
                撤销清除
              </button>
            ) : null}
          </>
        ) : undefined
      }
    >
      <div className="relative flex items-center">
        <input
          type={revealed ? 'text' : 'password'}
          autoComplete="new-password"
          value={typeof draftValue === 'string' ? draftValue : ''}
          disabled={clearing}
          onChange={e => onChange(e.target.value ? e.target.value : undefined)}
          placeholder={
            clearing
              ? '保存后清除页面密钥'
              : status.configured
                ? '已配置，留空保持不变'
                : placeholder
          }
          className={cn(
            SETTING_INPUT_CLASS,
            status.source === 'ui' && !clearing ? 'pr-16' : 'pr-9',
            'font-mono text-[12.5px]',
            clearing && 'cursor-not-allowed opacity-55'
          )}
        />
        {!clearing ? (
          <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setRevealed(r => !r)}
              title={revealed ? '隐藏' : '显示'}
              className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
            {status.source === 'ui' ? (
              <HelpTip content="清除页面保存的密钥">
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => onChange(null)}
                  aria-label="清除页面密钥"
                  className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-rose-500/10 hover:text-rose-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </HelpTip>
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingRow>
  );
}

export function TestResultBanner({
  result,
  onDismiss
}: {
  result?: SettingsTestResult;
  onDismiss?: () => void;
}) {
  if (!result) return null;
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-xl border px-3 py-2 text-[12px]',
        result.ok
          ? 'border-emerald-500/25 bg-emerald-500/8 text-emerald-800 dark:text-emerald-200'
          : 'border-rose-500/25 bg-rose-500/8 text-rose-800 dark:text-rose-200'
      )}
    >
      {result.ok ? (
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
      ) : (
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 font-medium">
          <span>{result.message}</span>
          {result.latencyMs > 0 ? (
            <span className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums dark:bg-white/10">
              {result.latencyMs}ms
            </span>
          ) : null}
        </div>
        {result.detail ? (
          <div className="mt-0.5 truncate text-[11px] opacity-80">{result.detail}</div>
        ) : null}
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭提示"
          className="rounded p-0.5 opacity-60 transition-opacity hover:opacity-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}
