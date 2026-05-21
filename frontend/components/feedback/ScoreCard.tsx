'use client'

import { memo } from 'react'
import type { Submission } from '@/lib/api'

interface Props { submission: Submission; avgScore?: number; attemptCount?: number }

function scoreColor(n: number) {
  return n >= 80 ? 'var(--green)' : n >= 60 ? 'var(--yellow)' : 'var(--red)'
}
function scoreClass(n: number) {
  return n >= 80 ? 'bg-[var(--green)]' : n >= 60 ? 'bg-[var(--yellow)]' : 'bg-[var(--red)]'
}
function scoreText(n: number) {
  return n >= 80 ? 'text-[var(--green)]' : n >= 60 ? 'text-[var(--yellow)]' : 'text-[var(--red)]'
}

const RubricRow = memo(function RubricRow({ criterion, cScore }: { criterion: string; cScore: number }) {
  return (
    <div className="flex items-center gap-3">
      <div className="w-32 text-[10px] text-[var(--text-3)] truncate capitalize">
        {criterion.replace(/_/g, ' ')}
      </div>
      <div className="flex-1 h-px bg-[var(--border)] relative">
        <div className={`h-px absolute inset-y-0 left-0 transition-all duration-500 ${scoreClass(cScore)}`} style={{ width: `${cScore}%` }} />
      </div>
      <div className={`w-7 text-[10px] text-right tabular-nums ${scoreText(cScore)}`}>{cScore}</div>
    </div>
  )
})

const ScoreCard = memo(function ScoreCard({ submission, avgScore, attemptCount }: Props) {
  const score    = submission.score ?? 0
  const isPassed = submission.status === 'pass'
  const diff     = avgScore && avgScore > 0 ? Math.round(score - avgScore) : null

  return (
    <div className="bg-[var(--surface)] animate-fade-up">
      {/* Score header */}
      <div className="px-5 py-4 flex items-end justify-between border-b border-[var(--border)]">
        <div>
          <div className="text-4xl font-semibold tracking-tight" style={{ color: scoreColor(score) }}>
            {score}
          </div>
          <div className="text-[10px] text-[var(--text-3)] mt-0.5">/ 100 points</div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className={`text-xs px-2 py-1 border ${
            isPassed
              ? 'border-[var(--green-border)] text-[var(--green)] bg-[var(--green-dim)]'
              : 'border-[var(--red-border)]  text-[var(--red)]   bg-[var(--red-dim)]'
          }`}>
            {isPassed ? 'pass' : 'fail'}
          </span>
          {diff !== null && (
            <span className={`text-[9px] tabular-nums ${diff >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'}`}>
              {diff >= 0 ? `+${diff}` : diff} vs avg{attemptCount ? ` (${attemptCount.toLocaleString()} attempts)` : ''}
            </span>
          )}
        </div>
      </div>

      {/* Score bar */}
      <div className="px-5 py-3 border-b border-[var(--border)]">
        <div className="h-1 bg-[var(--surface-2)] w-full">
          <div className={`h-1 transition-all duration-500 ${scoreClass(score)}`} style={{ width: `${score}%` }} />
        </div>
      </div>

      {/* Rubric breakdown */}
      {submission.rubric_scores && Object.keys(submission.rubric_scores).length > 0 && (
        <div className="px-5 py-4 border-b border-[var(--border)]">
          <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-3">rubric breakdown</div>
          <div className="space-y-2.5">
            {Object.entries(submission.rubric_scores).map(([k, v]) => (
              <RubricRow key={k} criterion={k} cScore={v} />
            ))}
          </div>
        </div>
      )}

      {/* Feedback */}
      {submission.feedback && (
        <div className="px-5 py-4 border-b border-[var(--border)]">
          <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-3">feedback</div>
          <p className="text-xs text-[var(--text-2)] leading-relaxed whitespace-pre-wrap">
            {submission.feedback}
          </p>
        </div>
      )}

      {/* Strengths + Gaps */}
      {(submission.strengths?.length || submission.gaps?.length) ? (
        <div className="px-5 py-4 grid grid-cols-2 gap-6 border-b border-[var(--border)]">
          {submission.strengths && submission.strengths.length > 0 && (
            <div>
              <div className="text-[10px] text-[var(--green)] uppercase tracking-widest mb-2">strengths</div>
              <ul className="space-y-1.5">
                {submission.strengths.map((s, i) => (
                  <li key={i} className="text-[11px] text-[var(--text-2)] flex gap-1.5">
                    <span className="text-[var(--green)]">+</span><span>{s}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {submission.gaps && submission.gaps.length > 0 && (
            <div>
              <div className="text-[10px] text-[var(--red)] uppercase tracking-widest mb-2">gaps</div>
              <ul className="space-y-1.5">
                {submission.gaps.map((g, i) => (
                  <li key={i} className="text-[11px] text-[var(--text-2)] flex gap-1.5">
                    <span className="text-[var(--red)]">−</span><span>{g}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : null}

      {/* Model comparison */}
      {submission.model_comparison && (
        <div className="px-5 py-4 bg-[var(--surface-1)]">
          <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-2">
            what a strong answer includes
          </div>
          <p className="text-[11px] text-[var(--text-2)] leading-relaxed">
            {submission.model_comparison}
          </p>
        </div>
      )}
    </div>
  )
})

export default ScoreCard
