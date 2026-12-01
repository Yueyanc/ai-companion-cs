import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

export const buttonVariants = cva(
  'pressable inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]/40 disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none',
  {
    variants: {
      variant: {
        primary:
          'bg-[var(--brand)] text-white shadow-[var(--shadow-xs)] hover:bg-[var(--brand-hover)]',
        secondary:
          'border border-[var(--border-strong)] bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-xs)] hover:bg-[var(--surface-subtle)]',
        soft:
          'border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)]/15',
        ghost:
          'text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]',
        danger:
          'bg-rose-600 text-white shadow-[var(--shadow-xs)] hover:bg-rose-500',
        'danger-soft':
          'border border-rose-500/25 bg-rose-500/10 text-rose-600 hover:bg-rose-500/18 dark:text-rose-400',
        'amber-soft':
          'border border-amber-500/30 bg-amber-500/10 text-amber-700 hover:bg-amber-500/18 dark:text-amber-300',
        emerald:
          'bg-emerald-600 text-white shadow-[var(--shadow-xs)] hover:bg-emerald-500'
      },
      size: {
        xs: 'h-7 px-2.5 text-[11px]',
        sm: 'h-8 px-3 text-xs',
        md: 'h-9 px-3.5 text-xs',
        lg: 'h-10 px-4 text-sm',
        icon: 'h-7 w-7 p-0'
      }
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'sm'
    }
  }
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, type = 'button', ...props }: ButtonProps) {
  return (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}
