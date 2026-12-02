import type { KnowledgeDoc, KnowledgeFolder, KnowledgeTag } from '@companion/protocol';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowUp,
  BookOpen,
  ChevronRight,
  FilePlus2,
  FolderInput,
  FolderPlus,
  HardDrive,
  LayoutGrid,
  List,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { ConfirmDialog } from '../../components/ui/alert-dialog';
import { Button } from '../../components/ui/button';
import {
  useBatchUpdateDocsMutation,
  useCreateFolderMutation,
  useCreateTagMutation,
  useDeleteDocMutation,
  useDeleteFolderMutation,
  useDeleteTagMutation,
  useDocDetailQuery,
  useDocsQuery,
  useFoldersQuery,
  useInitPresetTaxonomyMutation,
  useInvalidateKnowledge,
  useSourcesQuery,
  useTagsQuery,
  useUpdateDocMutation,
  useUpdateFolderMutation,
  useUpdateTagMutation
} from '../../hooks/use-knowledge-queries';
import { cn } from '../../lib/utils';
import { DocEditModal } from './DocEditModal';
import { ExplorerContent, type SortKey, type ViewMode } from './ExplorerContent';
import {
  CreateDocModal,
  FeishuSourcesModal,
  FolderModal,
  SearchTesterModal,
  TagManagerModal
} from './ExplorerModals';
import { ExplorerSidebar, type DragPayload, type NavLocation } from './ExplorerSidebar';
import { FeishuAuthBar } from './FeishuAuthBar';
import { FolderPickerDialog } from './FolderPicker';

type PendingConfirm =
  | { kind: 'folder'; folder: KnowledgeFolder }
  | { kind: 'tag'; tag: KnowledgeTag }
  | { kind: 'doc'; doc: KnowledgeDoc }
  | { kind: 'batchDocs'; docIds: string[] }
  | null;

