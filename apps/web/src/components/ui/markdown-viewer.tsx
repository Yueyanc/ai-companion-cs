import { ExternalLink, Film, ImageOff, ZoomIn } from 'lucide-react';
import { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cleanFeishuMarkdown, cn } from '../../lib/utils';
import { Dialog, DialogContent, DialogTitle } from './dialog';

export interface InternalDocTarget {
  id: string;
  title: string;
}

const VIDEO_SRC_RE = /#video$|\.(mp4|mov|webm|m4v|mkv|avi)(?:$|\?)/i;

function MarkdownMediaBlock({
  src,
  alt,
  onOpenImage
}: {
  src: string;
  alt: string;
  onOpenImage: (media: { url: string; alt: string }) => void;
}) {
  const [failed, setFailed] = useState(false);
  const isVideo = VIDEO_SRC_RE.test(src);
  const cleanSrc = src.replace(/#video$/i, '');

  if (isVideo) {
    if (failed) {
      return (
        <span className="my-2 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-muted)]">
          <Film className="h-3.5 w-3.5 shrink-0" />
          <a href={cleanSrc} target="_blank" rel="noreferrer" className="underline">
            {alt || '查看视频文件'}
          </a>
        </span>
      );
    }
    return (
      <span className="my-3 block space-y-1">
        <video
          src={cleanSrc}
          controls
          playsInline
          preload="metadata"
          onError={() => setFailed(true)}
          className="block max-h-[460px] max-w-full rounded-xl border border-[var(--border-subtle)] bg-black shadow-[var(--shadow-xs)]"
        />
        {alt && alt !== '附件/视频' ? (
          <span className="block text-[11px] text-[var(--text-muted)]">{alt}</span>
        ) : null}
      </span>
    );
  }

  if (failed) {
    return (
      <span className="my-2 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-muted)]">
        <ImageOff className="h-3.5 w-3.5 shrink-0" />
        <span>{alt || '图片加载失败'}</span>
        <a href={cleanSrc} target="_blank" rel="noreferrer" className="underline">
          尝试打开
        </a>
      </span>
    );
  }

  return (
    <span className="my-3 block">
      <button
        type="button"
        onClick={() => onOpenImage({ url: cleanSrc, alt: alt || '文档图片' })}
        title="点击查看大图"
        className="group relative inline-block max-w-full cursor-pointer overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] shadow-[var(--shadow-xs)]"
      >
        <img
          src={cleanSrc}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
          className="block max-h-[480px] max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]"
        />
        <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-stone-950/65 px-1.5 py-0.5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100">
          <ZoomIn className="h-2.5 w-2.5" />
          查看大图
        </span>
      </button>
    </span>
  );
}

export function MarkdownViewer({
  content,
  className,
  baseOrigin,
  resolveTitleToUrl,
  resolveInternalDoc,
  onOpenInternalDoc
}: {
  content: string;
  className?: string;
  /** Tenant origin (e.g. https://xxx.feishu.cn) used when resolving token-only Feishu <cite> tags */
  baseOrigin?: string;
  /** Optional fallback mapping a token-less <cite title="..."> to a URL */
  resolveTitleToUrl?: (title: string) => string | null;
  /** Optional resolver mapping a Feishu link href to an already-synced internal doc */
  resolveInternalDoc?: (href: string) => InternalDocTarget | null;
  onOpenInternalDoc?: (docId: string) => void;
}) {
  const [previewImage, setPreviewImage] = useState<{ url: string; alt: string } | null>(null);

  const normalized = useMemo(
    () => cleanFeishuMarkdown(content, { baseOrigin, resolveTitleToUrl }),
    [content, baseOrigin, resolveTitleToUrl]
  );

  if (!normalized) {
    return <p className="text-xs text-[var(--text-muted)]">（空文档）</p>;
  }

  return (
    <>
      <div className={cn('md-prose', className)}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            img: ({ src, alt }) => {
              if (!src) return null;
              return (
                <MarkdownMediaBlock
                  src={src}
                  alt={alt ?? ''}
                  onOpenImage={setPreviewImage}
                />
              );
            },
            a: ({ href, children }) => {
              const targetUrl = href ?? '';
              const internalTarget = targetUrl ? resolveInternalDoc?.(targetUrl) ?? null : null;

              if (internalTarget && onOpenInternalDoc) {
                const internalHref = `/knowledge/docs/${encodeURIComponent(internalTarget.id)}`;
                return (
                  <a
                    href={internalHref}
                    title={`在知识库中阅读「${internalTarget.title}」`}
                    onClick={e => {
                      if (
                        !e.metaKey &&
                        !e.ctrlKey &&
                        !e.shiftKey &&
                        !e.altKey &&
                        e.button === 0
                      ) {
                        e.preventDefault();
                        onOpenInternalDoc(internalTarget.id);
                      }
                    }}
                  >
                    {children}
                  </a>
                );
              }

              return (
                <a href={targetUrl || undefined} target="_blank" rel="noreferrer">
                  {children}
                  <ExternalLink className="ml-0.5 inline h-3 w-3 align-[-0.12em] opacity-65" />
                </a>
              );
            }
          }}
        >
          {normalized}
        </ReactMarkdown>
      </div>

      <Dialog open={Boolean(previewImage)} onOpenChange={open => !open && setPreviewImage(null)}>
        <DialogContent className="max-w-4xl p-3">
          <DialogTitle className="truncate pr-8 text-xs font-medium text-[var(--text-secondary)]">
            {previewImage?.alt ?? '文档图片'}
          </DialogTitle>
          {previewImage ? (
            <div className="mt-2 flex max-h-[80vh] items-center justify-center overflow-auto rounded-xl bg-[var(--surface-canvas)] p-2">
              <img
                src={previewImage.url}
                alt={previewImage.alt}
                className="max-h-[76vh] max-w-full rounded-lg object-contain"
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
