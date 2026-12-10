'use client'

import { memo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

const components: Components = {
  h1: ({ children }) => <h2 className="mt-6 mb-3 text-lg font-semibold first:mt-0">{children}</h2>,
  h2: ({ children }) => <h3 className="mt-6 mb-2 border-b border-[var(--border)] pb-2 text-base font-semibold first:mt-0">{children}</h3>,
  h3: ({ children }) => <h4 className="mt-4 mb-2 font-semibold first:mt-0">{children}</h4>,
  p: ({ children }) => <p className="mb-3 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="mb-3 list-disc space-y-1 pl-6 last:mb-0">{children}</ul>,
  ol: ({ start, children }) => <ol start={start} className="mb-3 list-decimal space-y-1 pl-6 last:mb-0">{children}</ol>,
  li: ({ children }) => <li className="marker:text-[var(--text-3)] [&>ol]:mt-1 [&>ul]:mt-1">{children}</li>,
  pre: ({ children }) => (
    <pre tabIndex={0} className="my-3 overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs leading-relaxed first:mt-0 last:mb-0">
      {children}
    </pre>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-3 border-l-2 border-[var(--border-2)] pl-4 text-[var(--text-2)]">{children}</blockquote>
  ),
  a: ({ href, children }) => href
    ? <a href={href} className="font-medium text-[var(--brand)] underline underline-offset-2">{children}</a>
    : <>{children}</>,
  table: ({ children }) => (
    <div tabIndex={0} className="my-3 overflow-x-auto rounded-md border border-[var(--border)]">
      <table className="w-full border-collapse text-left text-[0.95em]">{children}</table>
    </div>
  ),
  th: ({ children }) => <th scope="col" className="bg-[var(--surface-2)] px-3 py-2 font-semibold">{children}</th>,
  td: ({ children }) => <td className="border-t border-[var(--border)] px-3 py-2 align-top">{children}</td>,
  hr: () => <hr className="my-5 border-[var(--border)]" />,
}

const markdownPlugins = [remarkGfm]
const generatedDisallowedElements = ['a', 'img']

export default memo(function ProblemMarkdown({ src, generated = false }: { src: string; generated?: boolean }) {
  return (
    <div className="min-w-0 text-sm leading-6 text-[var(--text)] [overflow-wrap:anywhere] [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-[var(--surface-2)] [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:text-[0.9em]">
      <ReactMarkdown
        components={components}
        remarkPlugins={markdownPlugins}
        skipHtml={generated}
        disallowedElements={generated ? generatedDisallowedElements : undefined}
        unwrapDisallowed={generated}
      >
        {src}
      </ReactMarkdown>
    </div>
  )
})
