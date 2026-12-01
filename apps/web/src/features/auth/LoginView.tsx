import { AlertCircle, Bot, Eye, EyeOff, Loader2, Lock, Monitor, Moon, Sun, User } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/button';
import { useTheme, type ThemePreference } from '../../lib/theme';

interface LoginViewProps {
  onLogin: (username: string, password: string) => Promise<void>;
}

export function LoginView({ onLogin }: LoginViewProps) {
  const { theme, setTheme } = useTheme();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  function cycleTheme() {
    const order: ThemePreference[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(theme) + 1) % order.length]!;
    setTheme(next);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanUser = username.trim();
    if (!cleanUser || !password) {
      setErrorMessage('请输入账号和密码');
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      await onLogin(cleanUser, password);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '账号或密码错误，登录失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-[var(--surface-canvas)] px-4 py-10">
      {/* Subtle ambient background glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        <div className="absolute left-1/2 top-[-140px] h-[360px] w-[520px] -translate-x-1/2 rounded-full bg-[var(--brand)]/[0.06] blur-3xl" />
      </div>

      {/* Top-right theme switcher */}
      <div className="fixed right-4 top-4 z-10">
        <button
          type="button"
          onClick={cycleTheme}
          title={`切换外观（当前：${theme === 'light' ? '浅色' : theme === 'dark' ? '深色' : '跟随系统'}）`}
          className="pressable inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)] shadow-[var(--shadow-xs)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
        >
          {theme === 'light' ? (
            <Sun className="h-3.5 w-3.5 text-amber-500" />
          ) : theme === 'dark' ? (
            <Moon className="h-3.5 w-3.5 text-blue-400" />
          ) : (
            <Monitor className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      <div className="relative z-10 w-full max-w-[392px] rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] p-7 shadow-[var(--shadow-md)]">
        {/* Brand Header */}
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 text-white shadow-[var(--shadow-xs)]">
            <Bot className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
              绘唐 · 漫像工坊
            </h1>
            <p className="text-[12px] text-[var(--text-muted)]">
              拉新陪跑运营中控台 · 管理员登录
            </p>
          </div>
        </div>

        <form onSubmit={e => void handleSubmit(e)} className="mt-6 space-y-4">
          {errorMessage ? (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/25 bg-rose-500/8 px-3 py-2.5 text-[12px] text-rose-700 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
              <span>{errorMessage}</span>
            </div>
          ) : null}

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[var(--text-primary)]">管理员账号</span>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                name="username"
                autoComplete="username"
                autoFocus={!username}
                value={username}
                onChange={e => {
                  setUsername(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="请输入账号"
                className="h-10 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] pl-9 pr-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none"
              />
            </div>
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[var(--text-primary)]">登录密码</span>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type={showPassword ? 'text' : 'password'}
                name="password"
                autoComplete="current-password"
                autoFocus={Boolean(username)}
                value={password}
                onChange={e => {
                  setPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="请输入登录密码"
                className="h-10 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] pl-9 pr-10 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowPassword(v => !v)}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </label>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            className="mt-1 h-10 w-full"
            disabled={submitting || !username.trim() || !password}
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                正在验证…
              </>
            ) : (
              '登录中控台'
            )}
          </Button>
        </form>

        <p className="mt-5 text-center text-[11px] text-[var(--text-muted)]">
          会话有效期 7 天 · 登录后可在顶部栏随时修改密码
        </p>
      </div>
    </div>
  );
}
