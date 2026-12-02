import type { KnowledgeFolder } from '@companion/protocol';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  Search,
  X
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '../../components/ui/dialog';
import { cn } from '../../lib/utils';

export interface FolderPickerDialogProps {
  open: boolean;
  value: string | null;
  folders: KnowledgeFolder[];
  disabledFolderIds?: ReadonlySet<string>;
  title?: string;
  description?: string;
  rootLabel?: string;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: (folderId: string | null) => void | Promise<void>;
  onCreateFolder?: (data: { name: string; parentId: string | null }) => Promise<KnowledgeFolder>;
}

interface VisibleTreeRow {
  id: string | null; // null represents root
  depth: number;
  hasChildren: boolean;
  disabled: boolean;
  folder: KnowledgeFolder | null;
}

function getAncestorChain(
  folderId: string | null,
  folderById: Map<string, KnowledgeFolder>
): KnowledgeFolder[] {
  if (!folderId) return [];
  const chain: KnowledgeFolder[] = [];
  const seen = new Set<string>();
  let cur: string | null = folderId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const folder = folderById.get(cur);
    if (!folder) break;
    chain.unshift(folder);
    cur = folder.parentId;
  }
  return chain;
}

export function FolderPickerDialog({
  open,
  value,
  folders,
  disabledFolderIds,
  title = '选择所属文件夹',
  description = '浏览目录树并选择目标文件夹，支持搜索定位或直接新建子目录',
  rootLabel = '根目录（顶层）',
  confirmLabel = '选择此文件夹',
  onClose,
  onConfirm,
  onCreateFolder
}: FolderPickerDialogProps) {
  const [draftId, setDraftId] = useState<string | null>(value);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Inline create subfolder state
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingSaving, setCreatingSaving] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const newFolderInputRef = useRef<HTMLInputElement>(null);
  const treeContainerRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);

  const folderById = useMemo(
    () => new Map<string, KnowledgeFolder>(folders.map(f => [f.id, f])),
    [folders]
  );

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, KnowledgeFolder[]>();
    for (const f of folders) {
      const parentKey = f.parentId && folderById.has(f.parentId) ? f.parentId : null;
      const arr = map.get(parentKey) ?? [];
      arr.push(f);
      map.set(parentKey, arr);
    }
    return map;
  }, [folders, folderById]);

  const recursiveDocCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const compute = (id: string, visiting = new Set<string>()): number => {
      if (counts.has(id)) return counts.get(id)!;
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const direct = folderById.get(id)?.docCount ?? 0;
      const children = childrenByParent.get(id) ?? [];
      const total = direct + children.reduce((sum, child) => sum + compute(child.id, visiting), 0);
      counts.set(id, total);
      return total;
    };
    for (const f of folders) compute(f.id);
    return counts;
  }, [folders, folderById, childrenByParent]);

  const pathLabelOf = useCallback(
    (folderId: string | null): string => {
      if (!folderId) return rootLabel;
      const chain = getAncestorChain(folderId, folderById);
      return chain.length > 0 ? chain.map(f => f.name).join(' / ') : rootLabel;
    },
    [folderById, rootLabel]
  );

  // Reset picker state strictly on closed -> open transition (so inline folder creation keeps its new selection)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    setDraftId(value ?? null);
    setQuery('');
    setCreatingOpen(false);
    setNewFolderName('');

    const nextExpanded = new Set<string>();
    // Auto-expand ancestors of currently selected folder so it's immediately visible
    const chain = getAncestorChain(value ?? null, folderById);
    for (const item of chain) {
      nextExpanded.add(item.id);
    }
    // For modest trees, expand top-level folders so structure is immediately clear
    if (folders.length <= 40) {
      for (const top of childrenByParent.get(null) ?? []) {
        if ((childrenByParent.get(top.id)?.length ?? 0) > 0) {
          nextExpanded.add(top.id);
        }
      }
    }
    setExpandedIds(nextExpanded);
    requestAnimationFrame(() => {
      const selectedEl = treeContainerRef.current?.querySelector<HTMLElement>(
        '[data-selected-folder="true"]'
      );
      selectedEl?.scrollIntoView({ block: 'nearest' });
    });
  }, [open, value, folders.length, folderById, childrenByParent]);

  useEffect(() => {
    if (creatingOpen) {
      newFolderInputRef.current?.focus();
    }
  }, [creatingOpen]);

  const draftChain = useMemo(
    () => getAncestorChain(draftId, folderById),
    [draftId, folderById]
  );

  const normalizedQuery = query.trim().toLowerCase();

  const searchMatches = useMemo(() => {
    if (!normalizedQuery) return [];
    const results: Array<{
      id: string | null;
      name: string;
      parentPath: string;
      docCount: number;
      disabled: boolean;
    }> = [];

    if (
      rootLabel.toLowerCase().includes(normalizedQuery) ||
      '根目录'.includes(normalizedQuery) ||
      'root'.includes(normalizedQuery)
    ) {
      results.push({
        id: null,
        name: rootLabel,
        parentPath: '',
        docCount: 0,
        disabled: false
      });
    }

    for (const f of folders) {
      const chain = getAncestorChain(f.id, folderById);
      const fullPath = chain.map(c => c.name).join(' / ');
      if (
        f.name.toLowerCase().includes(normalizedQuery) ||
        fullPath.toLowerCase().includes(normalizedQuery)
      ) {
        results.push({
          id: f.id,
          name: f.name,
          parentPath: chain.length > 1 ? chain.slice(0, -1).map(c => c.name).join(' / ') : rootLabel,
          docCount: recursiveDocCounts.get(f.id) ?? f.docCount,
          disabled: Boolean(disabledFolderIds?.has(f.id))
        });
      }
    }
    return results;
  }, [normalizedQuery, folders, folderById, recursiveDocCounts, disabledFolderIds, rootLabel]);

  // Flat list of currently visible tree rows (used for rendering + instant keyboard navigation)
  const visibleRows = useMemo<VisibleTreeRow[]>(() => {
    const rows: VisibleTreeRow[] = [
      { id: null, depth: 0, hasChildren: false, disabled: false, folder: null }
    ];
    const walk = (parentId: string | null, depth: number, visiting: Set<string>) => {
      const children = childrenByParent.get(parentId) ?? [];
      for (const folder of children) {
        if (visiting.has(folder.id)) continue;
        const subChildren = childrenByParent.get(folder.id) ?? [];
        const hasChildren = subChildren.length > 0;
        rows.push({
          id: folder.id,
          depth,
          hasChildren,
          disabled: Boolean(disabledFolderIds?.has(folder.id)),
          folder
        });
        if (hasChildren && expandedIds.has(folder.id)) {
          const nextVisiting = new Set(visiting);
          nextVisiting.add(folder.id);
          walk(folder.id, depth + 1, nextVisiting);
        }
      }
    };
    walk(null, 0, new Set());
    return rows;
  }, [childrenByParent, expandedIds, disabledFolderIds]);

  const anyExpandable = useMemo(
    () => folders.some(f => (childrenByParent.get(f.id)?.length ?? 0) > 0),
    [folders, childrenByParent]
  );

  const allExpanded = useMemo(() => {
    if (!anyExpandable) return false;
    return folders.every(
      f => (childrenByParent.get(f.id)?.length ?? 0) === 0 || expandedIds.has(f.id)
    );
  }, [anyExpandable, folders, childrenByParent, expandedIds]);

  function toggleExpand(folderId: string) {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }

  function handleToggleExpandAll() {
    if (allExpanded) {
      setExpandedIds(new Set());
    } else {
      const allParents = new Set<string>();
      for (const f of folders) {
        if ((childrenByParent.get(f.id)?.length ?? 0) > 0) allParents.add(f.id);
      }
      setExpandedIds(allParents);
    }
  }

  async function handleConfirmTarget(targetId: string | null) {
    if (targetId && disabledFolderIds?.has(targetId)) return;
    setSubmitting(true);
    try {
      await onConfirm(targetId);
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleInlineCreate() {
    if (!onCreateFolder || !newFolderName.trim()) return;
    const parentId = draftId && !disabledFolderIds?.has(draftId) ? draftId : null;
    setCreatingSaving(true);
    try {
      const created = await onCreateFolder({
        name: newFolderName.trim(),
        parentId
      });
      if (parentId) {
        setExpandedIds(prev => new Set(prev).add(parentId));
      }
      setDraftId(created.id);
      setNewFolderName('');
      setCreatingOpen(false);
      setQuery('');
    } finally {
      setCreatingSaving(false);
    }
  }

  function handleTreeKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (creatingOpen) return;

    const selectableRows = normalizedQuery
      ? searchMatches.filter(r => !r.disabled).map(r => ({ id: r.id, hasChildren: false, folder: null as KnowledgeFolder | null }))
      : visibleRows.filter(r => !r.disabled);

    if (selectableRows.length === 0) return;

    const curIdx = selectableRows.findIndex(r => r.id === draftId);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIdx = curIdx < 0 ? 0 : Math.min(curIdx + 1, selectableRows.length - 1);
      setDraftId(selectableRows[nextIdx]!.id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const nextIdx = curIdx <= 0 ? 0 : curIdx - 1;
      setDraftId(selectableRows[nextIdx]!.id);
    } else if (!normalizedQuery && e.key === 'ArrowRight' && draftId) {
      const row = visibleRows.find(r => r.id === draftId);
      if (row?.hasChildren && !expandedIds.has(draftId)) {
        e.preventDefault();
        toggleExpand(draftId);
      }
    } else if (!normalizedQuery && e.key === 'ArrowLeft' && draftId) {
      if (expandedIds.has(draftId)) {
        e.preventDefault();
        toggleExpand(draftId);
      } else {
        const curFolder = folderById.get(draftId);
        if (curFolder) {
          const parentId = curFolder.parentId && folderById.has(curFolder.parentId) ? curFolder.parentId : null;
          if (!parentId || !disabledFolderIds?.has(parentId)) {
            e.preventDefault();
            setDraftId(parentId);
          }
        }
      }
    } else if (e.key === 'Enter' && document.activeElement !== searchInputRef.current) {
      e.preventDefault();
      void handleConfirmTarget(draftId);
    }
  }

  const draftParentLabel = draftId ? (folderById.get(draftId)?.name ?? rootLabel) : rootLabel;

  return (
    <Dialog open={open} onOpenChange={next => !next && onClose()}>
      <DialogContent
        hideClose
        overlayClassName="z-[60]"
        className="z-[60] flex max-h-[82dvh] w-[calc(100vw-2rem)] max-w-lg flex-col overflow-hidden p-0"
      >
        <DialogDescription className="sr-only">{description}</DialogDescription>

        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-4 py-3">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <FolderOpen className="h-4 w-4 text-amber-500" />
            <span>{title}</span>
          </DialogTitle>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭文件夹选择器"
            className="pressable rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Search & Breadcrumb Toolbar */}
        <div className="space-y-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    handleTreeKeyDown(e);
                  } else if (e.key === 'Enter' && normalizedQuery && searchMatches.length > 0) {
                    const firstEnabled = searchMatches.find(m => !m.disabled);
                    if (firstEnabled) {
                      e.preventDefault();
                      setDraftId(firstEnabled.id);
                    }
                  }
                }}
                placeholder="搜索文件夹名称或路径…"
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] pl-8 pr-7 text-xs focus:border-[var(--brand)] focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label="清空搜索"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </div>

            {!normalizedQuery && anyExpandable ? (
              <button
                type="button"
                onClick={handleToggleExpandAll}
                className="pressable h-8 shrink-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                {allExpanded ? '全部收起' : '全部展开'}
              </button>
            ) : null}
          </div>

          {/* Interactive Selected Path Breadcrumb */}
          <div className="flex flex-wrap items-center gap-1 text-[11px] text-[var(--text-muted)]">
            <span className="shrink-0">位置：</span>
            <button
              type="button"
              onClick={() => setDraftId(null)}
              className={cn(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors',
                draftId === null
                  ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand)]'
                  : 'hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]'
              )}
            >
              <HardDrive className="h-3 w-3" />
              <span>{rootLabel}</span>
            </button>
            {draftChain.map((segment, index) => {
              const isLast = index === draftChain.length - 1;
              const isBlocked = Boolean(disabledFolderIds?.has(segment.id));
              return (
                <div key={segment.id} className="inline-flex min-w-0 items-center gap-1">
                  <ChevronRight className="h-3 w-3 shrink-0 opacity-60" />
                  <button
                    type="button"
                    disabled={isBlocked}
                    onClick={() => setDraftId(segment.id)}
                    className={cn(
                      'max-w-[160px] truncate rounded px-1.5 py-0.5 transition-colors',
                      isLast
                        ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand)]'
                        : 'hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]',
                      isBlocked && 'cursor-not-allowed opacity-50'
                    )}
                    title={segment.name}
                  >
                    {segment.name}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Scrollable Folder Tree Explorer */}
        <div
          ref={treeContainerRef}
          tabIndex={0}
          onKeyDown={handleTreeKeyDown}
          role="tree"
          aria-label="文件夹目录树"
          className="flex-1 overflow-y-auto px-2.5 py-2 focus:outline-none min-h-[260px] max-h-[380px]"
        >
          {normalizedQuery ? (
            searchMatches.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 py-12 text-center text-xs text-[var(--text-muted)]">
                <Folder className="h-7 w-7 opacity-35" />
                <span>没有匹配「{query.trim()}」的文件夹</span>
              </div>
            ) : (
              <div className="space-y-0.5">
                {searchMatches.map(item => {
                  const selected = draftId === item.id;
                  return (
                    <button
                      key={item.id ?? '__root__'}
                      type="button"
                      role="treeitem"
                      aria-selected={selected}
                      disabled={item.disabled}
                      onClick={() => !item.disabled && setDraftId(item.id)}
                      onDoubleClick={() => {
                        if (!item.disabled) void handleConfirmTarget(item.id);
                      }}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                        item.disabled
                          ? 'cursor-not-allowed opacity-45'
                          : selected
                            ? 'bg-[var(--brand-soft)] text-[var(--brand)] ring-1 ring-inset ring-[var(--brand-border)]'
                            : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {item.id === null ? (
                          <HardDrive className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        ) : selected ? (
                          <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" />
                        ) : (
                          <Folder className="h-4 w-4 shrink-0 fill-amber-400/20 text-amber-500" />
                        )}
                        <div className="min-w-0">
                          <div className={cn('truncate', selected && 'font-medium')}>
                            {item.name}
                          </div>
                          {item.parentPath ? (
                            <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                              {item.parentPath}
                            </div>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {item.disabled ? (
                          <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                            不可选
                          </span>
                        ) : item.id !== null ? (
                          <span className="text-[10.5px] tabular-nums text-[var(--text-muted)]">
                            {item.docCount} 篇
                          </span>
                        ) : null}
                        {selected ? <Check className="h-3.5 w-3.5 text-[var(--brand)]" /> : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <div className="space-y-0.5">
              {visibleRows.map(row => {
                const isRoot = row.id === null;
                const selected = draftId === row.id;
                const expanded = row.id ? expandedIds.has(row.id) : false;
                const subCount = row.id ? (childrenByParent.get(row.id)?.length ?? 0) : 0;
                const totalDocs = row.id ? (recursiveDocCounts.get(row.id) ?? row.folder?.docCount ?? 0) : null;

                return (
                  <div
                    key={row.id ?? '__root__'}
                    role="treeitem"
                    aria-selected={selected}
                    aria-expanded={row.hasChildren ? expanded : undefined}
                    data-selected-folder={selected ? 'true' : undefined}
                    style={{ paddingLeft: isRoot ? '8px' : `${12 + row.depth * 20}px` }}
                    onClick={() => {
                      if (!row.disabled) setDraftId(row.id);
                    }}
                    onDoubleClick={() => {
                      if (row.disabled) return;
                      if (row.hasChildren && row.id) {
                        toggleExpand(row.id);
                      } else {
                        void handleConfirmTarget(row.id);
                      }
                    }}
                    className={cn(
                      'group relative flex select-none items-center justify-between gap-2 rounded-lg py-1.5 pr-2.5 text-xs transition-colors',
                      row.disabled
                        ? 'cursor-not-allowed opacity-45'
                        : 'cursor-pointer',
                      !row.disabled && selected
                        ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand)] ring-1 ring-inset ring-[var(--brand-border)]'
                        : !row.disabled
                          ? 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                          : 'text-[var(--text-muted)]'
                    )}
                  >
                    {/* Subtle depth guide lines */}
                    {!isRoot && row.depth > 0
                      ? Array.from({ length: row.depth }).map((_, lvl) => (
                          <span
                            key={lvl}
                            aria-hidden
                            style={{ left: `${20 + lvl * 20}px` }}
                            className="pointer-events-none absolute bottom-0 top-0 w-px bg-[var(--border-subtle)]"
                          />
                        ))
                      : null}

                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      {isRoot ? (
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                          <HardDrive
                            className={cn(
                              'h-3.5 w-3.5',
                              selected ? 'text-[var(--brand)]' : 'text-[var(--text-muted)]'
                            )}
                          />
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            tabIndex={-1}
                            aria-label={expanded ? '收起子文件夹' : '展开子文件夹'}
                            onClick={e => {
                              e.stopPropagation();
                              if (row.id && row.hasChildren) toggleExpand(row.id);
                            }}
                            className={cn(
                              'flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-black/6 dark:hover:bg-white/10',
                              row.hasChildren ? 'text-[var(--text-muted)]' : 'pointer-events-none opacity-0'
                            )}
                          >
                            {expanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </button>

                          {selected || expanded ? (
                            <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" />
                          ) : (
                            <Folder className="h-4 w-4 shrink-0 fill-amber-400/20 text-amber-500" />
                          )}
                        </>
                      )}

                      <span className="truncate" title={isRoot ? rootLabel : row.folder?.name}>
                        {isRoot ? rootLabel : row.folder?.name}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {row.disabled ? (
                        <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-muted)]">
                          不可选
                        </span>
                      ) : !isRoot ? (
                        <span className="text-[10.5px] font-normal tabular-nums text-[var(--text-muted)]">
                          {subCount > 0 ? `${subCount} 子目录 · ` : ''}
                          {totalDocs} 篇
                        </span>
                      ) : null}

                      <span className="flex h-4 w-4 items-center justify-center">
                        {selected ? <Check className="h-3.5 w-3.5 text-[var(--brand)]" /> : null}
                      </span>
                    </div>
                  </div>
                );
              })}

              {folders.length === 0 ? (
                <div className="px-3 py-6 text-center text-[11px] text-[var(--text-muted)]">
                  暂无子文件夹，可直接放在「{rootLabel}」{onCreateFolder ? '，或在下方新建文件夹' : ''}
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* Inline Create Folder Panel (optional) */}
        {onCreateFolder && creatingOpen ? (
          <div className="border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-4 py-2.5">
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="truncate">
                在「<span className="font-medium text-[var(--text-primary)]">{draftParentLabel}</span>」下新建子文件夹
              </span>
              <button
                type="button"
                onClick={() => {
                  setCreatingOpen(false);
                  setNewFolderName('');
                }}
                className="hover:text-[var(--text-primary)]"
              >
                取消
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                ref={newFolderInputRef}
                type="text"
                value={newFolderName}
                onChange={e => setNewFolderName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleInlineCreate();
                  } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    setCreatingOpen(false);
                    setNewFolderName('');
                  }
                }}
                placeholder="输入新文件夹名称…"
                className="h-8 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-xs focus:border-[var(--brand)] focus:outline-none"
              />
              <Button
                variant="primary"
                size="xs"
                disabled={creatingSaving || !newFolderName.trim()}
                onClick={() => void handleInlineCreate()}
              >
                {creatingSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : '创建并选中'}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-4 py-3">
          <div className="min-w-0 flex-1">
            {onCreateFolder && !creatingOpen ? (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setCreatingOpen(true)}
                className="text-[var(--text-secondary)] hover:text-[var(--brand)]"
              >
                <FolderPlus className="h-3.5 w-3.5 text-amber-500" />
                新建文件夹
              </Button>
            ) : (
              <span
                className="block truncate text-[11px] text-[var(--text-muted)]"
                title={pathLabelOf(draftId)}
              >
                已选：{pathLabelOf(draftId)}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button variant="secondary" size="sm" disabled={submitting} onClick={onClose}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={submitting || Boolean(draftId && disabledFolderIds?.has(draftId))}
              onClick={() => void handleConfirmTarget(draftId)}
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {confirmLabel}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== FORM FIELD TRIGGER ==================== */

export interface FolderPickerFieldProps {
  value: string | null;
  folders: KnowledgeFolder[];
  folderPathLabel: (folderId: string | null) => string;
  disabled?: boolean;
  disabledFolderIds?: ReadonlySet<string>;
  rootLabel?: string;
  dialogTitle?: string;
  dialogDescription?: string;
  confirmLabel?: string;
  prefixLabel?: string;
  className?: string;
  onChange: (folderId: string | null) => void;
  onCreateFolder?: (data: { name: string; parentId: string | null }) => Promise<KnowledgeFolder>;
}

export function FolderPickerField({
  value,
  folders,
  folderPathLabel,
  disabled = false,
  disabledFolderIds,
  rootLabel = '根目录（顶层）',
  dialogTitle = '选择所属文件夹',
  dialogDescription,
  confirmLabel = '选择此文件夹',
  prefixLabel,
  className,
  onChange,
  onCreateFolder
}: FolderPickerFieldProps) {
  const [open, setOpen] = useState(false);

  const displayLabel = value ? folderPathLabel(value) : rootLabel;
  const fullDisplay = prefixLabel ? `${prefixLabel}${displayLabel}` : displayLabel;

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        title={fullDisplay}
        className={cn(
          'pressable group flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-left text-xs transition-colors hover:border-[var(--border-strong)] focus:border-[var(--brand)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-55',
          open && 'border-[var(--brand)] ring-2 ring-[var(--brand-soft)]',
          className
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          {value ? (
            <Folder className="h-3.5 w-3.5 shrink-0 fill-amber-400/20 text-amber-500" />
          ) : (
            <HardDrive className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <span className="truncate text-[var(--text-primary)]">{fullDisplay}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors group-hover:bg-[var(--brand-soft)] group-hover:text-[var(--brand)]">
          <span>选择</span>
          <ChevronRight className="h-3 w-3" />
        </span>
      </button>

      <FolderPickerDialog
        open={open}
        value={value}
        folders={folders}
        disabledFolderIds={disabledFolderIds}
        title={dialogTitle}
        description={dialogDescription}
        rootLabel={rootLabel}
        confirmLabel={confirmLabel}
        onClose={() => setOpen(false)}
        onConfirm={nextId => onChange(nextId)}
        onCreateFolder={onCreateFolder}
      />
    </>
  );
}
