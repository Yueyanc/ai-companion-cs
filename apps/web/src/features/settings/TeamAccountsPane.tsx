import type { AdminUserSummary, UserRole } from '@companion/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Ban,
  CheckCircle2,
  KeyRound,
  Loader2,
  Shield,
  Trash2,
  UserPlus,
  Users
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { Skeleton } from '../../components/ui/skeleton';
import { queryKeys } from '../../lib/query-client';
import { cn, formatShortDate } from '../../lib/utils';
import {
  SETTING_INPUT_CLASS,
  SettingGroup,
  SettingsPaneHeader,
  StatusPill
} from './SettingsPrimitives';

const ROLE_OPTIONS: Array<{ value: UserRole; label: string }> = [
  { value: 'support', label: '外部客服（仅限 4 个接待页面）' },
  { value: 'admin', label: '超级管理员（全部权限与系统更新）' }
];

export function TeamAccountsPane() {
  const qc = useQueryClient();
  const { data: auth } = useQuery({
    queryKey: queryKeys.auth,
    queryFn: () => companionApi.getAuthStatus(),
    retry: false
  });
  const { data, isLoading } = useQuery({
    queryKey: queryKeys.adminUsers,
    queryFn: () => companionApi.listAdminUsers()
  });

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('support');

  const [resetTargetId, setResetTargetId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  const createMutation = useMutation({
    mutationFn: () =>
      companionApi.createAdminUser({
        username: username.trim(),
        displayName: displayName.trim(),
        password,
        role
      }),
    onSuccess: created => {
      setUsername('');
      setDisplayName('');
      setPassword('');
      setRole('support');
      void qc.invalidateQueries({ queryKey: queryKeys.adminUsers });
      toast.success(`已创建账号「${created.username}」`);
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '创建账号失败');
    }
  });

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      patch
    }: {
      id: string;
      patch: Parameters<typeof companionApi.updateAdminUser>[1];
    }) => companionApi.updateAdminUser(id, patch),
    onSuccess: (_user, vars) => {
      void qc.invalidateQueries({ queryKey: queryKeys.adminUsers });
      if (vars.patch.newPassword) {
        setResetTargetId(null);
        setResetPassword('');
        toast.success('已重置密码，对方旧登录态已立即失效');
      } else if (vars.patch.disabled === true) {
        toast.info('已停用该账号，对方登录态已立即失效');
      } else if (vars.patch.disabled === false) {
        toast.success('已重新启用该账号');
      } else if (vars.patch.role) {
        toast.success('已更新角色权限，对方需重新登录生效');
      }
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '更新账号失败');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => companionApi.deleteAdminUser(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.adminUsers });
      toast.success('已删除该成员账号');
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '删除账号失败');
    }
  });

  const users = data?.users ?? [];
  const authRequired = data?.authRequired ?? auth?.authRequired ?? true;
  const currentUsername = auth?.username ?? null;

  function handleDelete(u: AdminUserSummary) {
    if (!window.confirm(`确定删除账号「${u.username}」吗？删除后对方将立即无法登录。`)) {
      return;
    }
    deleteMutation.mutate(u.id);
  }

  return (
    <div className="space-y-6">
      <SettingsPaneHeader
        title="成员账号与权限"
        help="为外部客服创建受限子账号：仅可访问陪跑调试台、会话与人工接管、学员档案与跟进、陪跑营激活码 4 个页面，无权查看知识库、Q&A、系统设置或执行版本更新。"
        badge={
          <StatusPill
            tone={authRequired ? 'ready' : 'pending'}
            label={authRequired ? `${users.length} 个账号` : '当前未开启登录认证'}
          />
        }
      />

      {!authRequired ? (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800 dark:text-amber-200">
          当前环境未配置 <code className="font-mono">ADMIN_PASSWORD</code>，后台处于免登录开发模式；线上部署配置{' '}
          <code className="font-mono">ADMIN_PASSWORD</code> 后，下方账号与角色隔离会自动生效。
        </div>
      ) : null}

      {/* Role permission summary card */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 p-3.5 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Users className="h-3.5 w-3.5 text-sky-500" />
            <span>外部客服（support）</span>
          </div>
          <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
            仅可访问：陪跑调试台、会话与人工接管、学员档案与跟进、陪跑营激活码。
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
            前后端双重拦截：禁止访问飞书知识库、Q&A、沉淀 Q&A、系统设置、飞书授权及系统版本更新。
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 p-3.5 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Shield className="h-3.5 w-3.5 text-[var(--brand)]" />
            <span>超级管理员（admin）</span>
          </div>
          <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
            拥有全部页面访问权限、大模型与通道密钥配置、版本升级回退，以及成员账号管理权限。
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
            停用账号、变更角色或重置密码后，对方原有 Cookie 会立即失效。
          </p>
        </div>
      </div>

      {/* Create account form */}
      <SettingGroup title="新增成员账号">
        <div className="py-3.5 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                登录账号 <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={username}
                onChange={e => setUsername(e.target.value)}
                placeholder="例如：kf_xiaowang"
                className={SETTING_INPUT_CLASS}
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                备注名称
              </label>
              <input
                type="text"
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
                placeholder="例如：外包客服-小王"
                className={SETTING_INPUT_CLASS}
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                初始密码（至少 6 位） <span className="text-rose-500">*</span>
              </label>
              <input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="输入初始登录密码"
                className={SETTING_INPUT_CLASS}
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                角色权限
              </label>
              <Select
                value={role}
                onValueChange={val => setRole(val as UserRole)}
                options={ROLE_OPTIONS}
              />
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <Button
              variant="primary"
              size="sm"
              disabled={createMutation.isPending || username.trim().length < 2 || password.length < 6}
              onClick={() => createMutation.mutate()}
            >
              {createMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UserPlus className="h-3.5 w-3.5" />
              )}
              创建成员账号
            </Button>
          </div>
        </div>
      </SettingGroup>

      {/* Account list */}
      <SettingGroup title="已有账号列表">
        {isLoading ? (
          <div className="space-y-2 py-3">
            <Skeleton className="h-14 w-full rounded-xl" />
            <Skeleton className="h-14 w-full rounded-xl" />
          </div>
        ) : users.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">
            暂无成员账号，可在上方创建外部客服或管理员账号
          </div>
        ) : (
          users.map(u => {
            const isSelf = Boolean(currentUsername && u.username === currentUsername);
            const isResetting = resetTargetId === u.id;
            return (
              <div key={u.id} className="py-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px] font-semibold text-[var(--text-primary)]">
                        {u.username}
                      </span>
                      {u.displayName ? (
                        <span className="text-xs text-[var(--text-secondary)]">
                          （{u.displayName}）
                        </span>
                      ) : null}
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                          u.role === 'admin'
                            ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                            : 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                        )}
                      >
                        {u.role === 'admin' ? '超级管理员' : '外部客服'}
                      </span>
                      {u.disabled ? (
                        <span className="rounded-full bg-rose-500/12 px-2 py-0.5 text-[10.5px] font-medium text-rose-600 dark:text-rose-300">
                          已停用
                        </span>
                      ) : null}
                      {isSelf ? (
                        <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
                          当前账号
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      创建于 {formatShortDate(u.createdAt)}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="w-[140px]">
                      <Select
                        value={u.role}
                        disabled={isSelf || updateMutation.isPending}
                        onValueChange={val =>
                          updateMutation.mutate({ id: u.id, patch: { role: val as UserRole } })
                        }
                        options={[
                          { value: 'support', label: '外部客服' },
                          { value: 'admin', label: '超级管理员' }
                        ]}
                      />
                    </div>

                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        setResetTargetId(isResetting ? null : u.id);
                        setResetPassword('');
                      }}
                    >
                      <KeyRound className="h-3 w-3" />
                      重置密码
                    </Button>

                    <Button
                      variant={u.disabled ? 'emerald' : 'secondary'}
                      size="xs"
                      disabled={isSelf || updateMutation.isPending}
                      onClick={() =>
                        updateMutation.mutate({
                          id: u.id,
                          patch: { disabled: !u.disabled }
                        })
                      }
                    >
                      {u.disabled ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" />
                          启用
                        </>
                      ) : (
                        <>
                          <Ban className="h-3 w-3" />
                          停用
                        </>
                      )}
                    </Button>

                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={isSelf || deleteMutation.isPending}
                      title={isSelf ? '不能删除当前登录账号' : '删除账号'}
                      onClick={() => handleDelete(u)}
                      className="text-[var(--text-muted)] hover:text-rose-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {isResetting ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5">
                    <input
                      type="password"
                      value={resetPassword}
                      onChange={e => setResetPassword(e.target.value)}
                      placeholder={`为「${u.username}」设置新密码（至少 6 位）`}
                      className={cn(SETTING_INPUT_CLASS, 'h-8 flex-1 min-w-[200px]')}
                    />
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={resetPassword.length < 6 || updateMutation.isPending}
                      onClick={() =>
                        updateMutation.mutate({
                          id: u.id,
                          patch: { newPassword: resetPassword }
                        })
                      }
                    >
                      确认重置
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setResetTargetId(null);
                        setResetPassword('');
                      }}
                    >
                      取消
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </SettingGroup>
    </div>
  );
}
