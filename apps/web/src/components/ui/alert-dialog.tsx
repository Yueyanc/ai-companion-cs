import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { buttonVariants } from './button';

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  destructive = false,
  onConfirm,
  children
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
  children?: ReactNode;
}) {
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {children}
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Overlay className="ui-overlay fixed inset-0 z-50 bg-stone-950/35 backdrop-blur-[2px] dark:bg-black/60" />
        <AlertDialogPrimitive.Content className="ui-dialog fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-sm max-h-[calc(100dvh-2.5rem)] overflow-y-auto -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-card)] p-5 shadow-[var(--shadow-md)] space-y-4 focus:outline-none">
          <div className="space-y-1.5">
            <AlertDialogPrimitive.Title className="text-sm font-semibold text-[var(--text-primary)]">
              {title}
            </AlertDialogPrimitive.Title>
            <AlertDialogPrimitive.Description className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {description}
            </AlertDialogPrimitive.Description>
          </div>
          <div className="flex items-center justify-end gap-2">
            <AlertDialogPrimitive.Cancel
              className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))}
            >
              {cancelLabel}
            </AlertDialogPrimitive.Cancel>
            <AlertDialogPrimitive.Action
              onClick={() => void onConfirm()}
              className={cn(
                buttonVariants({ variant: destructive ? 'danger' : 'primary', size: 'sm' })
              )}
            >
              {confirmLabel}
            </AlertDialogPrimitive.Action>
          </div>
        </AlertDialogPrimitive.Content>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}
