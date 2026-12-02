import type { KnowledgeDoc, KnowledgeFolder, KnowledgeTag } from '@companion/protocol';
import {
  Archive,
  ArchiveRestore,
  Edit3,
  ExternalLink,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Trash2
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '../../components/ui/context-menu';
import { Skeleton } from '../../components/ui/skeleton';
import { cn, formatShortDate } from '../../lib/utils';
import type { DragPayload, NavLocation } from './ExplorerSidebar';
import { getTagStyle } from './tagStyles';

export type ViewMode = 'details' | 'grid';
export type SortKey = 'name' | 'chunks' | 'updatedAt';

function docTypeLabel(docType: string): string {
  switch (docType.toLowerCase()) {
    case 'wiki':
      return '飞书 Wiki';
    case 'docx':
    case 'doc':
      return '飞书文档';
    case 'markdown':
      return 'Markdown';
    default:
      return docType;
  }
}

interface ExplorerContentProps {
  loading: boolean;
  location: NavLocation;
  searchQuery: string;
  viewMode: ViewMode;
  sortKey: SortKey;
  sortAsc: boolean;
  visibleFolders: KnowledgeFolder[];
  visibleDocs: KnowledgeDoc[];
  recursiveDocCounts: Map<string, number>;
  tagByName: Map<string, KnowledgeTag>;
  selectedDocId: string | null;
  checkedDocIds: Set<string>;
  dropTargetId: string | null;
  folderPathLabel: (id: string | null) => string;
  onToggleSort: (key: SortKey) => void;
  onToggleCheckDoc: (id: string) => void;
  onToggleCheckAll: () => void;
  onOpenFolder: (folderId: string) => void;
  onSelectDoc: (docId: string) => void;
  onEditDoc: (doc: KnowledgeDoc) => void;
  onSelectTag: (tagName: string) => void;
  onDragStart: (item: DragPayload) => void;
  onDragEnd: () => void;
  onDropTargetChange: (id: string | null) => void;
  onDropOnFolder: (folderId: string) => void;
  onOpenCreateFolder: (parentId: string | null) => void;
  onOpenEditFolder: (folder: KnowledgeFolder) => void;
  onRequestDeleteFolder: (folder: KnowledgeFolder) => void;
  onOpenCreateDoc: () => void;
  onToggleArchiveDoc: (doc: KnowledgeDoc) => void;
  onRequestDeleteDoc: (doc: KnowledgeDoc) => void;
}

export function ExplorerContent({
  loading,
  location,
  searchQuery,
  viewMode,
  sortKey,
  sortAsc,
  visibleFolders,
  visibleDocs,
  recursiveDocCounts,
  tagByName,
  selectedDocId,
  checkedDocIds,
  dropTargetId,
  folderPathLabel,
  onToggleSort,
  onToggleCheckDoc,
  onToggleCheckAll,
  onOpenFolder,
  onSelectDoc,
  onEditDoc,
  onSelectTag,
  onDragStart,
  onDragEnd,
  onDropTargetChange,
  onDropOnFolder,
  onOpenCreateFolder,
  onOpenEditFolder,
  onRequestDeleteFolder,
  onOpenCreateDoc,
  onToggleArchiveDoc,
  onRequestDeleteDoc
}: ExplorerContentProps) {
  if (loading && visibleFolders.length === 0 && visibleDocs.length === 0) {
    return (
      <div className="flex-1 p-4 space-y-2.5">
        {Array.from({ length: 8 }).map((_, idx) => (
          <Skeleton key={idx} className="h-9 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (visibleFolders.length === 0 && visibleDocs.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-10 text-center space-y-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-subtle)]">
          <FolderOpen className="h-6 w-6 text-amber-500/80" />
        </div>
        <div className="space-y-1">
          <div className="text-sm font-semibold">
            {searchQuery.trim()
              ? '未找到匹配的文件夹或文档'
              : location.kind === 'archived'
                ? '暂无已归档文档'
                : '当前文件夹为空'}
          </div>
          <p className="max-w-sm text-xs text-[var(--text-muted)]">
            {location.kind === 'archived'
              ? '将不相关的飞书文档归档后，它们会集中存放在这里并自动跳过后续同步。'
              : '你可以点击上方「一键拉取全部文档」，或直接在这里新建文件夹 / Markdown 文档。'}
          </p>
        </div>
        {location.kind !== 'archived' ? (
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <Button
              variant="secondary"
              onClick={() =>
                onOpenCreateFolder(location.kind === 'folder' ? location.folderId : null)
              }
            >
              <FolderPlus className="h-3.5 w-3.5 text-amber-500" />
              新建文件夹
            </Button>
            <Button variant="primary" onClick={onOpenCreateDoc}>
              <FilePlus2 className="h-3.5 w-3.5" />
              新建文档
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  const showFolderSubtitle =
    location.kind === 'all' ||
    location.kind === 'tag' ||
    location.kind === 'archived' ||
    Boolean(searchQuery.trim());

  if (viewMode === 'details') {
    return (
      <div className="flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/95 text-[11px] font-medium text-[var(--text-muted)] backdrop-blur-xs">
            <tr>
              <th className="w-9 py-2.5 pl-3.5 pr-1">
                <input
                  type="checkbox"
                  checked={
                    visibleDocs.length > 0 && visibleDocs.every(d => checkedDocIds.has(d.id))
                  }
                  onChange={onToggleCheckAll}
                  className="h-3.5 w-3.5 rounded accent-[var(--brand)]"
                />
              </th>
              <th className="py-2.5 pr-3">
                <button
                  type="button"
                  onClick={() => onToggleSort('name')}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                >
                  名称{sortKey === 'name' ? (sortAsc ? ' ↑' : ' ↓') : ''}
                </button>
              </th>
              <th className="hidden py-2.5 pr-3 sm:table-cell">标签</th>
              <th className="hidden w-24 py-2.5 pr-3 lg:table-cell">类型</th>
              <th className="hidden w-16 py-2.5 pr-3 xl:table-cell">
                <button
                  type="button"
                  onClick={() => onToggleSort('chunks')}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                >
                  切片{sortKey === 'chunks' ? (sortAsc ? ' ↑' : ' ↓') : ''}
                </button>
              </th>
              <th className="hidden w-24 py-2.5 pr-3 md:table-cell">
                <button
                  type="button"
                  onClick={() => onToggleSort('updatedAt')}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                >
                  更新日期{sortKey === 'updatedAt' ? (sortAsc ? ' ↑' : ' ↓') : ''}
                </button>
              </th>
              <th className="w-32 py-2.5 pr-3.5 text-right">操作</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-[var(--border-subtle)]/70">
            {visibleFolders.map(folder => {
              const totalCount = recursiveDocCounts.get(folder.id) ?? folder.docCount;
              const isDropHover = dropTargetId === folder.id;
              return (
                <ContextMenu key={folder.id}>
                  <ContextMenuTrigger asChild>
                    <tr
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
                      onDoubleClick={() => onOpenFolder(folder.id)}
                      className={cn(
                        'group cursor-pointer select-none transition-colors',
                        isDropHover
                          ? 'bg-[var(--brand-soft)]'
                          : 'hover:bg-[var(--surface-canvas)]'
                      )}
                    >
                      <td className="py-2.5 pl-3.5 pr-1" />
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-2.5">
                          <Folder className="h-4 w-4 shrink-0 fill-amber-400/25 text-amber-500" />
                          <button
                            type="button"
                            onClick={() => onOpenFolder(folder.id)}
                            className="truncate font-medium text-left hover:text-[var(--brand)]"
                          >
                            {folder.name}
                          </button>
                        </div>
                      </td>
                      <td className="hidden py-2.5 pr-3 text-[11px] text-[var(--text-muted)] sm:table-cell">
                        {totalCount} 篇文档
                      </td>
                      <td className="hidden py-2.5 pr-3 text-[11px] text-[var(--text-muted)] lg:table-cell">
                        文件夹
                      </td>
                      <td className="hidden py-2.5 pr-3 text-[11px] text-[var(--text-muted)] xl:table-cell">
                        —
                      </td>
                      <td className="hidden py-2.5 pr-3 text-[11px] tabular-nums text-[var(--text-muted)] md:table-cell">
                        {formatShortDate(folder.updatedAt)}
                      </td>
                      <td className="py-2.5 pr-3.5 text-right">
                        <div className="inline-flex items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
                          <button
                            type="button"
                            title="重命名 / 移动"
                            onClick={e => {
                              e.stopPropagation();
                              onOpenEditFolder(folder);
                            }}
                            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="删除文件夹"
                            onClick={e => {
                              e.stopPropagation();
                              onRequestDeleteFolder(folder);
                            }}
                            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  </ContextMenuTrigger>

                  <ContextMenuContent>
                    <ContextMenuItem onSelect={() => onOpenFolder(folder.id)}>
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
              );
            })}

            {visibleDocs.map(doc => {
              const isSelected = selectedDocId === doc.id;
              const isChecked = checkedDocIds.has(doc.id);
              return (
                <ContextMenu key={doc.id}>
                  <ContextMenuTrigger asChild>
                    <tr
                      draggable
                      onDragStart={() => onDragStart({ kind: 'doc', id: doc.id })}
                      onDragEnd={onDragEnd}
                      onClick={() => onSelectDoc(doc.id)}
                      className={cn(
                        'group cursor-pointer transition-colors',
                        isSelected
                          ? 'bg-[var(--brand-soft)]'
                          : 'hover:bg-[var(--surface-canvas)]'
                      )}
                    >
                      <td
                        className="py-2.5 pl-3.5 pr-1"
                        onClick={e => {
                          e.stopPropagation();
                          onToggleCheckDoc(doc.id);
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => {}}
                          className="h-3.5 w-3.5 rounded accent-[var(--brand)]"
                        />
                      </td>
                      <td className="max-w-[440px] py-2.5 pr-3">
                        <div className="flex items-center gap-2.5">
                          <FileText
                            className={cn(
                              'h-4 w-4 shrink-0',
                              doc.archived
                                ? 'text-amber-500/75'
                                : doc.docType === 'markdown'
                                  ? 'text-emerald-500'
                                  : 'text-sky-500'
                            )}
                          />
                          <div className="min-w-0">
                            <div className="truncate font-medium text-[var(--text-primary)]">
                              {doc.title}
                            </div>
                            {showFolderSubtitle ? (
                              <div className="truncate text-[10px] text-[var(--text-muted)]">
                                {folderPathLabel(doc.folderId)}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td className="hidden py-2.5 pr-3 sm:table-cell">
                        <div className="flex flex-wrap gap-1">
                          {doc.tags.length === 0 ? (
                            <span className="text-[10px] text-[var(--text-muted)]">—</span>
                          ) : (
                            doc.tags.slice(0, 4).map(tagName => {
                              const style = getTagStyle(tagByName.get(tagName)?.color);
                              return (
                                <button
                                  key={tagName}
                                  type="button"
                                  onClick={e => {
                                    e.stopPropagation();
                                    onSelectTag(tagName);
                                  }}
                                  className={cn(
                                    'rounded border px-1.5 py-0.5 text-[10px] font-medium hover:opacity-80',
                                    style.chipClass
                                  )}
                                >
                                  {tagName}
                                </button>
                              );
                            })
                          )}
                          {doc.tags.length > 4 ? (
                            <span className="text-[10px] text-[var(--text-muted)]">
                              +{doc.tags.length - 4}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="hidden py-2.5 pr-3 text-[11px] text-[var(--text-muted)] lg:table-cell">
                        {docTypeLabel(doc.docType)}
                      </td>
                      <td className="hidden py-2.5 pr-3 text-[11px] tabular-nums text-[var(--text-muted)] xl:table-cell">
                        {doc.chunkCount}
                      </td>
                      <td className="hidden py-2.5 pr-3 text-[11px] tabular-nums text-[var(--text-muted)] md:table-cell">
                        {formatShortDate(doc.updatedAt)}
                      </td>
                      <td className="py-2.5 pr-3.5 text-right">
                        <div className="inline-flex items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
                          <button
                            type="button"
                            title="编辑文档"
                            onClick={e => {
                              e.stopPropagation();
                              onEditDoc(doc);
                            }}
                            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand)]"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title={doc.archived ? '取消归档' : '归档（同步自动跳过）'}
                            onClick={e => {
                              e.stopPropagation();
                              onToggleArchiveDoc(doc);
                            }}
                            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-amber-500/15 hover:text-amber-600"
                          >
                            {doc.archived ? (
                              <ArchiveRestore className="h-3.5 w-3.5" />
                            ) : (
                              <Archive className="h-3.5 w-3.5" />
                            )}
                          </button>
                          {doc.url ? (
                            <a
                              href={doc.url}
                              target="_blank"
                              rel="noreferrer"
                              title="在飞书中打开"
                              onClick={e => e.stopPropagation()}
                              className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--brand)]"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          ) : null}
                          <button
                            type="button"
                            title="删除文档"
                            onClick={e => {
                              e.stopPropagation();
                              onRequestDeleteDoc(doc);
                            }}
                            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  </ContextMenuTrigger>

                  <ContextMenuContent>
                    <ContextMenuItem onSelect={() => onSelectDoc(doc.id)}>
                      <FileText className="h-3.5 w-3.5 text-sky-500" />
                      阅读文档
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => onEditDoc(doc)}>
                      <Edit3 className="h-3.5 w-3.5 text-[var(--brand)]" />
                      编辑文档
                    </ContextMenuItem>
                    {doc.url ? (
                      <ContextMenuItem
                        onSelect={() => window.open(doc.url, '_blank', 'noopener,noreferrer')}
                      >
                        <ExternalLink className="h-3.5 w-3.5 text-[var(--brand)]" />
                        在飞书中打开原文档
                      </ContextMenuItem>
                    ) : null}
                    <ContextMenuItem onSelect={() => onToggleArchiveDoc(doc)}>
                      {doc.archived ? (
                        <>
                          <ArchiveRestore className="h-3.5 w-3.5 text-amber-500" />
                          取消归档（恢复检索）
                        </>
                      ) : (
                        <>
                          <Archive className="h-3.5 w-3.5 text-amber-500" />
                          归档文档（同步自动跳过）
                        </>
                      )}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem destructive onSelect={() => onRequestDeleteDoc(doc)}>
                      <Trash2 className="h-3.5 w-3.5" />
                      永久删除文档
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  // GRID ICON VIEW
  return (
    <div className="flex-1 overflow-y-auto p-3.5">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {visibleFolders.map(folder => {
          const totalCount = recursiveDocCounts.get(folder.id) ?? folder.docCount;
          const isDropHover = dropTargetId === folder.id;
          return (
            <ContextMenu key={folder.id}>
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
                  onClick={() => onOpenFolder(folder.id)}
                  className={cn(
                    'group relative flex cursor-pointer flex-col items-center rounded-xl border p-3.5 text-center transition-colors',
                    isDropHover
                      ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 hover:border-[var(--border-strong)] hover:bg-[var(--surface-canvas)]'
                  )}
                >
                  <Folder className="mb-2 h-9 w-9 fill-amber-400/25 text-amber-500" />
                  <div className="line-clamp-2 w-full text-xs font-medium">{folder.name}</div>
                  <div className="mt-1 text-[10px] text-[var(--text-muted)]">{totalCount} 篇</div>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onSelect={() => onOpenFolder(folder.id)}>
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
          );
        })}

        {visibleDocs.map(doc => {
          const isSelected = selectedDocId === doc.id;
          const isChecked = checkedDocIds.has(doc.id);
          return (
            <ContextMenu key={doc.id}>
              <ContextMenuTrigger asChild>
                <div
                  draggable
                  onDragStart={() => onDragStart({ kind: 'doc', id: doc.id })}
                  onDragEnd={onDragEnd}
                  onClick={() => onSelectDoc(doc.id)}
                  className={cn(
                    'group relative flex cursor-pointer flex-col items-center rounded-xl border p-3.5 text-center transition-colors',
                    isSelected
                      ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 hover:border-[var(--border-strong)] hover:bg-[var(--surface-canvas)]'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onClick={e => e.stopPropagation()}
                    onChange={() => onToggleCheckDoc(doc.id)}
                    className={cn(
                      'absolute left-2.5 top-2.5 h-3.5 w-3.5 rounded accent-[var(--brand)]',
                      isChecked ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    )}
                  />
                  <div className="absolute right-2 top-2 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      title="编辑文档"
                      onClick={e => {
                        e.stopPropagation();
                        onEditDoc(doc);
                      }}
                      className="rounded-md bg-[var(--surface-card)]/90 p-1 text-[var(--text-muted)] shadow-xs hover:bg-[var(--brand-soft)] hover:text-[var(--brand)]"
                    >
                      <Edit3 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="删除文档"
                      onClick={e => {
                        e.stopPropagation();
                        onRequestDeleteDoc(doc);
                      }}
                      className="rounded-md bg-[var(--surface-card)]/90 p-1 text-[var(--text-muted)] shadow-xs hover:bg-rose-500/12 hover:text-rose-500"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                  <FileText
                    className={cn(
                      'mb-2 h-9 w-9',
                      doc.archived
                        ? 'text-amber-500/75'
                        : doc.docType === 'markdown'
                          ? 'text-emerald-500'
                          : 'text-sky-500'
                    )}
                  />
                  <div className="line-clamp-2 w-full text-xs font-medium">{doc.title}</div>
                  <div className="mt-1.5 flex flex-wrap justify-center gap-1">
                    {doc.tags.slice(0, 2).map(tagName => {
                      const style = getTagStyle(tagByName.get(tagName)?.color);
                      return (
                        <span
                          key={tagName}
                          className={cn(
                            'rounded border px-1 py-0.5 text-[9px] font-medium',
                            style.chipClass
                          )}
                        >
                          {tagName}
                        </span>
                      );
                    })}
                    {doc.tags.length > 2 ? (
                      <span className="text-[9px] text-[var(--text-muted)]">
                        +{doc.tags.length - 2}
                      </span>
                    ) : null}
                  </div>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onSelect={() => onSelectDoc(doc.id)}>
                  <FileText className="h-3.5 w-3.5 text-sky-500" />
                  阅读文档
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onEditDoc(doc)}>
                  <Edit3 className="h-3.5 w-3.5 text-[var(--brand)]" />
                  编辑文档
                </ContextMenuItem>
                {doc.url ? (
                  <ContextMenuItem
                    onSelect={() => window.open(doc.url, '_blank', 'noopener,noreferrer')}
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-[var(--brand)]" />
                    在飞书中打开原文档
                  </ContextMenuItem>
                ) : null}
                <ContextMenuItem onSelect={() => onToggleArchiveDoc(doc)}>
                  {doc.archived ? (
                    <>
                      <ArchiveRestore className="h-3.5 w-3.5 text-amber-500" />
                      取消归档
                    </>
                  ) : (
                    <>
                      <Archive className="h-3.5 w-3.5 text-amber-500" />
                      归档文档
                    </>
                  )}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem destructive onSelect={() => onRequestDeleteDoc(doc)}>
                  <Trash2 className="h-3.5 w-3.5" />
                  永久删除文档
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
    </div>
  );
}
