'use client'

import { memo } from 'react'
import { getQualitySignal } from '@/lib/problemAnswerMetrics'

interface Props {
  metricLen: number
  problemType: string
}

/**
 * Isolated + memoized: only re-renders when deferred length catches up,
 * not on every keystroke — keeps the problem pane + Monaco from competing for main-thread time.
 */
const ProblemTypingChrome = memo(function ProblemTypingChrome({ metricLen, problemType }: Props) {
  const quality = getQualitySignal(metricLen, problemType)

  if (metricLen <= 0) return null

  return (
    <span
      className="text-[10px] px-1.5 py-px border rounded-sm"
      style={{ color: quality.color, borderColor: `${quality.color}44` }}
      aria-live="polite"
    >
      {quality.label}
    </span>
  )
})

export default ProblemTypingChrome