export function KnowledgeView() {
  const [searchParams, setSearchParams] = useSearchParams();
  const routerLocation = useLocation();
  const navigate = useNavigate();
  const invalidateKnowledge = useInvalidateKnowledge();

  // Cached TanStack Query data
  const { data: folders = [], isLoading: loadingFolders } = useFoldersQuery();
  const { data: tags = [] } = useTagsQuery();
  const { data: docs = [], isLoading: loadingDocs, isFetching } = useDocsQuery();
  const { data: sources = [] } = useSourcesQuery();

  // Mutations (with Optimistic UI & Sonner toasts!)
  const updateDocMut = useUpdateDocMutation();
  const batchUpdateMut = useBatchUpdateDocsMutation();
  const deleteDocMut = useDeleteDocMutation();
  const createFolderMut = useCreateFolderMutation();
  const updateFolderMut = useUpdateFolderMutation();
  const deleteFolderMut = useDeleteFolderMutation();
  const createTagMut = useCreateTagMutation();
  const updateTagMut = useUpdateTagMutation();
  const deleteTagMut = useDeleteTagMutation();
  const initPresetMut = useInitPresetTaxonomyMutation();

  // URL-synced Explorer navigation
  const location: NavLocation = useMemo(() => {
    const view = searchParams.get('view');
    const folderId = searchParams.get('folder');
    const tagName = searchParams.get('tag');
    if (folderId) return { kind: 'folder', folderId };
    if (tagName) return { kind: 'tag', tagName };
    if (view === 'archived') return { kind: 'archived' };
    if (view === 'all') return { kind: 'all' };
    return { kind: 'root' };
  }, [searchParams]);

  const legacyDocParam = searchParams.get('doc');
  useEffect(() => {
    if (legacyDocParam) {
      navigate(`/knowledge/docs/${encodeURIComponent(legacyDocParam)}`, { replace: true });
    }
  }, [legacyDocParam, navigate]);

  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const { data: editingDoc = null, isLoading: loadingEditingDoc } = useDocDetailQuery(editingDocId);

  const [history, setHistory] = useState<NavLocation[]>([]);
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('details');
  const [sortKey, setSortKey] = useState<SortKey>('updatedAt');
  const [sortAsc, setSortAsc] = useState(false);
  const [checkedDocIds, setCheckedDocIds] = useState<Set<string>>(() => new Set());

  // Drag & Drop + Modals + ConfirmDialog
  const [dragItem, setDragItem] = useState<DragPayload | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<PendingConfirm>(null);

  const [folderModal, setFolderModal] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    initialName: string;
    initialParentId: string | null;
    editingFolderId?: string | null;
  }>({ open: false, mode: 'create', initialName: '', initialParentId: null });
  const [tagModalOpen, setTagModalOpen] = useState(false);
  const [createDocOpen, setCreateDocOpen] = useState(false);
  const [sourcesModalOpen, setSourcesModalOpen] = useState(false);
  const [searchTesterOpen, setSearchTesterOpen] = useState(false);
  const [batchMovePickerOpen, setBatchMovePickerOpen] = useState(false);

  const handleQuickCreateFolder = useCallback(
    async (data: { name: string; parentId: string | null }) => {
      const created = await createFolderMut.mutateAsync(data);
      if (data.parentId) {
        setExpandedFolderIds(prev => new Set(prev).add(data.parentId!));
      }
      await invalidateKnowledge();
      return created;
    },
    [createFolderMut, invalidateKnowledge]
  );

  // Derived maps
  const folderById = useMemo(() => new Map(folders.map(f => [f.id, f])), [folders]);
  const tagByName = useMemo(() => new Map(tags.map(t => [t.name, t])), [tags]);
  const activeDocs = useMemo(() => docs.filter(d => !d.archived), [docs]);
  const archivedDocs = useMemo(() => docs.filter(d => d.archived), [docs]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, KnowledgeFolder[]>();
    for (const f of folders) {
      const key = f.parentId ?? null;
      const arr = map.get(key) ?? [];
      arr.push(f);
      map.set(key, arr);
    }
    return map;
  }, [folders]);

  const recursiveDocCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const compute = (folderId: string): number => {
      if (counts.has(folderId)) return counts.get(folderId)!;
      const direct = folderById.get(folderId)?.docCount ?? 0;
      const children = childrenByParent.get(folderId) ?? [];
      const total = direct + children.reduce((acc, c) => acc + compute(c.id), 0);
      counts.set(folderId, total);
      return total;
    };
    for (const f of folders) compute(f.id);
    return counts;
  }, [folders, folderById, childrenByParent]);

  const rootUncategorizedCount = useMemo(
    () => activeDocs.filter(d => !d.folderId).length,
    [activeDocs]
  );

  const getFolderBreadcrumb = useCallback(
    (folderId: string | null): KnowledgeFolder[] => {
      const chain: KnowledgeFolder[] = [];
      let cur = folderId;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const f = folderById.get(cur);
        if (!f) break;
        chain.unshift(f);
        cur = f.parentId;
      }
      return chain;
    },
    [folderById]
  );

  const folderPathLabel = useCallback(
    (folderId: string | null): string => {
      if (!folderId) return '根目录';
      const chain = getFolderBreadcrumb(folderId);
      return chain.length > 0 ? chain.map(f => f.name).join(' / ') : '根目录';
    },
    [getFolderBreadcrumb]
  );

  const applyLocationToUrl = useCallback(
    (next: NavLocation) => {
      const params = new URLSearchParams();
      if (next.kind === 'folder') params.set('folder', next.folderId);
      else if (next.kind === 'tag') params.set('tag', next.tagName);
      else if (next.kind === 'archived') params.set('view', 'archived');
      else if (next.kind === 'all') params.set('view', 'all');
      setSearchParams(params);
    },
    [setSearchParams]
  );

  const navigateTo = useCallback(
    (next: NavLocation) => {
      setSearchQuery('');
      setHistory(prev => [...prev.slice(-20), location]);
      setCheckedDocIds(new Set());
      if (next.kind === 'folder') {
        const chain = getFolderBreadcrumb(next.folderId);
        setExpandedFolderIds(prev => {
          const copy = new Set(prev);
          for (const f of chain) copy.add(f.id);
          return copy;
        });
      }
      applyLocationToUrl(next);
    },
    [location, getFolderBreadcrumb, applyLocationToUrl]
  );

  const openDocReader = useCallback(
    (docId: string) => {
      navigate(`/knowledge/docs/${encodeURIComponent(docId)}`, {
        state: { from: `${routerLocation.pathname}${routerLocation.search}` }
      });
    },
    [navigate, routerLocation.pathname, routerLocation.search]
  );

  function handleBack() {
    if (history.length === 0) return;
    const prev = history[history.length - 1]!;
    setHistory(h => h.slice(0, -1));
    setCheckedDocIds(new Set());
    applyLocationToUrl(prev);
  }

  function handleUp() {
    if (location.kind === 'folder') {
      const cur = folderById.get(location.folderId);
      navigateTo(cur?.parentId ? { kind: 'folder', folderId: cur.parentId } : { kind: 'root' });
    } else if (location.kind === 'tag' || location.kind === 'archived') {
      navigateTo({ kind: 'all' });
    }
  }

  const { visibleFolders, visibleDocs } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const pool = location.kind === 'archived' ? archivedDocs : activeDocs;
      return {
        visibleFolders:
          location.kind === 'archived'
            ? []
            : folders.filter(f => f.name.toLowerCase().includes(q)),
        visibleDocs: pool.filter(
          d =>
            d.title.toLowerCase().includes(q) ||
            d.summary.toLowerCase().includes(q) ||
            d.tags.some(t => t.toLowerCase().includes(q))
        )
      };
    }

    let curFolders: KnowledgeFolder[] = [];
    let curDocs: KnowledgeDoc[] = [];

    if (location.kind === 'root') {
      curFolders = childrenByParent.get(null) ?? [];
      curDocs = activeDocs.filter(d => !d.folderId);
    } else if (location.kind === 'folder') {
      curFolders = childrenByParent.get(location.folderId) ?? [];
      curDocs = activeDocs.filter(d => d.folderId === location.folderId);
    } else if (location.kind === 'all') {
      curDocs = [...activeDocs];
    } else if (location.kind === 'tag') {
      curDocs = activeDocs.filter(d => d.tags.includes(location.tagName));
    } else if (location.kind === 'archived') {
      curDocs = [...archivedDocs];
    }

    const sortedFolders = [...curFolders].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN')
    );

    const sortedDocs = [...curDocs].sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'name') cmp = a.title.localeCompare(b.title, 'zh-CN');
      else if (sortKey === 'chunks') cmp = a.chunkCount - b.chunkCount;
      else cmp = Date.parse(a.updatedAt) - Date.parse(b.updatedAt);
      return sortAsc ? cmp : -cmp;
    });

    return { visibleFolders: sortedFolders, visibleDocs: sortedDocs };
  }, [searchQuery, location, folders, activeDocs, archivedDocs, childrenByParent, sortKey, sortAsc]);

  async function handleDropOnFolder(targetFolderId: string | null) {
    setDropTargetId(null);
    if (!dragItem) return;
    const payload = dragItem;
    setDragItem(null);

    if (payload.kind === 'doc') {
      const doc = docs.find(d => d.id === payload.id);
      if (!doc || doc.folderId === targetFolderId) return;
      await updateDocMut.mutateAsync({ id: payload.id, patch: { folderId: targetFolderId } });
    } else if (payload.kind === 'folder') {
      if (payload.id === targetFolderId) return;
      const folder = folderById.get(payload.id);
      if (!folder || folder.parentId === targetFolderId) return;
      await updateFolderMut.mutateAsync({ id: payload.id, patch: { parentId: targetFolderId } });
      if (targetFolderId) {
        setExpandedFolderIds(prev => new Set(prev).add(targetFolderId));
      }
    }
  }

  async function handleConfirmAction() {
    if (!confirmState) return;
    const action = confirmState;
    setConfirmState(null);

    if (action.kind === 'folder') {
      await deleteFolderMut.mutateAsync(action.folder.id);
      if (location.kind === 'folder' && location.folderId === action.folder.id) {
        applyLocationToUrl(
          action.folder.parentId
            ? { kind: 'folder', folderId: action.folder.parentId }
            : { kind: 'root' }
        );
      }
    } else if (action.kind === 'tag') {
      await deleteTagMut.mutateAsync(action.tag.id);
      if (location.kind === 'tag' && location.tagName === action.tag.name) {
        applyLocationToUrl({ kind: 'all' });
      }
    } else if (action.kind === 'doc') {
      await deleteDocMut.mutateAsync(action.doc.id);
      if (editingDocId === action.doc.id) setEditingDocId(null);
    } else if (action.kind === 'batchDocs') {
      for (const id of action.docIds) {
        await deleteDocMut.mutateAsync(id);
      }
      if (editingDocId && action.docIds.includes(editingDocId)) setEditingDocId(null);
      setCheckedDocIds(new Set());
    }
  }

  const activeFolderId = location.kind === 'folder' ? location.folderId : null;
  const breadcrumbs = activeFolderId ? getFolderBreadcrumb(activeFolderId) : [];

  return (
    <div className="space-y-3">
      {/* Compact Feishu QR Auth & Auto-Sync Bar */}
      <FeishuAuthBar />

      {/* ==================== WINDOWS FILE EXPLORER WORKSPACE ==================== */}
      <div className="flex h-[calc(100vh-13.25rem)] min-h-[540px] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-sm)]">
        {/* 1. Command Ribbon */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="primary"
              size="xs"
              onClick={() =>
                setFolderModal({
                  open: true,
                  mode: 'create',
                  initialName: '',
                  initialParentId: activeFolderId
                })
              }
            >
              <FolderPlus className="h-3.5 w-3.5" />
              新建文件夹
            </Button>

            <Button variant="secondary" size="xs" onClick={() => setCreateDocOpen(true)}>
              <FilePlus2 className="h-3.5 w-3.5 text-emerald-500" />
              新建文档
            </Button>

            <div className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />

            <Button variant="secondary" size="xs" onClick={() => setTagModalOpen(true)}>
              <Tag className="h-3.5 w-3.5 text-[var(--brand)]" />
              管理标签 ({tags.length})
            </Button>

            <Button variant="secondary" size="xs" onClick={() => setSourcesModalOpen(true)}>
              <BookOpen className="h-3.5 w-3.5 text-sky-500" />
              飞书数据源 / 群 ({sources.length})
            </Button>

            <Button variant="secondary" size="xs" onClick={() => setSearchTesterOpen(true)}>
              <Search className="h-3.5 w-3.5 text-violet-500" />
              检索测试
            </Button>

            <Button
              variant="ghost"
              size="xs"
              disabled={initPresetMut.isPending}
              onClick={() => void initPresetMut.mutateAsync()}
              title="补全「绘唐 / 漫像工坊」推荐文件夹树与标签"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-500" />
              推荐分类
            </Button>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] p-0.5">
              <button
                type="button"
                title="详细信息列表视图"
                onClick={() => setViewMode('details')}
                className={cn(
                  'rounded-md p-1 transition-colors',
                  viewMode === 'details'
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="图标网格视图"
                onClick={() => setViewMode('grid')}
                className={cn(
                  'rounded-md p-1 transition-colors',
                  viewMode === 'grid'
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* 2. Explorer Address & Search Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2 text-xs">
          <div className="flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon"
              disabled={history.length === 0}
              onClick={handleBack}
              title="后退"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              disabled={location.kind === 'root' || location.kind === 'all'}
              onClick={handleUp}
              title="向上一级"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => void invalidateKnowledge()}
              title="刷新"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} />
            </Button>
          </div>

          <div className="flex min-w-[200px] flex-1 items-center gap-1 overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1">
            <button
              type="button"
              onClick={() => navigateTo({ kind: 'root' })}
              className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-[var(--surface-hover)]"
            >
              <HardDrive className="h-3.5 w-3.5 text-[var(--brand)]" />
              <span className="font-medium">绘唐知识库</span>
            </button>

            {searchQuery.trim() ? (
              <>
                <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span className="text-[var(--brand)]">搜索：“{searchQuery.trim()}”</span>
              </>
            ) : location.kind === 'all' ? (
              <>
                <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span>全部生效文档</span>
              </>
            ) : location.kind === 'archived' ? (
              <>
                <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
                  <Archive className="h-3 w-3" />
                  已归档（自动跳过）
                </span>
              </>
            ) : location.kind === 'tag' ? (
              <>
                <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span className="inline-flex items-center gap-1">
                  <Tag className="h-3 w-3 text-[var(--brand)]" />
                  {location.tagName}
                </span>
              </>
            ) : (
              breadcrumbs.map(folder => (
                <div key={folder.id} className="flex shrink-0 items-center gap-1">
                  <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                  <button
                    type="button"
                    onClick={() => navigateTo({ kind: 'folder', folderId: folder.id })}
                    className="rounded px-1 py-0.5 hover:bg-[var(--surface-hover)]"
                  >
                    {folder.name}
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="筛选文档名、摘要或标签…"
              className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] pl-8 pr-7 text-xs focus:border-[var(--brand)] focus:outline-none"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        </div>

        {/* Batch Action Bar */}
        {checkedDocIds.size > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--brand-border)] bg-[var(--brand-soft)] px-3.5 py-1.5 text-xs">
            <div className="flex items-center gap-2 font-medium text-[var(--brand)]">
              <span>已选中 {checkedDocIds.size} 篇文档</span>
              <button
                type="button"
                onClick={() => setCheckedDocIds(new Set())}
                className="text-[11px] underline opacity-80 hover:opacity-100"
              >
                取消选择
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => setBatchMovePickerOpen(true)}
              >
                <FolderInput className="h-3.5 w-3.5 text-amber-500" />
                移动到文件夹…
              </Button>

              {tags.length > 0 ? (
                <select
                  defaultValue=""
                  onChange={e => {
                    const val = e.target.value;
                    if (!val) return;
                    void batchUpdateMut
                      .mutateAsync({ docIds: [...checkedDocIds], addTags: [val] })
                      .then(() => setCheckedDocIds(new Set()));
                    e.target.value = '';
                  }}
                  className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 text-[11px]"
                >
                  <option value="">批量打标签…</option>
                  {tags.map(t => (
                    <option key={t.id} value={t.name}>
                      + {t.name}
                    </option>
                  ))}
                </select>
              ) : null}

              <Button
                variant="amber-soft"
                size="xs"
                onClick={() =>
                  void batchUpdateMut
                    .mutateAsync({
                      docIds: [...checkedDocIds],
                      archived: location.kind !== 'archived'
                    })
                    .then(() => setCheckedDocIds(new Set()))
                }
              >
                {location.kind === 'archived' ? (
                  <>
                    <ArchiveRestore className="h-3 w-3" />
                    批量恢复
                  </>
                ) : (
                  <>
                    <Archive className="h-3 w-3" />
                    批量归档
                  </>
                )}
              </Button>

              <Button
                variant="danger"
                size="xs"
                onClick={() =>
                  setConfirmState({ kind: 'batchDocs', docIds: [...checkedDocIds] })
                }
              >
                <Trash2 className="h-3 w-3" />
                批量删除
              </Button>
            </div>
          </div>
        ) : null}

        {/* 3. Main 2-Pane Explorer Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <ExplorerSidebar
            location={location}
            searchActive={Boolean(searchQuery.trim())}
            folders={folders}
            tags={tags}
            childrenByParent={childrenByParent}
            recursiveDocCounts={recursiveDocCounts}
            activeDocCount={activeDocs.length}
            rootUncategorizedCount={rootUncategorizedCount}
            archivedDocCount={archivedDocs.length}
            expandedFolderIds={expandedFolderIds}
            dragItem={dragItem}
            dropTargetId={dropTargetId}
            onNavigate={navigateTo}
            onToggleExpand={id =>
              setExpandedFolderIds(prev => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
            onDragStart={setDragItem}
            onDragEnd={() => {
              setDragItem(null);
              setDropTargetId(null);
            }}
            onDropTargetChange={setDropTargetId}
            onDropOnFolder={folderId => void handleDropOnFolder(folderId)}
            onDropOnArchive={docId => {
              setDragItem(null);
              void updateDocMut.mutateAsync({ id: docId, patch: { archived: true } });
            }}
            onOpenCreateFolder={parentId =>
              setFolderModal({
                open: true,
                mode: 'create',
                initialName: '',
                initialParentId: parentId
              })
            }
            onOpenEditFolder={folder =>
              setFolderModal({
                open: true,
                mode: 'edit',
                initialName: folder.name,
                initialParentId: folder.parentId,
                editingFolderId: folder.id
              })
            }
            onRequestDeleteFolder={folder => setConfirmState({ kind: 'folder', folder })}
            onOpenTagManager={() => setTagModalOpen(true)}
            onRequestDeleteTag={tag => setConfirmState({ kind: 'tag', tag })}
          />

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {location.kind === 'archived' ? (
              <div className="flex items-center gap-2 border-b border-amber-500/20 bg-amber-500/8 px-3.5 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                <Archive className="h-3.5 w-3.5 shrink-0" />
                <span>
                  已归档文档不会参与 AI 陪跑检索，后续飞书同步也会自动跳过。随时可右键或点击「恢复」。
                </span>
              </div>
            ) : null}

            <ExplorerContent
              loading={loadingFolders || loadingDocs}
              location={location}
              searchQuery={searchQuery}
              viewMode={viewMode}
              sortKey={sortKey}
              sortAsc={sortAsc}
              visibleFolders={visibleFolders}
              visibleDocs={visibleDocs}
              recursiveDocCounts={recursiveDocCounts}
              tagByName={tagByName}
              selectedDocId={editingDocId}
              checkedDocIds={checkedDocIds}
              dropTargetId={dropTargetId}
              folderPathLabel={folderPathLabel}
              onToggleSort={key => {
                if (sortKey === key) setSortAsc(a => !a);
                else {
                  setSortKey(key);
                  setSortAsc(key === 'name');
                }
              }}
              onToggleCheckDoc={id =>
                setCheckedDocIds(prev => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                })
              }
              onToggleCheckAll={() => {
                if (visibleDocs.length === 0) return;
                const allChecked = visibleDocs.every(d => checkedDocIds.has(d.id));
                setCheckedDocIds(allChecked ? new Set() : new Set(visibleDocs.map(d => d.id)));
              }}
              onOpenFolder={folderId => navigateTo({ kind: 'folder', folderId })}
              onSelectDoc={docId => openDocReader(docId)}
              onEditDoc={doc => setEditingDocId(doc.id)}
              onSelectTag={tagName => navigateTo({ kind: 'tag', tagName })}
              onDragStart={setDragItem}
              onDragEnd={() => {
                setDragItem(null);
                setDropTargetId(null);
              }}
              onDropTargetChange={setDropTargetId}
              onDropOnFolder={folderId => void handleDropOnFolder(folderId)}
              onOpenCreateFolder={parentId =>
                setFolderModal({
                  open: true,
                  mode: 'create',
                  initialName: '',
                  initialParentId: parentId
                })
              }
              onOpenEditFolder={folder =>
                setFolderModal({
                  open: true,
                  mode: 'edit',
                  initialName: folder.name,
                  initialParentId: folder.parentId,
                  editingFolderId: folder.id
                })
              }
              onRequestDeleteFolder={folder => setConfirmState({ kind: 'folder', folder })}
              onOpenCreateDoc={() => setCreateDocOpen(true)}
              onToggleArchiveDoc={doc =>
                void updateDocMut.mutateAsync({ id: doc.id, patch: { archived: !doc.archived } })
              }
              onRequestDeleteDoc={doc => setConfirmState({ kind: 'doc', doc })}
            />
          </div>
        </div>

        {/* 4. Status Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-3.5 py-1.5 text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3 tabular-nums">
            <span>
              {visibleFolders.length + visibleDocs.length} 个项目（{visibleFolders.length} 个文件夹，
              {visibleDocs.length} 篇文档）
            </span>
            {checkedDocIds.size > 0 ? <span>· 已选 {checkedDocIds.size} 篇</span> : null}
          </div>
          <span className="hidden sm:inline">
            支持拖拽文档到左侧目录或「已归档」 · 右键菜单 · ⌘K 快速搜全文
          </span>
        </div>
      </div>

      {/* Radix Dialog Modals */}
      <FolderModal
        open={folderModal.open}
        mode={folderModal.mode}
        initialName={folderModal.initialName}
        initialParentId={folderModal.initialParentId}
        editingFolderId={folderModal.editingFolderId}
        folders={folders}
        folderPathLabel={folderPathLabel}
        onClose={() => setFolderModal(prev => ({ ...prev, open: false }))}
        onSubmit={async data => {
          if (folderModal.mode === 'create') {
            await createFolderMut.mutateAsync(data);
            if (data.parentId) {
              setExpandedFolderIds(prev => new Set(prev).add(data.parentId!));
            }
          } else if (folderModal.editingFolderId) {
            await updateFolderMut.mutateAsync({ id: folderModal.editingFolderId, patch: data });
          }
        }}
      />

      <TagManagerModal
        open={tagModalOpen}
        tags={tags}
        onClose={() => setTagModalOpen(false)}
        onCreateTag={async (name, color) => {
          await createTagMut.mutateAsync({ name, color });
        }}
        onUpdateTag={async (id, patch) => {
          const prev = tags.find(t => t.id === id);
          const updated = await updateTagMut.mutateAsync({ id, patch });
          if (prev && patch.name && location.kind === 'tag' && location.tagName === prev.name) {
            applyLocationToUrl({ kind: 'tag', tagName: updated.name });
          }
        }}
        onDeleteTag={tag => setConfirmState({ kind: 'tag', tag })}
      />

      <CreateDocModal
        open={createDocOpen}
        defaultFolderId={activeFolderId}
        folders={folders}
        tags={tags}
        folderPathLabel={folderPathLabel}
        onClose={() => setCreateDocOpen(false)}
        onCreated={async () => {
          await invalidateKnowledge();
        }}
        onCreateFolder={handleQuickCreateFolder}
      />

      <FeishuSourcesModal
        open={sourcesModalOpen}
        sources={sources}
        folders={folders}
        tags={tags}
        folderPathLabel={folderPathLabel}
        onClose={() => setSourcesModalOpen(false)}
        onChanged={async () => {
          await invalidateKnowledge();
        }}
        onCreateFolder={handleQuickCreateFolder}
      />

      <SearchTesterModal
        open={searchTesterOpen}
        tags={tags}
        onClose={() => setSearchTesterOpen(false)}
      />

      <DocEditModal
        open={Boolean(editingDocId)}
        doc={editingDoc}
        loadingDoc={loadingEditingDoc}
        folders={folders}
        tags={tags}
        folderPathLabel={folderPathLabel}
        onClose={() => setEditingDocId(null)}
        onUpdateDoc={async (id, patch) => {
          await updateDocMut.mutateAsync({ id, patch });
        }}
        onCreateFolder={handleQuickCreateFolder}
        onRequestDeleteDoc={doc => setConfirmState({ kind: 'doc', doc })}
      />

      <FolderPickerDialog
        open={batchMovePickerOpen}
        value={activeFolderId}
        folders={folders}
        title={`移动 ${checkedDocIds.size} 篇文档到文件夹`}
        confirmLabel="移动到此处"
        onClose={() => setBatchMovePickerOpen(false)}
        onConfirm={async targetFolderId => {
          await batchUpdateMut.mutateAsync({
            docIds: [...checkedDocIds],
            folderId: targetFolderId
          });
          setCheckedDocIds(new Set());
        }}
        onCreateFolder={handleQuickCreateFolder}
      />

      {/* Accessible ConfirmDialog (ZERO window.confirm!) */}
      <ConfirmDialog
        open={Boolean(confirmState)}
        onOpenChange={open => {
          if (!open) setConfirmState(null);
        }}
        destructive
        title={
          confirmState?.kind === 'folder'
            ? `删除文件夹「${confirmState.folder.name}」？`
            : confirmState?.kind === 'tag'
              ? `删除标签「${confirmState.tag.name}」？`
              : confirmState?.kind === 'batchDocs'
                ? `永久删除选中的 ${confirmState.docIds.length} 篇文档？`
                : `永久删除文档「${confirmState?.doc.title ?? ''}」？`
        }
        description={
          confirmState?.kind === 'folder'
            ? '文件夹内的文档不会被删除，将自动安全移回上级目录。'
            : confirmState?.kind === 'tag'
              ? '所有已打该标签的文档会移除此标签，但文档本身不受影响。'
              : '删除后不可恢复；如果只是不想让 AI 检索或跳过后续同步，建议使用「归档」。'
        }
        confirmLabel="确认删除"
        onConfirm={handleConfirmAction}
      />
    </div>
  );
}
