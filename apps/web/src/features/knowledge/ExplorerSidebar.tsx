import type { KnowledgeFolder, KnowledgeTag } from '@companion/protocol';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Edit3,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Home,
  Plus,
  Trash2
} from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '../../components/ui/context-menu';
import { cn } from '../../lib/utils';
import { getTagStyle } from './tagStyles';

export type NavLocation =
  | { kind: 'all' }
  | { kind: 'root' }
  | { kind: 'archived' }
  | { kind: 'folder'; folderId: string }
  | { kind: 'tag'; tagName: string };

export interface DragPayload {
  kind: 'doc' | 'folder';
  id: string;
}

interface ExplorerSidebarProps {
  location: NavLocation;
  searchActive: boolean;
  folders: KnowledgeFolder[];
  tags: KnowledgeTag[];
  childrenByParent: Map<string | null, KnowledgeFolder[]>;
  recursiveDocCounts: Map<string, number>;
  activeDocCount: number;
  rootUncategorizedCount: number;
  archivedDocCount: number;
  expandedFolderIds: Set<string>;
  dragItem: DragPayload | null;
  dropTargetId: string | null;
  onNavigate: (loc: NavLocation) => void;
  onToggleExpand: (folderId: string) => void;
  onDragStart: (item: DragPayload) => void;
  onDragEnd: () => void;
  onDropTargetChange: (id: string | null) => void;
  onDropOnFolder: (targetFolderId: string | null) => void;
  onDropOnArchive: (docId: string) => void;
  onOpenCreateFolder: (parentId: string | null) => void;
  onOpenEditFolder: (folder: KnowledgeFolder) => void;
  onRequestDeleteFolder: (folder: KnowledgeFolder) => void;
  onOpenTagManager: () => void;
  onRequestDeleteTag: (tag: KnowledgeTag) => void;
}

