import * as ContextMenuPrimitive from '@radix-ui/react-context-menu';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/utils';

export const ContextMenu = ContextMenuPrimitive.Root;
export const ContextMenuTrigger = ContextMenuPrimitive.Trigger;

export function ContextMenuContent({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Content>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        className={cn(
          'ui-popover z-50 min-w-[176px] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] p-1 text-xs shadow-[var(--shadow-md)]',
          className
        )}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}

export function ContextMenuItem({
  className,
  inset,
  destructive,
  ...props
}: ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Item> & {
  inset?: boolean;
  destructive?: boolean;
}) {
  return (
    <ContextMenuPrimitive.Item
      className={cn(
        'relative flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
        destructive
          ? 'text-rose-600 focus:bg-rose-500/10 dark:text-rose-400'
          : 'text-[var(--text-primary)] focus:bg-[var(--surface-subtle)]',
        inset && 'pl-7',
        className
      )}
      {...props}
    />
  );
}

export function ContextMenuSeparator({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Separator>) {
  return (
    <ContextMenuPrimitive.Separator
      className={cn('my-1 h-px bg-[var(--border-subtle)]', className)}
      {...props}
    />
  );
}
