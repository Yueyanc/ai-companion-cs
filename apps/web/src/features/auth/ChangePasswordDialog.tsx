import { AlertCircle, Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog';

interface ChangePasswordDialogProps {
  open: boolean;
  username: string | null;
  onOpenChange: (open: boolean) => void;
}

export function ChangePasswordDialog({
  open,
  username,
  onOpenChange
}: ChangePasswordDialogProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrent(false);
      setShowNew(false);
      setErrorMsg(null);
    }
  }, [open]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!currentPassword || !newPassword) {
      setErrorMsg('请填写完整密码信息');
      return;
    }
    if (newPassword.length < 6) {
      setErrorMsg('新密码至少需要 6 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('两次输入的新密码不一致');
      return;
    }
    if (newPassword === currentPassword) {
      setErrorMsg('新密码不能与当前密码相同');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      await companionApi.changePassword(currentPassword, newPassword);
      toast.success('密码修改成功，其他设备会话已自动失效');
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '修改密码失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--brand)]" />
            修改管理员密码
          </DialogTitle>
          <DialogDescription>
            当前登录账号：{username || 'admin'}。修改后立即生效，并使其他浏览器已登录的旧会话失效。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={e => void handleSubmit(e)} className="mt-4 space-y-3.5">
          {errorMsg ? (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/25 bg-rose-500/8 px-3 py-2 text-[12px] text-rose-700 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
              <span>{errorMsg}</span>
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-[var(--text-primary)]">当前密码</span>
            <div className="relative">
              <input
                type={showCurrent ? 'text' : 'password'}
                autoComplete="current-password"
                autoFocus
                value={currentPassword}
                onChange={e => {
                  setCurrentPassword(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="请输入当前密码"
                className="h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] pl-3 pr-9 text-[13px] text-[var(--text-primary)] focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowCurrent(v => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                {showCurrent ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </label>

          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-[var(--text-primary)]">新密码</span>
            <div className="relative">
              <input
                type={showNew ? 'text' : 'password'}
                autoComplete="new-password"
                value={newPassword}
                onChange={e => {
                  setNewPassword(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="至少 6 位，建议含字母、数字与符号"
                className="h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] pl-3 pr-9 text-[13px] text-[var(--text-primary)] focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowNew(v => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                {showNew ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </label>

          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-[var(--text-primary)]">确认新密码</span>
            <input
              type={showNew ? 'text' : 'password'}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={e => {
                setConfirmPassword(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="再次输入新密码"
              className="h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none"
            />
          </label>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="md"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={saving || !currentPassword || !newPassword || !confirmPassword}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              确认修改
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
