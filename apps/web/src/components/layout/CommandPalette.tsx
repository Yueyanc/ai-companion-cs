import type { UserRole } from '@companion/protocol';
import { Command } from 'cmdk';
import {
  BookOpen,
  FileText,
  KeyRound,
  MessageSquareMore,
  Monitor,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Users
} from 'lucide-react';
import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useDocsQuery } from '../../hooks/use-knowledge-queries';
import { useTheme } from '../../lib/theme';

export function CommandPalette({
  open,
  onOpenChange,
  role = 'admin'
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role?: UserRole;
}) {
  const navigate = useNavigate();
  const { setTheme } = useTheme();
  const isAdmin = role === 'admin';
  const { data: docs = [] } = useDocsQuery(isAdmin);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === 'Escape' && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  // Zero open animation per Emil's keyboard-triggered Raycast rule!
  if (!open) return null;

  const activeDocs = docs.filter(d => !d.archived).slice(0, 80);

  function go(path: string) {
    onOpenChange(false);
    navigate(path);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-stone-950/30 pt-[14vh] px-4 backdrop-blur-[2px] dark:bg-black/55"
      onClick={() => onOpenChange(false)}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] shadow-[var(--shadow-md)]"
        onClick={e => e.stopPropagation()}
      >
        <Command label="全局命令与知识库搜索">
          <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-3.5">
            <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            <Command.Input
              autoFocus
              placeholder={
                isAdmin ? '搜索飞书教程文档、跳转功能页或切换主题…' : '搜索功能页或切换主题…'
              }
              className="h-12 w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
            <kbd className="hidden rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] sm:inline">
              ESC
            </kbd>
          </div>

          <Command.List className="max-h-[360px] overflow-y-auto p-2 text-xs">
            <Command.Empty className="py-10 text-center text-xs text-[var(--text-muted)]">
              {isAdmin ? '未找到匹配页面或文档' : '未找到匹配页面'}
            </Command.Empty>

            <Command.Group
              heading="工作台导航"
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
            >
              {[
                { label: '陪跑调试台（AI 对话模拟）', path: '/simulator', icon: Sparkles, adminOnly: false },
                { label: '会话与人工接管', path: '/conversations', icon: MessageSquareMore, adminOnly: false },
                { label: 'AI 自治 Q&A（全自动知识管家）', path: '/qa', icon: ShieldCheck, adminOnly: true },
                { label: '飞书知识库（资源管理器）', path: '/knowledge', icon: BookOpen, adminOnly: true },
                { label: '学员档案与主动跟进', path: '/clients', icon: Users, adminOnly: false },
                { label: '陪跑营激活码', path: '/plans', icon: KeyRound, adminOnly: false },
                { label: '系统设置（LLM 密钥 / 飞书 / 企微客服）', path: '/settings', icon: Settings, adminOnly: true }
              ]
                .filter(item => isAdmin || !item.adminOnly)
                .map(item => {
                const Icon = item.icon;
                return (
                  <Command.Item
                    key={item.path}
                    value={item.label}
                    onSelect={() => go(item.path)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-[var(--text-primary)] aria-selected:bg-[var(--brand-soft)] aria-selected:text-[var(--brand)]"
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 opacity-80" />
                    <span>{item.label}</span>
                  </Command.Item>
                );
              })}
            </Command.Group>

            {isAdmin && activeDocs.length > 0 ? (
              <Command.Group
                heading={`生效知识库文档（${activeDocs.length}）`}
                className="mt-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
              >
                {activeDocs.map(doc => (
                  <Command.Item
                    key={doc.id}
                    value={`${doc.title} ${doc.tags.join(' ')}`}
                    onSelect={() => go(`/knowledge/docs/${encodeURIComponent(doc.id)}`)}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[var(--text-primary)] aria-selected:bg-[var(--brand-soft)] aria-selected:text-[var(--brand)]"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                      <span className="truncate">{doc.title}</span>
                    </span>
                    {doc.tags[0] ? (
                      <span className="shrink-0 rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                        {doc.tags[0]}
                      </span>
                    ) : null}
                  </Command.Item>
                ))}
              </Command.Group>
            ) : null}

            <Command.Group
              heading="界面外观"
              className="mt-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
            >
              <Command.Item
                value="切换浅色模式 清透暖白"
                onSelect={() => {
                  setTheme('light');
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 aria-selected:bg-[var(--brand-soft)]"
              >
                <Sun className="h-3.5 w-3.5 text-amber-500" />
                <span>切换为清透浅色模式</span>
              </Command.Item>
              <Command.Item
                value="切换深色模式 夜间护眼"
                onSelect={() => {
                  setTheme('dark');
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 aria-selected:bg-[var(--brand-soft)]"
              >
                <Moon className="h-3.5 w-3.5 text-indigo-400" />
                <span>切换为柔和深色模式</span>
              </Command.Item>
              <Command.Item
                value="跟随系统外观"
                onSelect={() => {
                  setTheme('system');
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 aria-selected:bg-[var(--brand-soft)]"
              >
                <Monitor className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>外观跟随系统</span>
              </Command.Item>
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
