import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSlug from 'rehype-slug';
import guide from '../../../../docs/user-guide.md?raw';
import { PageTitle } from '../ui.js';

const prefix = 'guide-';
const repository =
  'https://github.com/muktadiranik/AI-Powered-Document-Intelligence-System/blob/main/';
function guideHref(value: string | undefined) {
  const safe = defaultUrlTransform(value ?? '');
  if (!safe) return undefined;
  if (safe.startsWith('#')) {
    const fragment = safe.slice(1);
    return `/help#${fragment.startsWith(prefix) ? fragment : prefix + fragment}`;
  }
  try {
    return new URL(safe, `${repository}docs/`).href;
  } catch {
    return undefined;
  }
}
const components: Components = {
  h1: ({ children, id }) => (
    <h2 id={id} tabIndex={-1}>
      {children}
    </h2>
  ),
  h2: ({ children, id }) => (
    <h3 id={id} tabIndex={-1}>
      {children}
    </h3>
  ),
  h3: ({ children, id }) => (
    <h4 id={id} tabIndex={-1}>
      {children}
    </h4>
  ),
  a: ({ children, href }) => {
    const target = guideHref(href);
    if (!target) return <span>{children}</span>;
    return target.startsWith('/help#') ? (
      <Link to={target}>{children}</Link>
    ) : (
      <a href={target} target="_blank" rel="noopener noreferrer">
        {children}
        <span aria-hidden="true"> ↗</span>
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  },
  table: ({ children }) => (
    <div
      className="table-scroll help-table"
      role="region"
      aria-label="User guide table"
      tabIndex={0}
    >
      <table>{children}</table>
    </div>
  ),
  img: () => null,
};

export function GuideContent({ source }: { source: string }) {
  const article = useRef<HTMLElement>(null);
  const { hash } = useLocation();
  useEffect(() => {
    let id: string;
    try {
      id = decodeURIComponent(hash.slice(1));
    } catch {
      return;
    }
    if (!id.startsWith(prefix)) return;
    const target = document.getElementById(id);
    if (target && article.current?.contains(target)) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }
  }, [hash, source]);
  return (
    <article className="panel help-content" ref={article} aria-label="Application user guide">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeSlug, { prefix }]]}
        components={components}
        skipHtml
      >
        {source}
      </Markdown>
    </article>
  );
}

export function HelpPage() {
  return (
    <div className="help-page">
      <PageTitle
        title="Help"
        description="Learn how to upload, review, approve and compare your documents."
      />
      <GuideContent source={guide} />
    </div>
  );
}
