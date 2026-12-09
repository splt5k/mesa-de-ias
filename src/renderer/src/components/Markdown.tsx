import { Children, isValidElement, memo, useMemo, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { highlight } from '../lib/highlight';
import { Icon } from './Icon';

function nodeText(n: ReactNode): string {
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(nodeText).join('');
  if (isValidElement(n)) return nodeText((n as ReactElement<{ children?: ReactNode }>).props.children);
  return '';
}

export function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const tokens = useMemo(() => highlight(code, lang), [code, lang]);
  return (
    <div className="group my-2 overflow-hidden rounded-md border border-line bg-bg-0">
      <div className="flex items-center justify-between border-b border-line bg-bg-2 px-2.5 py-1 text-[11px] text-ink-faint">
        <span className="font-mono">{lang || 'texto'}</span>
        <button type="button" className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-bg-4 hover:text-ink" onClick={() => void copyText(code, 'Código copiado.')}>
          <Icon name="copy" size={12} /> Copiar código
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[12.5px] leading-relaxed">
        <code>{tokens.map((t, i) => (t.cls ? <span key={i} className={t.cls}>{t.text}</span> : t.text))}</code>
      </pre>
    </div>
  );
}

const components: Components = {
  pre({ children }) {
    const child = Children.toArray(children)[0];
    if (isValidElement(child)) {
      const props = (child as ReactElement<{ className?: string; children?: ReactNode }>).props;
      const lang = /language-([\w-]+)/.exec(props.className ?? '')?.[1] ?? '';
      return <CodeBlock code={nodeText(props.children).replace(/\n$/, '')} lang={lang} />;
    }
    return <pre>{children}</pre>;
  },
  code({ className, children }) {
    return <code className={className ?? 'inline'}>{children}</code>;
  },
  a({ href, children }) {
    return (
      <a
        href={href}
        onClick={(e) => {
          e.preventDefault();
          if (href && /^https?:\/\//i.test(href)) void api().openExternal(href);
        }}
      >
        {children}
      </a>
    );
  },
  table({ children }) {
    return <div className="tbl"><table>{children}</table></div>;
  },
  img({ alt }) {
    return <span className="text-ink-faint">[imagem: {alt ?? ''}]</span>;
  }
};

export const Markdown = memo(function Markdown({ text, className = '' }: { text: string; className?: string }) {
  return (
    <div className={`md ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
    </div>
  );
});
