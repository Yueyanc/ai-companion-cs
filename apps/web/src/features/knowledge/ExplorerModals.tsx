import type {
  KnowledgeChunkHit,
  KnowledgeFolder,
  KnowledgeSource,
  KnowledgeSourceType,
  KnowledgeTag,
  KnowledgeTagColor,
  QaHit
} from '@companion/protocol';
import {
  BookOpen,
  Check,
  Edit3,
  FilePlus2,
  FolderPlus,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog';
import { getTagStyle, TAG_COLOR_OPTIONS } from './tagStyles';

/* ==================== 1. FOLDER CREATE / EDIT MODAL ==================== */

export function FolderModal({
  open,
  mode,
  initialName,
  initialParentId,
  editingFolderId,
  folders,
  folderPathLabel,
  onClose,
  onSubmit
}: {
  open: boolean;
  mode: 'create' | 'edit';
  initialName: string;
  initialParentId: string | null;
  editingFolderId?: string | null;
  folders: KnowledgeFolder[];
  folderPathLabel: (id: string | null) => string;
  onClose: () => void;
  onSubmit: (data: { name: string; parentId: string | null }) => Promise<void>;
}) {
  const [name, setName] = useState(initialName);
  const [parentId, setParentId] = useState<string>(initialParentId ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setName(initialName);
      setParentId(initialParentId ?? '');
    }
  }, [open, initialName, initialParentId]);

  const blockedIds = new Set<string>();
  if (mode === 'edit' && editingFolderId) {
    blockedIds.add(editingFolderId);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of folders) {
        if (f.parentId && blockedIds.has(f.parentId) && !blockedIds.has(f.id)) {
          blockedIds.add(f.id);
          grew = true;
        }
      }
    }
  }

  async function handleSave() {
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSubmit({ name: name.trim(), parentId: parentId || null });
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-md space-y-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderPlus className="h-4 w-4 text-amber-500" />
            {mode === 'create' ? '新建文件夹' : '编辑 / 移动文件夹'}
          </DialogTitle>
          <DialogDescription>
            支持多级子文件夹嵌套，可随时拖拽调整目录层级
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              文件夹名称
            </label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') void handleSave();
              }}
              placeholder="例如：03-短剧与网盘拉新项目"
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 focus:border-[var(--brand)] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              上级目录
            </label>
            <select
              value={parentId}
              onChange={e => setParentId(e.target.value)}
              className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 focus:border-[var(--brand)] focus:outline-none"
            >
              <option value="">根目录（顶层文件夹）</option>
              {folders
                .filter(f => !blockedIds.has(f.id))
                .map(f => (
                  <option key={f.id} value={f.id}>
                    {folderPathLabel(f.id)}
                  </option>
                ))}
            </select>
          </div>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={saving || !name.trim()} onClick={() => void handleSave()}>
            {saving ? '保存中…' : '确认保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== 2. TAG MANAGER MODAL ==================== */

export function TagManagerModal({
  open,
  tags,
  onClose,
  onCreateTag,
  onUpdateTag,
  onDeleteTag
}: {
  open: boolean;
  tags: KnowledgeTag[];
  onClose: () => void;
  onCreateTag: (name: string, color: KnowledgeTagColor) => Promise<void>;
  onUpdateTag: (id: string, patch: { name?: string; color?: KnowledgeTagColor }) => Promise<void>;
  onDeleteTag: (tag: KnowledgeTag) => void;
}) {
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<KnowledgeTagColor>('indigo');
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState<KnowledgeTagColor>('indigo');
  const [savingId, setSavingId] = useState<string | null>(null);

  async function handleCreate() {
    if (!newName.trim()) return;
    setCreating(true);
    try {
      await onCreateTag(newName.trim(), newColor);
      setNewName('');
    } finally {
      setCreating(false);
    }
  }

  async function handleSaveEdit(id: string) {
    if (!editName.trim()) return;
    setSavingId(id);
    try {
      await onUpdateTag(id, { name: editName.trim(), color: editColor });
      setEditingId(null);
    } finally {
      setSavingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-lg space-y-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Tag className="h-4 w-4 text-[var(--brand)]" />
            管理文档标签
          </DialogTitle>
          <DialogDescription>
            支持新增、改名、换色或删除标签；改名会自动同步更新所有已打该标签的文档
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 space-y-2.5">
          <div className="flex gap-2">
            <input
              type="text"
              value={newName}
              onChange={e => setNewName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') void handleCreate();
              }}
              placeholder="输入新标签名（如：TikTok、网盘拉新、合规红线）"
              className="h-8 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-xs focus:border-[var(--brand)] focus:outline-none"
            />
            <Button
              variant="primary"
              size="sm"
              disabled={creating || !newName.trim()}
              onClick={() => void handleCreate()}
            >
              <Plus className="h-3.5 w-3.5" />
              新增标签
            </Button>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
            <span>颜色：</span>
            {TAG_COLOR_OPTIONS.map(opt => (
              <button
                key={opt.value}
                type="button"
                title={opt.label}
                onClick={() => setNewColor(opt.value)}
                className={`h-5 w-5 rounded-full transition-transform ${opt.dotClass} ${
                  newColor === opt.value
                    ? 'scale-110 ring-2 ring-[var(--brand)] ring-offset-2 ring-offset-[var(--surface-canvas)]'
                    : 'opacity-70 hover:opacity-100'
                }`}
              />
            ))}
          </div>
        </div>

        <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {tags.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              还没有标签，可以在上方新增
            </div>
          ) : (
            tags.map(tag => {
              const style = getTagStyle(tag.color);
              const isEditing = editingId === tag.id;
              return (
                <div
                  key={tag.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 text-xs"
                >
                  {isEditing ? (
                    <div className="flex flex-1 flex-wrap items-center gap-2">
                      <input
                        type="text"
                        autoFocus
                        value={editName}
                        onChange={e => setEditName(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') void handleSaveEdit(tag.id);
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        className="h-7 flex-1 min-w-[120px] rounded-md border border-[var(--brand)] bg-[var(--surface-card)] px-2 text-xs focus:outline-none"
                      />
                      <div className="flex items-center gap-1">
                        {TAG_COLOR_OPTIONS.map(opt => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setEditColor(opt.value)}
                            className={`h-4 w-4 rounded-full ${opt.dotClass} ${
                              editColor === opt.value
                                ? 'ring-2 ring-[var(--brand)] ring-offset-1'
                                : 'opacity-60'
                            }`}
                          />
                        ))}
                      </div>
                      <Button
                        variant="primary"
                        size="icon"
                        disabled={savingId === tag.id}
                        onClick={() => void handleSaveEdit(tag.id)}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => setEditingId(null)}>
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${style.chipClass}`}
                        >
                          <span className={`h-2 w-2 rounded-full ${style.dotClass}`} />
                          {tag.name}
                        </span>
                        <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                          {tag.docCount} 篇
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          title="编辑标签"
                          onClick={() => {
                            setEditingId(tag.id);
                            setEditName(tag.name);
                            setEditColor(tag.color);
                          }}
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          title="删除标签"
                          className="hover:text-rose-500"
                          onClick={() => onDeleteTag(tag)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== 3. CREATE MARKDOWN DOC MODAL ==================== */

export function CreateDocModal({
  open,
  defaultFolderId,
  folders,
  tags,
  folderPathLabel,
  onClose,
  onCreated
}: {
  open: boolean;
  defaultFolderId: string | null;
  folders: KnowledgeFolder[];
  tags: KnowledgeTag[];
  folderPathLabel: (id: string | null) => string;
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [folderId, setFolderId] = useState(defaultFolderId ?? '');
  const [selectedTags, setSelectedTags] = useState<string[]>(['通用']);
  const [customTag, setCustomTag] = useState('');
  const [contentMarkdown, setContentMarkdown] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setTitle('');
      setFolderId(defaultFolderId ?? '');
      setSelectedTags(['通用']);
      setCustomTag('');
      setContentMarkdown('');
    }
  }, [open, defaultFolderId]);

  function toggleTag(name: string) {
    setSelectedTags(prev =>
      prev.includes(name) ? prev.filter(t => t !== name) : [...prev, name]
    );
  }

  function addCustomTag() {
    const clean = customTag.trim();
    if (!clean) return;
    if (!selectedTags.includes(clean)) setSelectedTags(prev => [...prev, clean]);
    setCustomTag('');
  }

  async function handleSave() {
    if (!title.trim() || !contentMarkdown.trim()) return;
    setSaving(true);
    try {
      await companionApi.createManualDoc({
        title: title.trim(),
        contentMarkdown: contentMarkdown.trim(),
        folderId: folderId || null,
        tags: selectedTags,
        scopeTag: selectedTags[0] || 'general',
        url: ''
      });
      await onCreated();
      toast.success(`已创建文档「${title.trim()}」并建立向量索引`);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建文档失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-xl space-y-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FilePlus2 className="h-4 w-4 text-emerald-500" />
            新建 Markdown 文档
          </DialogTitle>
          <DialogDescription>
            系统会自动按 Markdown 标题层级切片并写入 pgvector 混合索引
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                文档标题
              </label>
              <input
                type="text"
                autoFocus
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="例如：项目报备与回填避坑指南"
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 focus:border-[var(--brand)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                保存到文件夹
              </label>
              <select
                value={folderId}
                onChange={e => setFolderId(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 focus:border-[var(--brand)] focus:outline-none"
              >
                <option value="">根目录（顶层）</option>
                {folders.map(f => (
                  <option key={f.id} value={f.id}>
                    {folderPathLabel(f.id)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
              文档标签（可多选）
            </label>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
              {tags.map(t => {
                const active = selectedTags.includes(t.name);
                const style = getTagStyle(t.color);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggleTag(t.name)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-opacity ${
                      active
                        ? style.chipClass
                        : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-muted)] opacity-75 hover:opacity-100'
                    }`}
                  >
                    {active ? '✓ ' : '+ '}
                    {t.name}
                  </button>
                );
              })}
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={customTag}
                onChange={e => setCustomTag(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addCustomTag();
                  }
                }}
                placeholder="输入新标签名按 Enter 添加…"
                className="h-8 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs focus:border-[var(--brand)] focus:outline-none"
              />
              <Button variant="secondary" size="sm" onClick={addCustomTag}>
                添加
              </Button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              正文内容（Markdown）
            </label>
            <textarea
              rows={7}
              value={contentMarkdown}
              onChange={e => setContentMarkdown(e.target.value)}
              placeholder={'# 报备步骤\n1. 在绘唐/漫像工坊小程序选择目标项目...\n\n## 回填注意事项\n发完视频后务必及时回填作品链接，避免漏算人头。'}
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-2.5 font-mono text-xs focus:border-[var(--brand)] focus:outline-none"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="emerald"
            disabled={saving || !title.trim() || !contentMarkdown.trim()}
            onClick={() => void handleSave()}
          >
            {saving ? '向量化入库中…' : '创建并建立索引'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== 4. FEISHU SOURCES & CHAT DISTILLER MODAL ==================== */

export function FeishuSourcesModal({
  open,
  sources,
  folders,
  tags,
  folderPathLabel,
  onClose,
  onChanged
}: {
  open: boolean;
  sources: KnowledgeSource[];
  folders: KnowledgeFolder[];
  tags: KnowledgeTag[];
  folderPathLabel: (id: string | null) => string;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [srcName, setSrcName] = useState('');
  const [srcType, setSrcType] = useState<KnowledgeSourceType>('feishu_chat');
  const [srcRef, setSrcRef] = useState('');
  const [folderId, setFolderId] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [syncingId, setSyncingId] = useState<string | null>(null);

  async function handleAdd() {
    if (!srcName.trim() || !srcRef.trim()) return;
    try {
      await companionApi.createSource({
        name: srcName.trim(),
        sourceType: srcType,
        externalRef: srcRef.trim(),
        folderId: folderId || null,
        tags: selectedTag ? [selectedTag] : [],
        scopeTag: selectedTag || 'general',
        enabled: true
      });
      setSrcName('');
      setSrcRef('');
      await onChanged();
      toast.success('已添加飞书数据源');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '添加失败');
    }
  }

  async function handleSync(id: string) {
    setSyncingId(id);
    try {
      const { result } = await companionApi.syncSource(id);
      if (result.error) {
        toast.error(`同步报错：${result.error}`);
      } else {
        toast.success(
          `同步完成：更新 ${result.syncedDocs} 篇文档，新提炼 ${result.draftedQas} 条 Q&A 草稿`
        );
      }
      await onChanged();
    } finally {
      setSyncingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-2xl space-y-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[var(--brand)]" />
            指定飞书数据源 & 实战群提炼 Q&A
          </DialogTitle>
          <DialogDescription>
            绑定内部运营答疑群定期 AI 脱敏提炼 Q&A 草稿，或单独绑定某篇文档/链接定向同步
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12 text-xs">
          <input
            type="text"
            value={srcName}
            onChange={e => setSrcName(e.target.value)}
            placeholder="名称（如：达人答疑实战群）"
            className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 sm:col-span-4"
          />
          <select
            value={srcType}
            onChange={e => setSrcType(e.target.value as KnowledgeSourceType)}
            className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2 sm:col-span-4"
          >
            <option value="feishu_chat">飞书实战群 ID（提炼 Q&A）</option>
            <option value="feishu_doc">飞书单篇文档 / Wiki 链接</option>
            <option value="feishu_wiki">飞书 Wiki 空间 ID</option>
            <option value="feishu_folder">飞书云盘文件夹 Token</option>
          </select>
          <input
            type="text"
            value={srcRef}
            onChange={e => setSrcRef(e.target.value)}
            placeholder="群 ID (oc_xxx) 或文档链接"
            className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 sm:col-span-4"
          />
          <select
            value={folderId}
            onChange={e => setFolderId(e.target.value)}
            className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2 sm:col-span-5"
          >
            <option value="">归入文件夹：默认「未分类」</option>
            {folders.map(f => (
              <option key={f.id} value={f.id}>
                归入：{folderPathLabel(f.id)}
              </option>
            ))}
          </select>
          <select
            value={selectedTag}
            onChange={e => setSelectedTag(e.target.value)}
            className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2 sm:col-span-4"
          >
            <option value="">附加标签（可选）</option>
            {tags.map(t => (
              <option key={t.id} value={t.name}>
                标签：{t.name}
              </option>
            ))}
          </select>
          <Button
            variant="primary"
            size="md"
            disabled={!srcName.trim() || !srcRef.trim()}
            onClick={() => void handleAdd()}
            className="sm:col-span-3"
          >
            <Plus className="h-3.5 w-3.5" />
            添加数据源
          </Button>
        </div>

        <div className="max-h-68 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
          {sources.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--text-muted)]">
              暂无单独绑定的飞书数据源
            </div>
          ) : (
            sources.map(src => (
              <div key={src.id} className="flex items-center justify-between gap-2 p-3 text-xs">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold">{src.name}</span>
                    <span className="rounded bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                      {src.sourceType}
                    </span>
                  </div>
                  <div className="truncate text-[11px] text-[var(--text-muted)]">
                    {src.externalRef} · 已同步 {src.docCount} 篇
                  </div>
                  {src.lastError ? <div className="text-[11px] text-rose-500">{src.lastError}</div> : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={syncingId === src.id}
                    onClick={() => void handleSync(src.id)}
                  >
                    <RefreshCw className={`h-3 w-3 ${syncingId === src.id ? 'animate-spin' : ''}`} />
                    同步
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="hover:text-rose-500"
                    onClick={async () => {
                      await companionApi.deleteSource(src.id);
                      await onChanged();
                      toast.success('已移除数据源');
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== 5. HYBRID RETRIEVAL TESTER MODAL ==================== */

export function SearchTesterModal({
  open,
  tags,
  onClose
}: {
  open: boolean;
  tags: KnowledgeTag[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<{ qaHits: QaHit[]; docHits: KnowledgeChunkHit[] } | null>(
    null
  );

  function toggleTag(name: string) {
    setSelectedTags(prev =>
      prev.includes(name) ? prev.filter(t => t !== name) : [...prev, name]
    );
  }

  async function handleRun() {
    if (!query.trim()) return;
    setSearching(true);
    try {
      const res = await companionApi.searchKnowledge({
        query: query.trim(),
        allowedScopes: selectedTags.length > 0 ? selectedTags : ['*'],
        limit: 5
      });
      setResult(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '检索测试失败');
    } finally {
      setSearching(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-2xl space-y-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Search className="h-4 w-4 text-[var(--brand)]" />
            AI 混合检索 + Rerank 命中测试
          </DialogTitle>
          <DialogDescription>
            自动排除「已归档」文档，模拟 C 端学员提问验证召回质量（不选标签则检索全部生效文档）
          </DialogDescription>
        </DialogHeader>

        {tags.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 max-h-20 overflow-y-auto text-xs">
            <span className="text-[11px] text-[var(--text-muted)]">限定标签：</span>
            {tags.map(t => {
              const active = selectedTags.includes(t.name);
              const style = getTagStyle(t.color);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => toggleTag(t.name)}
                  className={`rounded-md border px-2 py-0.5 text-[11px] ${
                    active
                      ? style.chipClass
                      : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-muted)]'
                  }`}
                >
                  {t.name}
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="flex gap-2">
          <input
            type="text"
            autoFocus
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') void handleRun();
            }}
            placeholder="例如：CapCut 拉新单价是多少？小红书发 AI 视频有什么规范？"
            className="h-9 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-xs focus:border-[var(--brand)] focus:outline-none"
          />
          <Button
            variant="primary"
            size="md"
            disabled={searching || !query.trim()}
            onClick={() => void handleRun()}
          >
            {searching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Search className="h-3.5 w-3.5" />
            )}
            检索
          </Button>
        </div>

        {result ? (
          <div className="max-h-80 space-y-2.5 overflow-y-auto pr-1 text-xs">
            <div className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
              精选 Q&A 命中（{result.qaHits.length}）
            </div>
            {result.qaHits.map(h => (
              <div
                key={h.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5"
              >
                <div className="flex justify-between font-medium">
                  <span>{h.question}</span>
                  <span className="tabular-nums text-emerald-600">
                    {(h.score * 100).toFixed(1)}%
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-[var(--text-secondary)]">{h.answer}</p>
              </div>
            ))}

            <div className="pt-1 text-[11px] font-semibold text-[var(--brand)]">
              知识库文档切片命中（{result.docHits.length}）
            </div>
            {result.docHits.map(h => (
              <div
                key={h.chunkId}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5"
              >
                <div className="flex justify-between gap-2 font-medium">
                  <span className="truncate">{h.headingPath}</span>
                  <span className="shrink-0 tabular-nums text-[var(--brand)]">
                    {(h.score * 100).toFixed(1)}%
                  </span>
                </div>
                <p className="mt-1 line-clamp-3 text-[11px] text-[var(--text-secondary)]">
                  {h.content}
                </p>
              </div>
            ))}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
