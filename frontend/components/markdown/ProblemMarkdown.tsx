'use client'

import ReactMarkdown from 'react-markdown'

interface Props { src: string }

/**
 * Isolated so ProblemDetail can lazy-load react-markdown (~40 kb gzip) only when
 * a markdown tab is first rendered. All colours use CSS variables so they adapt to
 * both light and dark mode automatically.
 */
export default function ProblemMarkdown({ src }: Props) {
  return (
    <ReactMarkdown
      components={{
        h1: ({ children }) => (
          <h1 className="text-sm font-bold text-[var(--black)] mt-6 mb-2 first:mt-0">{children}</h1>
        ),
        h2: ({ children }) => (
          <h2 className="text-[11px] font-bold text-[var(--text-2)] mt-5 mb-2 uppercase tracking-wider border-b border-[var(--border)] pb-1">{children}</h2>
        ),
        h3: ({ children }) => (
          <h3 className="text-xs font-semibold text-[var(--text)] mt-4 mb-1">{children}</h3>
        ),
        p: ({ children }) => (
          <p className="text-[13px] text-[var(--text)] leading-[1.75] mb-3">{children}</p>
        ),
        ul: ({ children }) => <ul className="mb-3 space-y-1.5 pl-1">{children}</ul>,
        ol: ({ children }) => <ol className="mb-3 space-y-1.5 list-decimal list-inside">{children}</ol>,
        li: ({ children }) => (
          <li className="text-[13px] text-[var(--text)] leading-relaxed flex gap-2">
            <span className="text-[var(--text-3)] flex-shrink-0 mt-1 text-xs">–</span>
            <span>{children}</span>
          </li>
        ),
        code: ({ inline, children }: { inline?: boolean; children?: React.ReactNode }) =>
          inline ? (
            <code className="px-1.5 py-0.5 text-[11px] text-[var(--text)] bg-[var(--surface-2)] border border-[var(--border)] rounded-sm">
              {children}
            </code>
          ) : (
            <code className="text-[11px] text-[var(--text)]">{children}</code>
          ),
        pre: ({ children }) => (
          <pre className="my-3 p-4 bg-[var(--surface-2)] border border-[var(--border)] overflow-x-auto text-[12px] text-[var(--text)] leading-relaxed rounded-sm">
            {children}
          </pre>
        ),
        blockquote: ({ children }) => (
          <blockquote className="border-l-2 border-[var(--border-2)] pl-4 my-3 text-sm text-[var(--text-2)] italic">
            {children}
          </blockquote>
        ),
        strong: ({ children }) => (
          <strong className="text-[var(--black)] font-semibold">{children}</strong>
        ),
        hr: () => <hr className="border-[var(--border)] my-5" />,
      }}
    >
      {src}
    </ReactMarkdown>
  )
}
