import type { KnowledgeDoc, KnowledgeFolder } from '@companion/protocol';
import {
  Archive,
  ArrowLeft,
  Calendar,
  ExternalLink,
  FileText,
  Folder
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { Button } from '../../components/ui/button';
import { MarkdownViewer } from '../../components/ui/markdown-viewer';
import { Skeleton } from '../../components/ui/skeleton';
import {
  useDocDetailQuery,
  useDocsQuery,
  useFoldersQuery,
  useTagsQuery
} from '../../hooks/use-knowledge-queries';
import { extractFeishuDocToken, extractFeishuOrigin, formatShortDate } from '../../lib/utils';
import { getTagStyle } from './tagStyles';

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

export function KnowledgeDocReaderView() {
  const { docId } = useParams<{ docId: string }>();
  const navigate = useNavigate();
  const routerLocation = useLocation();
  const returnTo = (routerLocation.state as { from?: string } | null)?.from ?? '/knowledge';
  const topAnchorRef = useRef<HTMLDivElement>(null);

  const decodedDocId = docId ? decodeURIComponent(docId) : null;
  const { data: doc = null, isLoading, isError } = useDocDetailQuery(decodedDocId);
  const { data: allDocs = [] } = useDocsQuery();
  const { data: folders = [] } = useFoldersQuery();
  const { data: tags = [] } = useTagsQuery();

  useEffect(() => {
    topAnchorRef.current?.scrollIntoView({ block: 'start' });
  }, [decodedDocId]);

  const folderById = useMemo(
    () => new Map<string, KnowledgeFolder>(folders.map(f => [f.id, f])),
    [folders]
  );
  const tagByName = useMemo(() => new Map(tags.map(t => [t.name, t])), [tags]);

  const docByFeishuToken = useMemo(() => {
    const map = new Map<string, KnowledgeDoc>();
    for (const d of allDocs) {
      if (d.docToken) map.set(d.docToken, d);
      const urlToken = extractFeishuDocToken(d.url);
      if (urlToken && !map.has(urlToken)) map.set(urlToken, d);
    }
    return map;
  }, [allDocs]);

  const docByExactTitle = useMemo(() => {
    const map = new Map<string, KnowledgeDoc | null>();
    for (const d of allDocs) {
      const key = d.title.trim();
      if (!key) continue;
      // Only use title fallback when unique
      if (map.has(key)) map.set(key, null);
      else map.set(key, d);
    }
    return map;
  }, [allDocs]);

  const feishuBaseOrigin = useMemo(() => {
    const currentOrigin = extractFeishuOrigin(doc?.url);
    if (currentOrigin && currentOrigin !== 'https://feishu.cn') return currentOrigin;
    for (const d of allDocs) {
      const origin = extractFeishuOrigin(d.url);
      if (origin && origin !== 'https://feishu.cn') return origin;
    }
    return currentOrigin ?? 'https://feishu.cn';
  }, [doc?.url, allDocs]);

  const resolveTitleToUrl = useCallback(
    (title: string) => {
      const matched = docByExactTitle.get(title.trim());
      if (!matched) return null;
      return matched.url || `/knowledge/docs/${encodeURIComponent(matched.id)}`;
    },
    [docByExactTitle]
  );

  const resolveInternalDoc = useCallback(
    (href: string) => {
      if (href.startsWith('/knowledge/docs/')) {
        const id = decodeURIComponent(href.slice('/knowledge/docs/'.length));
        const matched = allDocs.find(d => d.id === id);
        return matched ? { id: matched.id, title: matched.title } : null;
      }
      const token = extractFeishuDocToken(href);
      if (!token) return null;
      const matched = docByFeishuToken.get(token);
      if (!matched) return null;
      return { id: matched.id, title: matched.title };
    },
    [allDocs, docByFeishuToken]
  );

  const handleOpenInternalDoc = useCallback(
    (targetDocId: string) => {
      navigate(`/knowledge/docs/${encodeURIComponent(targetDocId)}`, {
        state: { from: `${routerLocation.pathname}${routerLocation.search}` }
      });
    },
    [navigate, routerLocation.pathname, routerLocation.search]
  );

  const folderPath = useMemo(() => {
    if (!doc?.folderId) return '根目录';
    const chain: string[] = [];
    let cur: string | null = doc.folderId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const f = folderById.get(cur);
      if (!f) break;
      chain.unshift(f.name);
      cur = f.parentId;
    }
    return chain.length > 0 ? chain.join(' / ') : '根目录';
  }, [doc?.folderId, folderById]);

  const isReturnToDoc = returnTo.startsWith('/knowledge/docs/');

  function handleBack() {
    navigate(returnTo);
  }

  return (
    <div ref={topAnchorRef} className="-mt-4 pb-10">
      {/* Sticky Top Reader Bar */}
      <div className="sticky top-0 z-20 -mx-4 mb-5 border-b border-[var(--border-subtle)]/80 bg-[var(--surface-canvas)]/92 px-4 py-2.5 backdrop-blur-md sm:-mx-6 sm:px-6">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <Button variant="secondary" size="sm" onClick={handleBack} className="shrink-0">
              <ArrowLeft className="h-3.5 w-3.5" />
              {isReturnToDoc ? '返回上一篇' : '返回文档库'}
            </Button>
            {isReturnToDoc ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => navigate('/knowledge')}
                className="shrink-0"
              >
                全部文档
              </Button>
            ) : null}
            {doc?.title ? (
              <span className="hidden truncate pl-1 text-xs font-medium text-[var(--text-muted)] md:inline">
                {doc.title}
              </span>
            ) : null}
          </div>

          {doc?.url ? (
            <a
              href={doc.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--brand-border)] hover:text-[var(--brand)]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              打开飞书原文档
            </a>
          ) : null}
        </div>
      </div>

      {/* Article Surface (Strictly Read-Only) */}
      <div className="mx-auto max-w-4xl">
      {isLoading ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-6 shadow-[var(--shadow-sm)] sm:p-8 space-y-5">
          <div className="space-y-2.5 border-b border-[var(--border-subtle)] pb-5">
            <Skeleton className="h-7 w-2/3" />
            <div className="flex gap-2">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-4 w-24" />
            </div>
          </div>
          <div className="space-y-3">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        </div>
      ) : isError || !doc ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-6 py-16 text-center shadow-[var(--shadow-sm)] space-y-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-[var(--text-muted)]">
            <FileText className="h-6 w-6" />
          </div>
          <div className="text-sm font-semibold text-[var(--text-primary)]">
            文档不存在或已被删除
          </div>
          <Button variant="primary" size="sm" onClick={() => navigate('/knowledge')}>
            返回文档库
          </Button>
        </div>
      ) : (
        <article className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-sm)]">
          {/* Document Header */}
          <header className="border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/45 px-6 py-5 sm:px-9 sm:py-6 space-y-3">
            <h1 className="text-xl font-semibold leading-snug tracking-tight text-[var(--text-primary)] sm:text-2xl">
              {doc.title}
            </h1>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                <FileText className="h-3 w-3 text-sky-500" />
                {docTypeLabel(doc.docType)}
              </span>

              <span className="inline-flex items-center gap-1">
                <Folder className="h-3.5 w-3.5 text-amber-500" />
                {folderPath}
              </span>

              <span className="inline-flex items-center gap-1 tabular-nums">
                <Calendar className="h-3.5 w-3.5" />
                更新于 {formatShortDate(doc.updatedAt)}
              </span>

              {doc.archived ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  <Archive className="h-3 w-3" />
                  已归档
                </span>
              ) : null}
            </div>

            {doc.tags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {doc.tags.map(tagName => {
                  const style = getTagStyle(tagByName.get(tagName)?.color);
                  return (
                    <span
                      key={tagName}
                      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${style.chipClass}`}
                    >
                      {tagName}
                    </span>
                  );
                })}
              </div>
            ) : null}
          </header>

          {/* Read-Only Rendered Markdown Body */}
          <div className="px-6 py-6 sm:px-9 sm:py-8">
            <MarkdownViewer
              content={doc.contentMarkdown}
              className="md-prose-reader"
              baseOrigin={feishuBaseOrigin}
              sourceUrl={doc.url}
              resolveTitleToUrl={resolveTitleToUrl}
              resolveInternalDoc={resolveInternalDoc}
              onOpenInternalDoc={handleOpenInternalDoc}
            />
          </div>
        </article>
      )}
      </div>
    </div>
  );
}
