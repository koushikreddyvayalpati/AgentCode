'use client'

import { memo } from 'react'

interface Props { text: string }

const FeedbackStream = memo(function FeedbackStream({ text }: Props) {
  return (
    <div className="bg-[var(--surface-1)] p-4 animate-fade-in border-b border-[var(--border)]">
      <div className="flex items-center gap-2 mb-3">
        <span className="spinner" />
        <span className="text-[11px] text-[var(--text-3)]">evaluating with Claude...</span>
      </div>
      {text ? (
        <p className="text-xs text-[var(--text-2)] leading-relaxed whitespace-pre-wrap">
          {text}
          <span className="inline-block w-1.5 h-3 bg-[var(--border-2)] ml-0.5 animate-pulse" />
        </p>
      ) : (
        <p className="text-xs text-[var(--text-3)]">waiting for response...</p>
      )}
    </div>
  )
})

export default FeedbackStream
