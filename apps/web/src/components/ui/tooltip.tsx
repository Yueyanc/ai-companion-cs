import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { HelpCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

export function HelpTip({
  content,
  side = 'top',
  align = 'center',
  className,
  children
}: {
  content: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  className?: string;
  children?: ReactNode;
}) {
  return (
    <TooltipPrimitive.Root delayDuration={180}>
      <TooltipPrimitive.Trigger asChild>
        {children ?? (
          <button
            type="button"
            aria-label="查看说明"
            className={cn(
              'inline-flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-full text-[var(--text-muted)]/80 transition-colors hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]/40',
              className
            )}
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </button>
        )}
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={12}
          className="ui-popover z-[70] max-w-[260px] rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[11.5px] font-normal leading-relaxed text-[var(--text-secondary)] shadow-[var(--shadow-md)]"
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
