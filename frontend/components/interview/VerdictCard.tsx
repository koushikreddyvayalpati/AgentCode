'use client'

import type { InterviewSession } from '@/lib/api'
import ShareVerdict from '@/components/interview/ShareVerdict'
import TranscriptDownload from '@/components/interview/TranscriptDownload'

interface Props { session: InterviewSession }

// Verdicts use CSS semantic vars so colours adapt between light and dark themes
const verdictConfig = {
  strong_hire: { label: 'STRONG HIRE', colorVar: 'var(--green)',  borderVar: 'var(--green-border)',  bgVar: 'var(--green-dim)' },
  hire:        { label: 'HIRE',        colorVar: 'var(--green)',  borderVar: 'var(--green-border)',  bgVar: 'var(--green-dim)' },
  borderline:  { label: 'BORDERLINE',  colorVar: 'var(--yellow)', borderVar: 'var(--yellow-border)', bgVar: 'var(--yellow-dim)' },
  no_hire:     { label: 'NO HIRE',     colorVar: 'var(--red)',    borderVar: 'var(--red-border)',    bgVar: 'var(--red-dim)' },
} as const

export default function VerdictCard({ session }: Props) {
  const verdict = session.verdict as keyof typeof verdictConfig | undefined
  const config  = verdict ? verdictConfig[verdict] : verdictConfig.borderline
  const score   = session.final_score ?? 0

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Verdict header */}
      <div
        className="border p-8 text-center"
        style={{ borderColor: config.borderVar, background: config.bgVar }}
      >
        <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-3">
          interview verdict
        </div>
        <div className="text-3xl font-semibold tracking-tight mb-4" style={{ color: config.colorVar }}>
          {config.label}
        </div>
        <div className="text-5xl font-bold text-[var(--black)]">{score}</div>
        <div className="text-[10px] text-[var(--text-3)] mt-1 uppercase tracking-widest">/ 100 points</div>
      </div>

      {/* Verdict reasoning */}
      {session.verdict_reason && (
        <div className="border border-[var(--border)] bg-[var(--surface-1)] p-5">
          <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-3">
            verdict reasoning
          </div>
          <p className="text-xs text-[var(--text-2)] leading-relaxed whitespace-pre-wrap">
            {session.verdict_reason}
          </p>
        </div>
      )}

      {/* Dimension scores */}
      {session.dimension_scores && Object.keys(session.dimension_scores).length > 0 && (
        <div className="border border-[var(--border)] bg-[var(--surface-1)] p-5">
          <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-4">
            dimension scores
          </div>
          <div className="space-y-3">
            {Object.entries(session.dimension_scores).map(([dim, dimScore]) => (
              <div key={dim}>
                <div className="flex justify-between text-[10px] mb-1.5">
                  <span className="text-[var(--text-2)]">{dim.replace(/_/g, ' ')}</span>
                  <span className={`font-mono tabular-nums ${
                    dimScore >= 80 ? 'text-[var(--green)]' : dimScore >= 60 ? 'text-[var(--yellow)]' : 'text-[var(--red)]'
                  }`}>{dimScore}</span>
                </div>
                <div className="h-px bg-[var(--border)]">
                  <div
                    className={`h-px transition-all duration-500 ${
                      dimScore >= 80 ? 'bg-[var(--green)]' : dimScore >= 60 ? 'bg-[var(--yellow)]' : 'bg-[var(--red)]'
                    }`}
                    style={{ width: `${dimScore}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Download transcript — Markdown for sharing/reading, JSON for raw data */}
      <TranscriptDownload sessionId={session.id} />

      {/* Share row — flag-gated growth lever. Pulls problem title from the
          session if the API returns it; falls back to a generic label. */}
      <ShareVerdict
        score={score}
        verdict={verdict ?? 'borderline'}
        problemTitle={(session as { problem_title?: string }).problem_title ?? 'an AgentCode problem'}
      />

      <div className="flex gap-3">
        <a href="/problems"    className="btn-ghost   flex-1 text-center justify-center">practice more →</a>
        <a href="/leaderboard" className="btn-primary flex-1 text-center justify-center">view leaderboard →</a>
      </div>
    </div>
  )
}
