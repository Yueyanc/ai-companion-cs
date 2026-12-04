import type { KnowledgeDoc, KnowledgeFolder, KnowledgeTag } from '@companion/protocol';
import {
  Archive,
  ArchiveRestore,
  Edit3,
  ExternalLink,
  FileUp,
  Folder,
  ImagePlus,
  Loader2,
  Plus,
  Save,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '../../components/ui/dialog';
import { Skeleton } from '../../components/ui/skeleton';
import { formatShortDate } from '../../lib/utils';
import { FolderPickerField } from './FolderPicker';
import { getTagStyle } from './tagStyles';

interface DocEditModalProps {
  open: boolean;
  doc: KnowledgeDoc | null;
  loadingDoc: boolean;
  folders: KnowledgeFolder[];
  tags: KnowledgeTag[];
  folderPathLabel: (folderId: string | null) => string;
  onClose: () => void;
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
  onCreateFolder?: (data: { name: string; parentId: string | null }) => Promise<KnowledgeFolder>;
  onRequestDeleteDoc: (doc: KnowledgeDoc) => void;
}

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

function tagsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, idx) => item === b[idx]);
}

export function DocEditModal({
  open,
  doc,
  loadingDoc,
  folders,
  tags,
  folderPathLabel,
  onClose,
  onUpdateDoc,
  onCreateFolder,
  onRequestDeleteDoc
}: DocEditModalProps) {
  const [titleDraft, setTitleDraft] = useState('');
  const [folderDraft, setFolderDraft] = useState<string>('');
  const [tagsDraft, setTagsDraft] = useState<string[]>([]);
  const [bodyDraft, setBodyDraft] = useState('');
  const [newTagInput, setNewTagInput] = useState('');
  const [importingFile, setImportingFile] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [saving, setSaving] = useState(false);

  const initializedDocIdRef = useRef<string | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null);
  const docFileInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || !doc) {
      initializedDocIdRef.current = null;
      return;
    }
    if (initializedDocIdRef.current !== doc.id) {
      initializedDocIdRef.current = doc.id;
      setTitleDraft(doc.title);
      setFolderDraft(doc.folderId ?? '');
      setTagsDraft(doc.tags);
      setBodyDraft(doc.contentMarkdown);
      setNewTagInput('');
    }
  }, [open, doc]);

  const tagByName = useMemo(() => new Map(tags.map(t => [t.name, t])), [tags]);

  const suggestedTags = useMemo(
    () => tags.filter(t => !tagsDraft.includes(t.name)).slice(0, 8),
    [tags, tagsDraft]
  );

  const effectiveTags = useMemo(() => {
    const pending = newTagInput.trim();
    if (pending && !tagsDraft.includes(pending)) {
      return [...tagsDraft, pending];
    }
    return tagsDraft;
  }, [tagsDraft, newTagInput]);

  const hasChanges = useMemo(() => {
    if (!doc) return false;
    const nextFolderId = folderDraft || null;
    return (
      titleDraft.trim() !== doc.title ||
      nextFolderId !== doc.folderId ||
      !tagsEqual(effectiveTags, doc.tags) ||
      bodyDraft.trim() !== doc.contentMarkdown.trim()
    );
  }, [doc, titleDraft, folderDraft, effectiveTags, bodyDraft]);

  function handleToggleDraftTag(tagName: string) {
    setTagsDraft(prev =>
      prev.includes(tagName) ? prev.filter(t => t !== tagName) : [...prev, tagName]
    );
  }

  function handleAddDraftCustomTag() {
    const clean = newTagInput.trim();
    if (!clean) return;
    if (!tagsDraft.includes(clean)) {
      setTagsDraft(prev => [...prev, clean]);
    }
    setNewTagInput('');
  }

  function insertAtBodyCursor(snippet: string) {
    const el = bodyTextareaRef.current;
    if (!el) {
      setBodyDraft(prev => (prev.trim() ? `${prev.trim()}\n\n${snippet}` : snippet));
      return;
    }
    const start = el.selectionStart ?? bodyDraft.length;
    const end = el.selectionEnd ?? bodyDraft.length;
    const before = bodyDraft.slice(0, start);
    const after = bodyDraft.slice(end);
    const prefix = before && !before.endsWith('\n') ? '\n\n' : '';
    const suffix = after && !after.startsWith('\n') ? '\n\n' : '';
    setBodyDraft(`${before}${prefix}${snippet}${suffix}${after}`);
  }

  async function handleInsertMediaFiles(files: FileList | File[] | null | undefined) {
    if (!files || files.length === 0) return;
    setUploadingMedia(true);
    try {
      const snippets: string[] = [];
      for (const file of Array.from(files)) {
        const isVideo =
          file.type.startsWith('video/') || /\.(?:mp4|mov|webm|m4v)$/i.test(file.name);
        const att = await companionApi.uploadMediaFile(
          file,
          file.name || `doc_media_${Date.now()}.${isVideo ? 'mp4' : 'png'}`,
          file.type || (isVideo ? 'video/mp4' : 'image/png')
        );
        const label = (att.filename || (isVideo ? '文档视频' : '文档图片')).replace(/[[\]()]/g, '');
        snippets.push(`![${label}](${att.url}${isVideo ? '#video' : ''})`);
      }
      if (snippets.length > 0) {
        insertAtBodyCursor(snippets.join('\n\n'));
        toast.success(`已插入 ${snippets.length} 个图片/视频素材`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '插入图片/视频失败');
    } finally {
      setUploadingMedia(false);
    }
  }

  async function handleImportReplaceFile(files: FileList | null | undefined) {
    const file = files?.[0];
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      toast.error('单个文档请控制在 50MB 以内');
      return;
    }
    setImportingFile(true);
    try {
      const parsed = await companionApi.parseKnowledgeFile(file);
      if (parsed.markdown.trim()) {
        setBodyDraft(parsed.markdown.trim());
      }
      if (parsed.warnings.length > 0) toast.warning(parsed.warnings[0]);
      const imgHint = parsed.imageCount > 0 ? `，自动提取 ${parsed.imageCount} 张配图` : '';
      toast.success(`已从「${file.name}」导入正文${imgHint}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导入文档失败');
    } finally {
      setImportingFile(false);
    }
  }

  function handleBodyPaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imgs: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imgs.push(f);
      }
    }
    if (imgs.length > 0) {
      e.preventDefault();
      void handleInsertMediaFiles(imgs);
    }
  }

  async function handleSaveEdit() {
    if (!doc) return;
    const cleanTitle = titleDraft.trim();
    const cleanBody = bodyDraft.trim();
    if (!cleanTitle || !cleanBody) return;

    const patch: {
      title?: string;
      folderId?: string | null;
      tags?: string[];
      contentMarkdown?: string;
    } = {};

    const nextFolderId = folderDraft || null;
    if (cleanTitle !== doc.title) patch.title = cleanTitle;
    if (nextFolderId !== doc.folderId) patch.folderId = nextFolderId;
    if (!tagsEqual(effectiveTags, doc.tags)) patch.tags = effectiveTags;
    if (cleanBody !== doc.contentMarkdown.trim()) patch.contentMarkdown = cleanBody;

    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    try {
      await onUpdateDoc(doc.id, patch);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleArchive() {
    if (!doc) return;
    setSaving(true);
    try {
      await onUpdateDoc(doc.id, { archived: !doc.archived });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent
        hideClose
        className="flex max-h-[86dvh] w-[calc(100vw-2rem)] max-w-3xl flex-col overflow-hidden p-0"
      >
        <DialogDescription className="sr-only">编辑知识库文档标题、目录、标签与正文</DialogDescription>

        {loadingDoc && !doc ? (
          <div className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <DialogTitle className="flex items-center gap-2">
                <Edit3 className="h-4 w-4 text-[var(--brand)]" />
                正在加载文档…
              </DialogTitle>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭弹窗"
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-56 w-full" />
          </div>
        ) : !doc ? (
          <div className="space-y-3 p-6 text-center">
            <DialogTitle className="text-sm font-semibold">文档不存在或已被删除</DialogTitle>
            <div className="flex justify-center pt-1">
              <Button variant="secondary" size="sm" onClick={onClose}>
                关闭
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* Sticky Header */}
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 px-5 py-3.5">
              <div className="min-w-0 flex-1 space-y-1">
                <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold leading-snug">
                  <Edit3 className="h-4 w-4 shrink-0 text-[var(--brand)]" />
                  <span className="truncate">编辑文档</span>
                </DialogTitle>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium">
                    {docTypeLabel(doc.docType)}
                  </span>
                  {doc.origin === 'manual' ? (
                    <span
                      className="rounded bg-slate-500/12 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300"
                      title="手动导入的文档不会参与存量自动再识别"
                    >
                      手动导入
                    </span>
                  ) : doc.manuallyModified ? (
                    <span
                      className="rounded bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300"
                      title="您已手动移动、修改或归档/恢复过此文档，存量自动再识别将自动跳过保护"
                    >
                      已手动整理
                    </span>
                  ) : doc.autoClassifiedAt ? (
                    <span
                      className="rounded bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:text-violet-300"
                      title="自动拉取且未手动修改，可随时参与存量自动再识别"
                    >
                      AI 自动识别
                    </span>
                  ) : null}
                  <span className="tabular-nums">{doc.chunkCount} 切片</span>
                  <span>·</span>
                  <span>更新于 {formatShortDate(doc.updatedAt)}</span>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {doc.url ? (
                  <a
                    href={doc.url}
                    target="_blank"
                    rel="noreferrer"
                    title="在飞书中打开原文档"
                    className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--brand)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">飞书原文档</span>
                  </a>
                ) : null}

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭弹窗"
                  className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Edit Form Body */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-xs">
              {doc.classificationReason ? (
                <div className="rounded-xl border border-violet-500/20 bg-violet-500/8 px-3.5 py-2 text-[11px] leading-relaxed text-violet-800 dark:text-violet-300">
                  <span className="font-medium">
                    {doc.archived ? 'AI 归档理由：' : 'AI 归类理由：'}
                  </span>
                  <span>{doc.classificationReason}</span>
                </div>
              ) : null}

              {doc.archived ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                  <span>当前文档已归档（AI 不检索，飞书同步自动跳过）</span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleToggleArchive()}
                    className="shrink-0 font-semibold underline"
                  >
                    恢复生效
                  </button>
                </div>
              ) : null}

              {/* Title & Folder */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                    文档标题
                  </label>
                  <input
                    type="text"
                    value={titleDraft}
                    onChange={e => setTitleDraft(e.target.value)}
                    placeholder="输入文档标题…"
                    className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-xs focus:border-[var(--brand)] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                    <Folder className="h-3 w-3 text-amber-500" />
                    所属文件夹
                  </label>
                  <FolderPickerField
                    value={folderDraft || null}
                    folders={folders}
                    folderPathLabel={folderPathLabel}
                    disabled={saving}
                    dialogTitle="选择所属文件夹"
                    onChange={nextId => setFolderDraft(nextId ?? '')}
                    onCreateFolder={onCreateFolder}
                  />
                </div>
              </div>

              {/* Tags */}
              <div className="space-y-2">
                <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                  <Tag className="h-3 w-3 text-[var(--brand)]" />
                  <span>标签</span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {tagsDraft.length === 0 ? (
                    <span className="text-[11px] text-[var(--text-muted)]">未打标签</span>
                  ) : (
                    tagsDraft.map(tagName => {
                      const style = getTagStyle(tagByName.get(tagName)?.color);
                      return (
                        <span
                          key={tagName}
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${style.chipClass}`}
                        >
                          {tagName}
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleToggleDraftTag(tagName)}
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

                {suggestedTags.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {suggestedTags.map(t => (
                      <button
                        key={t.id}
                        type="button"
                        disabled={saving}
                        onClick={() => handleToggleDraftTag(t.name)}
                        className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-[var(--border-strong)] bg-[var(--surface-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--brand)]"
                      >
                        <Plus className="h-2.5 w-2.5" />
                        {t.name}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="flex max-w-xs gap-1.5">
                  <input
                    type="text"
                    value={newTagInput}
                    onChange={e => setNewTagInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddDraftCustomTag();
                      }
                    }}
                    placeholder="输入新标签按 Enter…"
                    className="h-8 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs focus:border-[var(--brand)] focus:outline-none"
                  />
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={saving || !newTagInput.trim()}
                    onClick={handleAddDraftCustomTag}
                  >
                    添加
                  </Button>
                </div>
              </div>

              {/* Markdown Body */}
              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    正文内容（Markdown · 支持 Ctrl+V 粘贴截图）
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={docFileInputRef}
                      type="file"
                      accept=".docx,.pdf,.zip,.md,.markdown,.html,.htm,.txt"
                      className="hidden"
                      onChange={e => {
                        void handleImportReplaceFile(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={mediaInputRef}
                      type="file"
                      multiple
                      accept="image/*,video/*"
                      className="hidden"
                      onChange={e => {
                        void handleInsertMediaFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      disabled={saving || importingFile}
                      onClick={() => docFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--brand)] disabled:opacity-50"
                    >
                      {importingFile ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <FileUp className="h-3 w-3 text-[var(--brand)]" />
                      )}
                      导入 Word / PDF
                    </button>
                    <button
                      type="button"
                      disabled={saving || uploadingMedia}
                      onClick={() => mediaInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--brand)] disabled:opacity-50"
                    >
                      {uploadingMedia ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <ImagePlus className="h-3 w-3 text-emerald-600" />
                      )}
                      插入图片 / 视频
                    </button>
                    <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                      {bodyDraft.length} 字
                    </span>
                  </div>
                </div>
                <textarea
                  ref={bodyTextareaRef}
                  value={bodyDraft}
                  onChange={e => setBodyDraft(e.target.value)}
                  onPaste={handleBodyPaste}
                  rows={13}
                  placeholder="支持 Markdown 标题、列表、表格、代码块，可直接 Ctrl+V 粘贴截图…"
                  className="min-h-[260px] w-full resize-y rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 font-mono text-xs leading-relaxed focus:border-[var(--brand)] focus:outline-none"
                />
              </div>
            </div>

            {/* Sticky Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 px-5 py-3">
              <div className="flex items-center gap-1.5">
                <Button
                  variant="amber-soft"
                  size="xs"
                  disabled={saving}
                  onClick={() => void handleToggleArchive()}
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
                  size="xs"
                  disabled={saving}
                  className="text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-500"
                  onClick={() => onRequestDeleteDoc(doc)}
                >
                  <Trash2 className="h-3 w-3" />
                  删除
                </Button>
              </div>

              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" disabled={saving} onClick={onClose}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={saving || !titleDraft.trim() || !bodyDraft.trim() || !hasChanges}
                  onClick={() => void handleSaveEdit()}
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  保存修改
                </Button>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
