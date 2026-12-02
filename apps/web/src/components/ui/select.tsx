import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';

const EMPTY_SENTINEL = '__companion_select_empty__';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  contentClassName?: string;
  align?: 'start' | 'center' | 'end';
  ariaLabel?: string;
}

const SIZE_CLASSES: Record<NonNullable<SelectProps['size']>, string> = {
  xs: 'h-7 rounded-lg px-2 text-[11px]',
  sm: 'h-8 rounded-lg px-2.5 text-xs',
  md: 'h-9 rounded-lg px-3 text-[13px]'
};

export function Select({
  value,
  onValueChange,
  options,
  placeholder = '请选择…',
  disabled,
  size = 'md',
  className,
  contentClassName,
  align = 'start',
  ariaLabel
}: SelectProps) {
  const hasEmptyOption = options.some(opt => opt.value === '');

  const encodedValue = value === '' ? (hasEmptyOption ? EMPTY_SENTINEL : '') : value;

  function handleChange(next: string) {
    onValueChange(next === EMPTY_SENTINEL ? '' : next);
  }

  return (
    <SelectPrimitive.Root value={encodedValue} onValueChange={handleChange} disabled={disabled}>
      <SelectPrimitive.Trigger
        aria-label={ariaLabel}
        className={cn(
          'group inline-flex w-full cursor-pointer items-center justify-between gap-2 border border-[var(--border-strong)] bg-[var(--surface-canvas)]/75 text-left text-[var(--text-primary)] transition-colors hover:border-[var(--text-muted)]/50 hover:bg-[var(--surface-card)] focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none focus:ring-2 focus:ring-[var(--brand)]/15 data-[placeholder]:text-[var(--text-muted)] data-[state=open]:border-[var(--brand)] data-[state=open]:bg-[var(--surface-card)] data-[state=open]:ring-2 data-[state=open]:ring-[var(--brand)]/15 disabled:cursor-not-allowed disabled:opacity-50',
          SIZE_CLASSES[size],
          className
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon asChild>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-[150ms] ease-out group-data-[state=open]:rotate-180 group-data-[state=open]:text-[var(--text-primary)]" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>

      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={5}
          align={align}
          collisionPadding={12}
          style={{ transformOrigin: 'var(--radix-select-content-transform-origin)' }}
          className={cn(
            'ui-popover z-[80] max-h-[280px] min-w-[var(--radix-select-trigger-width)] max-w-[min(400px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)] p-1 text-[var(--text-primary)] shadow-[var(--shadow-md)]',
            contentClassName
          )}
        >
          <SelectPrimitive.Viewport className="max-h-[270px] overflow-y-auto">
            {options.map(opt => {
              const itemValue = opt.value === '' ? EMPTY_SENTINEL : opt.value;
              return (
                <SelectPrimitive.Item
                  key={itemValue}
                  value={itemValue}
                  disabled={opt.disabled}
                  className="relative flex cursor-pointer select-none items-center rounded-lg py-1.5 pl-2.5 pr-8 text-[12.5px] leading-snug text-[var(--text-primary)] outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-[var(--surface-hover)] data-[state=checked]:font-medium data-[state=checked]:text-[var(--brand)]"
                >
                  <SelectPrimitive.ItemText>
                    <span className="block truncate">{opt.label}</span>
                  </SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator className="absolute right-2.5 inline-flex items-center justify-center text-[var(--brand)]">
                    <Check className="h-3.5 w-3.5" />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              );
            })}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
