import type { KnowledgeTagColor } from '@companion/protocol';

export const TAG_COLOR_OPTIONS: ReadonlyArray<{
  value: KnowledgeTagColor;
  label: string;
  dotClass: string;
  chipClass: string;
}> = [
  {
    value: 'indigo',
    label: '靛蓝',
    dotClass: 'bg-indigo-500',
    chipClass:
      'border-indigo-500/25 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300'
  },
  {
    value: 'emerald',
    label: '翠绿',
    dotClass: 'bg-emerald-500',
    chipClass:
      'border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
  },
  {
    value: 'amber',
    label: '琥珀',
    dotClass: 'bg-amber-500',
    chipClass:
      'border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-300'
  },
  {
    value: 'sky',
    label: '天蓝',
    dotClass: 'bg-sky-500',
    chipClass: 'border-sky-500/25 bg-sky-500/12 text-sky-700 dark:text-sky-300'
  },
  {
    value: 'violet',
    label: '紫罗兰',
    dotClass: 'bg-violet-500',
    chipClass:
      'border-violet-500/25 bg-violet-500/12 text-violet-700 dark:text-violet-300'
  },
  {
    value: 'rose',
    label: '玫红',
    dotClass: 'bg-rose-500',
    chipClass: 'border-rose-500/25 bg-rose-500/12 text-rose-700 dark:text-rose-300'
  },
  {
    value: 'slate',
    label: '中性灰',
    dotClass: 'bg-slate-500',
    chipClass:
      'border-slate-500/25 bg-slate-500/12 text-slate-700 dark:text-slate-300'
  }
];

const COLOR_MAP = new Map(TAG_COLOR_OPTIONS.map(c => [c.value, c]));

export function getTagStyle(color?: KnowledgeTagColor | string) {
  return COLOR_MAP.get((color as KnowledgeTagColor) ?? 'indigo') ?? TAG_COLOR_OPTIONS[0]!;
}
