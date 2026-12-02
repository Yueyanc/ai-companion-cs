import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpCircle,
  BookOpen,
  Bot,
  KeyRound,
  LogOut,
  MessageSquareMore,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  UserCircle2,
  Users
} from 'lucide-react';
import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { companionApi } from '../../api/client';
import { useOverviewQuery } from '../../hooks/use-knowledge-queries';
import { queryKeys } from '../../lib/query-client';
import { useTheme, type ThemePreference } from '../../lib/theme';
import { cn } from '../../lib/utils';
import { CommandPalette } from './CommandPalette';
import { FeishuTopBarAuth } from './FeishuTopBarAuth';

interface AppShellProps {
  authRequired: boolean;
  username?: string | null;
  onOpenChangePassword?: () => void;
  onLogout: () => void;
}

const ROUTE_META: Record<string, { title: string; subtitle: string }> = {
  '/simulator': {
    title: '陪跑调试台',
    subtitle: '以 C 端小白身份实时模拟微信客服问答，观察 AI 自主调用工具与检索命中'
  },
  '/conversations': {
    title: '会话与人工接管',
    subtitle: '实时处理漏单/结算/申诉等转人工对话，并将优质回复一键沉淀为 Q&A'
  },
  '/qa': {
    title: 'AI 自治 Q&A',
    subtitle: '自动沉淀、去重更新与一键回滚'
  },
  '/knowledge': {
    title: '飞书知识库',
    subtitle: '类 Windows 文件资源管理器：多级文件夹、彩色标签、归档隔离与飞书自动同步'
  },
  '/clients': {
    title: '学员档案与主动跟进',
    subtitle: '独立记录每位推客的主推项目、拉新阶段、卡点记忆与 48h 窗口跟进任务'
  },
  '/plans': {
    title: '陪跑营激活码',
    subtitle: '签发激活码供学员在微信客服内自助开通陪跑周期、每日额度与专属标签权限'
  },
  '/settings': {
    title: '系统设置',
    subtitle: '模型、通道与系统偏好'
  }
};

