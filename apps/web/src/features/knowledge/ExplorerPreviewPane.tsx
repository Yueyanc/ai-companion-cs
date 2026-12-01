import type { KnowledgeDoc, KnowledgeFolder, KnowledgeTag } from '@companion/protocol';
import {
  Archive,
  ArchiveRestore,
  Check,
  Edit3,
  ExternalLink,
  FileText,
  Folder,
  Plus,
  Save,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { MarkdownViewer } from '../../components/ui/markdown-viewer';
import { Skeleton } from '../../components/ui/skeleton';
import { formatShortDate } from '../../lib/utils';
import { getTagStyle } from './tagStyles';

interface ExplorerPreviewPaneProps {
  doc: KnowledgeDoc | null;
  loadingDoc: boolean;
  folders: KnowledgeFolder[];
  tags: KnowledgeTag[];
  folderPathLabel: (folderId: string | null) => string;
  onUpdateDoc: (
    docId: string,
    patch: {
      title?: string;
      folderId?: string | null;
      tags?: string[];
      archived?: boolean;
      contentMarkdown?: string;
    }
  ) => Promise<void>;
  onRequestDeleteDoc: (doc: KnowledgeDoc) => void;
  onClose: () => void;
}

export function ExplorerPreviewPane({
  doc,
  loadingDoc,
  folders,
  tags,
  folderPathLabel,
  onUpdateDoc,
  onRequestDeleteDoc,
  onClose
}: ExplorerPreviewPaneProps) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingBody, setEditingBody] = useState(false);
  const [bodyDraft, setBodyDraft] = useState('');
  const [newTagInput, setNewTagInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEditingTitle(false);
    setEditingBody(false);
    setTitleDraft(doc?.title ?? '');
    setBodyDraft(doc?.contentMarkdown ?? '');
    setNewTagInput('');
  }, [doc?.id, doc?.title, doc?.contentMarkdown]);

  if (loadingDoc) {
    return (
      <div className="p-4 space-y-4">
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-8 w-full" />
        <div className="flex gap-1.5">
          <Skeleton className="h-5 w-14" />
          <Skeleton className="h-5 w-16" />
        </div>
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center space-y-2.5">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-[var(--text-muted)]">
          <FileText className="h-5 w-5" />
        </div>
        <div className="text-xs font-semibold text-[var(--text-secondary)]">文档阅读与属性窗格</div>
        <p className="max-w-[210px] text-[11px] leading-relaxed text-[var(--text-muted)]">
          单击任意文档即可在右侧阅读排版正文、切换所属文件夹与标签，或一键归档 / 编辑。
        </p>
      </div>
    );
  }

  const tagByName = new Map(tags.map(t => [t.name, t]));

  async function handleSaveTitle() {
    if (!doc || !titleDraft.trim() || titleDraft.trim() === doc.title) {
      setEditingTitle(false);
      return;
    }
    setSaving(true);
    try {
      await onUpdateDoc(doc.id, { title: titleDraft.trim() });
      setEditingTitle(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleTag(tagName: string) {
    if (!doc) return;
    const exists = doc.tags.includes(tagName);
    const nextTags = exists ? doc.tags.filter(t => t !== tagName) : [...doc.tags, tagName];
    setSaving(true);
    try {
      await onUpdateDoc(doc.id, { tags: nextTags });
    } finally {
      setSaving(false);
    }
  }

  async function handleAddCustomTag() {
    if (!doc) return;
    const clean = newTagInput.trim();
    if (!clean) return;
    if (doc.tags.includes(clean)) {
      setNewTagInput('');
      return;
    }
    setSaving(true);
    try {
      await onUpdateDoc(doc.id, { tags: [...doc.tags, clean] });
      setNewTagInput('');
    } finally {
      setSaving(false);
    }
  }

  async function handleMoveFolder(nextFolderId: string | null) {
    if (!doc || nextFolderId === doc.folderId) return;
    setSaving(true);
    try {
      await onUpdateDoc(doc.id, { folderId: nextFolderId });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveBody() {
    if (!doc || !bodyDraft.trim()) return;
    setSaving(true);
    try {
      await onUpdateDoc(doc.id, { contentMarkdown: bodyDraft.trim() });
      setEditingBody(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--surface-card)]">
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="min-w-0 flex-1 space-y-1">
          {editingTitle ? (
            <div className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                value={titleDraft}
                onChange={e => setTitleDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') void handleSaveTitle();
                  if (e.key === 'Escape') {
                    setTitleDraft(doc.title);
                    setEditingTitle(false);
                  }
                }}
                className="h-7 flex-1 rounded-md border border-[var(--brand)] bg-[var(--surface-canvas)] px-2 text-xs font-semibold focus:outline-none"
              />
              <Button variant="primary" size="icon" disabled={saving} onClick={() => void handleSaveTitle()}>
                <Check className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <h3 className="truncate text-[13px] font-semibold" title={doc.title}>
                {doc.title}
              </h3>
              <button
                type="button"
                onClick={() => setEditingTitle(true)}
                title="重命名文档"
                className="shrink-0 rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                <Edit3 className="h-3 w-3" />
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 uppercase">
              {doc.docType}
            </span>
            <span className="tabular-nums">{doc.chunkCount} 切片</span>
            <span>·</span>
            <span>更新于 {formatShortDate(doc.updatedAt)}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          title="收起预览窗格"
          className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Properties */}
      <div className="border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/40 px-4 py-3 space-y-3 text-xs">
        {doc.archived ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
            <span>已归档 · AI 不检索 · 同步自动跳过</span>
            <button
              type="button"
              disabled={saving}
              onClick={() => void onUpdateDoc(doc.id, { archived: false })}
              className="shrink-0 font-semibold underline"
            >
              恢复
            </button>
          </div>
        ) : null}

        {/* Folder selector */}
        <div className="flex items-center gap-2">
          <div className="flex w-16 shrink-0 items-center gap-1 text-[11px] text-[var(--text-muted)]">
            <Folder className="h-3 w-3 text-amber-500" />
            <span>文件夹</span>
          </div>
          <select
            value={doc.folderId ?? ''}
            disabled={saving}
            onChange={e => void handleMoveFolder(e.target.value || null)}
            className="h-7 flex-1 min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 text-xs focus:border-[var(--brand)] focus:outline-none"
          >
            <option value="">根目录（顶层）</option>
            {folders.map(f => (
              <option key={f.id} value={f.id}>
                {folderPathLabel(f.id)}
              </option>
            ))}
          </select>
        </div>

        {/* Tags interactive editor */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
            <Tag className="h-3 w-3 text-[var(--brand)]" />
            <span>标签</span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {doc.tags.length === 0 ? (
              <span className="text-[11px] text-[var(--text-muted)]">未打标签</span>
            ) : (
              doc.tags.map(tagName => {
                const style = getTagStyle(tagByName.get(tagName)?.color);
                return (
                  <span
                    key={tagName}
                    className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${style.chipClass}`}
                  >
                    {tagName}
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleToggleTag(tagName)}
                      className="opacity-70 hover:opacity-100"
                      title="移除标签"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                );
              })
            )}
          </div>

          {tags.filter(t => !doc.tags.includes(t.name)).length > 0 ? (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {tags
                .filter(t => !doc.tags.includes(t.name))
                .slice(0, 6)
                .map(t => (
                  <button
                    key={t.id}
                    type="button"
                    disabled={saving}
                    onClick={() => void handleToggleTag(t.name)}
                    className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-[var(--border-strong)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--brand)]"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    {t.name}
                  </button>
                ))}
            </div>
          ) : null}

          <div className="flex gap-1.5 pt-0.5">
            <input
              type="text"
              value={newTagInput}
              onChange={e => setNewTagInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleAddCustomTag();
                }
              }}
              placeholder="输入新标签按 Enter…"
              className="h-7 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 text-[11px] focus:border-[var(--brand)] focus:outline-none"
            />
            <Button
              variant="secondary"
              size="xs"
              disabled={saving || !newTagInput.trim()}
              onClick={() => void handleAddCustomTag()}
            >
              添加
            </Button>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          {doc.url ? (
            <a
              href={doc.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--brand)] hover:underline"
            >
              <ExternalLink className="h-3 w-3" />
              打开飞书原文档
            </a>
          ) : (
            <span className="text-[11px] text-[var(--text-muted)]">本地文档</span>
          )}

          <div className="flex items-center gap-1">
            {!editingBody ? (
              <Button variant="secondary" size="xs" onClick={() => setEditingBody(true)}>
                <Edit3 className="h-3 w-3" />
                编辑
              </Button>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setBodyDraft(doc.contentMarkdown);
                    setEditingBody(false);
                  }}
                >
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="xs"
                  disabled={saving}
                  onClick={() => void handleSaveBody()}
                >
                  <Save className="h-3 w-3" />
                  保存
                </Button>
              </>
            )}

            <Button
              variant="amber-soft"
              size="xs"
              disabled={saving}
              onClick={() => void onUpdateDoc(doc.id, { archived: !doc.archived })}
            >
              {doc.archived ? (
                <>
                  <ArchiveRestore className="h-3 w-3" />
                  恢复
                </>
              ) : (
                <>
                  <Archive className="h-3 w-3" />
                  归档
                </>
              )}
            </Button>

            <Button
              variant="ghost"
              size="icon"
              title="删除文档"
              className="hover:bg-rose-500/10 hover:text-rose-500"
              onClick={() => onRequestDeleteDoc(doc)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>

      {/* Rendered Notion / Feishu Markdown Reader OR Live Editor */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        {editingBody ? (
          <textarea
            value={bodyDraft}
            onChange={e => setBodyDraft(e.target.value)}
            className="h-full min-h-[280px] w-full resize-none rounded-xl border border-[var(--brand-border)] bg-[var(--surface-canvas)] p-3 font-mono text-xs leading-relaxed focus:outline-none"
          />
        ) : (
          <MarkdownViewer content={doc.contentMarkdown} />
        )}
      </div>
    </div>
  );
}