export function ExplorerSidebar({
  location,
  searchActive,
  folders,
  tags,
  childrenByParent,
  recursiveDocCounts,
  activeDocCount,
  rootUncategorizedCount,
  archivedDocCount,
  expandedFolderIds,
  dragItem,
  dropTargetId,
  onNavigate,
  onToggleExpand,
  onDragStart,
  onDragEnd,
  onDropTargetChange,
  onDropOnFolder,
  onDropOnArchive,
  onOpenCreateFolder,
  onOpenEditFolder,
  onRequestDeleteFolder,
  onOpenTagManager,
  onRequestDeleteTag
}: ExplorerSidebarProps) {
  function renderFolderTree(parentId: string | null, depth = 0) {
    const items = childrenByParent.get(parentId) ?? [];
    return items.map(folder => {
      const children = childrenByParent.get(folder.id) ?? [];
      const hasChildren = children.length > 0;
      const expanded = expandedFolderIds.has(folder.id);
      const isSelected = !searchActive && location.kind === 'folder' && location.folderId === folder.id;
      const isDropHover = dropTargetId === folder.id;
      const totalCount = recursiveDocCounts.get(folder.id) ?? folder.docCount;

      return (
        <div key={folder.id}>
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div
                draggable
                onDragStart={() => onDragStart({ kind: 'folder', id: folder.id })}
                onDragEnd={onDragEnd}
                onDragOver={e => {
                  e.preventDefault();
                  onDropTargetChange(folder.id);
                }}
                onDragLeave={() => {
                  if (dropTargetId === folder.id) onDropTargetChange(null);
                }}
                onDrop={e => {
                  e.preventDefault();
                  onDropOnFolder(folder.id);
                }}
                style={{ paddingLeft: `${8 + depth * 13}px` }}
                className={cn(
                  'group flex items-center justify-between gap-1 rounded-lg py-1.5 pr-1.5 text-xs transition-colors',
                  isDropHover
                    ? 'bg-[var(--brand-soft)] ring-1 ring-[var(--brand)]'
                    : isSelected
                      ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      onToggleExpand(folder.id);
                    }}
                    className={cn(
                      'flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-black/5 dark:hover:bg-white/10',
                      hasChildren ? 'opacity-75' : 'pointer-events-none opacity-0'
                    )}
                  >
                    {expanded ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate({ kind: 'folder', folderId: folder.id })}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {isSelected || expanded ? (
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    ) : (
                      <Folder className="h-3.5 w-3.5 shrink-0 fill-amber-400/20 text-amber-500" />
                    )}
                    <span className="truncate">{folder.name}</span>
                  </button>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <span className="px-1 text-[10px] tabular-nums text-[var(--text-muted)] group-hover:hidden">
                    {totalCount}
                  </span>
                  <div className="hidden items-center gap-0.5 group-hover:flex">
                    <button
                      type="button"
                      title="新建子文件夹"
                      onClick={e => {
                        e.stopPropagation();
                        onOpenCreateFolder(folder.id);
                      }}
                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-black/8 hover:text-[var(--text-primary)] dark:hover:bg-white/10"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="重命名 / 移动"
                      onClick={e => {
                        e.stopPropagation();
                        onOpenEditFolder(folder);
                      }}
                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-black/8 hover:text-[var(--text-primary)] dark:hover:bg-white/10"
                    >
                      <Edit3 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="删除文件夹"
                      onClick={e => {
                        e.stopPropagation();
                        onRequestDeleteFolder(folder);
                      }}
                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-rose-500/15 hover:text-rose-500"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </div>
            </ContextMenuTrigger>

            <ContextMenuContent>
              <ContextMenuItem onSelect={() => onNavigate({ kind: 'folder', folderId: folder.id })}>
                <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
                打开文件夹
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => onOpenCreateFolder(folder.id)}>
                <FolderPlus className="h-3.5 w-3.5 text-[var(--brand)]" />
                新建子文件夹
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => onOpenEditFolder(folder)}>
                <Edit3 className="h-3.5 w-3.5" />
                重命名 / 移动
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem destructive onSelect={() => onRequestDeleteFolder(folder)}>
                <Trash2 className="h-3.5 w-3.5" />
                删除文件夹
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>

          {hasChildren && expanded ? <div>{renderFolderTree(folder.id, depth + 1)}</div> : null}
        </div>
      );
    });
  }

  return (
    <aside className="hidden w-60 shrink-0 flex-col overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--surface-canvas)]/55 p-2.5 space-y-4 md:flex">
      {/* Quick Access */}
      <div className="space-y-0.5">
        <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          快速访问
        </div>
        <button
          type="button"
          onClick={() => onNavigate({ kind: 'all' })}
          className={cn(
            'flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors',
            !searchActive && location.kind === 'all'
              ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
          )}
        >
          <span className="flex items-center gap-2">
            <HardDrive className="h-3.5 w-3.5 text-[var(--brand)]" />
            全部生效文档
          </span>
          <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
            {activeDocCount}
          </span>
        </button>

        <button
          type="button"
          onDragOver={e => {
            e.preventDefault();
            onDropTargetChange('__root__');
          }}
          onDragLeave={() => {
            if (dropTargetId === '__root__') onDropTargetChange(null);
          }}
          onDrop={e => {
            e.preventDefault();
            onDropOnFolder(null);
          }}
          onClick={() => onNavigate({ kind: 'root' })}
          className={cn(
            'flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors',
            dropTargetId === '__root__'
              ? 'bg-[var(--brand-soft)] ring-1 ring-[var(--brand)]'
              : !searchActive && location.kind === 'root'
                ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
          )}
        >
          <span className="flex items-center gap-2">
            <Home className="h-3.5 w-3.5 text-sky-500" />
            根目录（顶层视图）
          </span>
          <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
            {rootUncategorizedCount}
          </span>
        </button>

        <button
          type="button"
          onDragOver={e => {
            e.preventDefault();
            if (dragItem?.kind === 'doc') onDropTargetChange('__archived__');
          }}
          onDragLeave={() => {
            if (dropTargetId === '__archived__') onDropTargetChange(null);
          }}
          onDrop={e => {
            e.preventDefault();
            onDropTargetChange(null);
            if (dragItem?.kind === 'doc') onDropOnArchive(dragItem.id);
          }}
          onClick={() => onNavigate({ kind: 'archived' })}
          className={cn(
            'flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors',
            dropTargetId === '__archived__'
              ? 'bg-amber-500/20 ring-1 ring-amber-500'
              : !searchActive && location.kind === 'archived'
                ? 'bg-amber-500/15 font-medium text-amber-700 dark:text-amber-300'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
          )}
        >
          <span className="flex items-center gap-2">
            <Archive className="h-3.5 w-3.5 text-amber-500" />
            已归档（自动跳过）
          </span>
          <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
            {archivedDocCount}
          </span>
        </button>
      </div>

      {/* Folders tree */}
      <div className="space-y-0.5">
        <div className="flex items-center justify-between px-2 pb-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            文件夹
          </span>
          <button
            type="button"
            title="新建顶层文件夹"
            onClick={() => onOpenCreateFolder(null)}
            className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--brand)]"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {folders.length === 0 ? (
          <button
            type="button"
            onClick={() => onOpenCreateFolder(null)}
            className="w-full rounded-lg border border-dashed border-[var(--border-strong)] px-2.5 py-2 text-left text-[11px] text-[var(--text-muted)] hover:border-[var(--brand)] hover:text-[var(--brand)]"
          >
            + 新建第一个文件夹
          </button>
        ) : (
          renderFolderTree(null, 0)
        )}
      </div>

      {/* Tags */}
      <div className="space-y-0.5">
        <div className="flex items-center justify-between px-2 pb-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            标签
          </span>
          <button
            type="button"
            title="管理标签"
            onClick={onOpenTagManager}
            className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--brand)]"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {tags.length === 0 ? (
          <button
            type="button"
            onClick={onOpenTagManager}
            className="w-full rounded-lg border border-dashed border-[var(--border-strong)] px-2.5 py-2 text-left text-[11px] text-[var(--text-muted)] hover:border-[var(--brand)] hover:text-[var(--brand)]"
          >
            + 创建文档标签
          </button>
        ) : (
          tags.map(tag => {
            const style = getTagStyle(tag.color);
            const active = !searchActive && location.kind === 'tag' && location.tagName === tag.name;
            return (
              <div
                key={tag.id}
                className={cn(
                  'group flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors',
                  active
                    ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                )}
              >
                <button
                  type="button"
                  onClick={() => onNavigate({ kind: 'tag', tagName: tag.name })}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <span className={cn('h-2 w-2 shrink-0 rounded-full', style.dotClass)} />
                  <span className="truncate">{tag.name}</span>
                </button>
                <span className="px-1 text-[10px] tabular-nums text-[var(--text-muted)] group-hover:hidden">
                  {tag.docCount}
                </span>
                <div className="hidden items-center gap-0.5 group-hover:flex">
                  <button
                    type="button"
                    title="编辑标签"
                    onClick={onOpenTagManager}
                    className="rounded p-0.5 text-[var(--text-muted)] hover:bg-black/8 dark:hover:bg-white/10"
                  >
                    <Edit3 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title="删除标签"
                    onClick={() => onRequestDeleteTag(tag)}
                    className="rounded p-0.5 text-[var(--text-muted)] hover:bg-rose-500/15 hover:text-rose-500"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