export function AppShell({
  authRequired,
  username,
  onOpenChangePassword,
  onLogout
}: AppShellProps) {
  const location = useLocation();
  const { theme, setTheme } = useTheme();
  const { data: stats } = useOverviewQuery(true);
  const { data: versionInfo } = useQuery({
    queryKey: queryKeys.systemVersion,
    queryFn: () => companionApi.getSystemVersion(false),
    staleTime: 10 * 60_000,
    retry: false
  });
  const [collapsed, setCollapsed] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);

  const meta = location.pathname.startsWith('/knowledge/docs/')
    ? { title: '文档阅读', subtitle: '只读预览模式' }
    : (ROUTE_META[location.pathname] ?? ROUTE_META['/knowledge']!);

  const navItems = [
    {
      to: '/knowledge',
      label: '飞书知识库',
      icon: BookOpen,
      badge: stats?.counts.docs,
      badgeClass: 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
    },
    {
      to: '/simulator',
      label: '陪跑调试台',
      icon: Sparkles
    },
    {
      to: '/conversations',
      label: '会话与人工接管',
      icon: MessageSquareMore,
      badge: stats?.counts.activeHandoffs,
      badgeClass: 'bg-rose-500 text-white'
    },
    {
      to: '/qa',
      label: 'AI 自治 Q&A',
      icon: ShieldCheck,
      badge: stats?.counts.draftQa ? stats.counts.draftQa : stats?.counts.approvedQa,
      badgeClass: stats?.counts.draftQa
        ? 'bg-amber-500 text-white'
        : 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
    },
    {
      to: '/clients',
      label: '学员档案与跟进',
      icon: Users,
      badge: stats?.counts.clients,
      badgeClass: 'bg-[var(--surface-hover)] text-[var(--text-secondary)]'
    },
    {
      to: '/plans',
      label: '陪跑营激活码',
      icon: KeyRound
    },
    {
      to: '/settings',
      label: '系统设置',
      icon: Settings,
      dotAlert: Boolean(stats && !stats.llmConfigured)
    }
  ];

  function cycleTheme() {
    const order: ThemePreference[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(theme) + 1) % order.length]!;
    setTheme(next);
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--surface-canvas)] lg:flex-row">
      {/* Warm Notion / Feishu Left Workspace Sidebar */}
      <aside
        className={cn(
          'flex shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--surface-sidebar)] transition-[width] duration-200 ease-out lg:border-b-0 lg:border-r',
          collapsed ? 'lg:w-[68px]' : 'lg:w-[236px]'
        )}
      >
        {/* Workspace brand header */}
        <div className="flex h-14 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 text-white shadow-[var(--shadow-xs)]">
              <Bot className="h-4 w-4" />
            </div>
            {!collapsed ? (
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold leading-tight text-[var(--text-primary)]">
                  绘唐 · 漫像工坊
                </div>
                <div className="truncate text-[10px] text-[var(--text-muted)]">
                  AI 拉新陪跑中控台
                </div>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            onClick={() => setCollapsed(c => !c)}
            title={collapsed ? '展开侧边栏' : '收起侧边栏'}
            className="hidden rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] lg:inline-flex"
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Navigation links */}
        <nav className="flex flex-row gap-1 overflow-x-auto p-2 lg:flex-1 lg:flex-col lg:overflow-y-auto">
          {navItems.map(item => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) =>
                  cn(
                    'pressable flex shrink-0 items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-[12.5px] font-medium transition-colors',
                    collapsed && 'lg:justify-center lg:px-0',
                    isActive
                      ? 'bg-[var(--surface-card)] text-[var(--brand)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--border-subtle)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                  )
                }
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="h-4 w-4 shrink-0" />
                  {!collapsed ? <span className="truncate">{item.label}</span> : null}
                </span>
                {!collapsed && item.badge && item.badge > 0 ? (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                      item.badgeClass
                    )}
                  >
                    {item.badge}
                  </span>
                ) : !collapsed && item.dotAlert ? (
                  <span
                    title="尚未配置 LLM API Key"
                    className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
                  />
                ) : null}
              </NavLink>
            );
          })}
        </nav>

        {/* Subtle Engine Readiness Footer (clickable to jump directly to Settings) */}
        {!collapsed && stats ? (
          <NavLink
            to="/settings"
            className="hidden border-t border-[var(--border-subtle)] px-3.5 py-3 text-[11px] space-y-1.5 transition-colors hover:bg-[var(--surface-hover)] lg:block"
          >
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <span>引擎状态</span>
              <span className="font-normal normal-case text-[var(--brand)]">配置 →</span>
            </div>
            <StatusDot
              label={stats.databaseDriver === 'postgres' ? 'ParadeDB 混合引擎' : 'PGlite + pgvector'}
              ok={true}
            />
            <StatusDot
              label={stats.llmConfigured ? stats.llmModel : '模型待配 Key（预览态）'}
              ok={stats.llmConfigured}
            />
            <StatusDot label={`飞书同步 · ${stats.feishuDriver}`} ok={stats.feishuConfigured} />
            <StatusDot label="企业微信「微信客服」" ok={stats.wecomKfConfigured} />
            {versionInfo ? (
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]/70">
                <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                  {versionInfo.currentVersion}
                </span>
                {versionInfo.hasUpdate ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--brand-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--brand)]">
                    <ArrowUpCircle className="h-2.5 w-2.5" />
                    新版本 {versionInfo.latestVersion}
                  </span>
                ) : (
                  <span className="text-[10px] text-[var(--text-muted)]">已最新</span>
                )}
              </div>
            ) : null}
          </NavLink>
        ) : null}
      </aside>

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Clean Minimal Top Header */}
        <header className="relative z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--surface-card)]/85 px-4 backdrop-blur-md sm:px-6">
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
              {meta.title}
            </h1>
            <p className="hidden truncate text-[11px] text-[var(--text-muted)] md:block">
              {meta.subtitle}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <FeishuTopBarAuth />

            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="pressable inline-flex h-8 items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">快速搜索文档或功能…</span>
              <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-[10px]">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={cycleTheme}
              title={`当前外观：${theme === 'light' ? '清透浅色' : theme === 'dark' ? '柔和深色' : '跟随系统'}（点击切换）`}
              className="pressable inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              {theme === 'light' ? (
                <Sun className="h-3.5 w-3.5 text-amber-500" />
              ) : theme === 'dark' ? (
                <Moon className="h-3.5 w-3.5 text-blue-400" />
              ) : (
                <Monitor className="h-3.5 w-3.5" />
              )}
            </button>

            {authRequired ? (
              <>
                <button
                  type="button"
                  onClick={onOpenChangePassword}
                  title="修改登录密码"
                  className="pressable inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  <UserCircle2 className="h-3.5 w-3.5 text-[var(--brand)]" />
                  <span className="hidden sm:inline">{username || 'admin'}</span>
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  title="退出登录"
                  className="pressable inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-muted)] hover:border-rose-500/40 hover:text-rose-500"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </>
            ) : null}
          </div>
        </header>

        {/* Scrollable Route Outlet */}
        <main className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="mx-auto max-w-[1440px]">
            <Outlet />
          </div>
        </main>
      </div>

      <CommandPalette open={cmdOpen} onOpenChange={setCmdOpen} />
    </div>
  );
}

function StatusDot({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 text-[var(--text-secondary)]">
      <span className="truncate">{label}</span>
      <span
        className={cn(
          'h-1.5 w-1.5 shrink-0 rounded-full',
          ok ? 'bg-emerald-500' : 'bg-amber-400'
        )}
      />
    </div>
  );
}
