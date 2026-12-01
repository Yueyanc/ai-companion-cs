import { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cleanFeishuMarkdown, cn } from '../../lib/utils';

export function MarkdownViewer({
  content,
  className
}: {
  content: string;
  className?: string;
}) {
  const normalized = useMemo(() => cleanFeishuMarkdown(content), [content]);

  if (!normalized) {
    return <p className="text-xs text-[var(--text-muted)]">（空文档）</p>;
  }

  return (
    <div className={cn('md-prose', className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          )
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}
