'use client'

import Link from 'next/link'
import { memo, useMemo, useEffect, useState } from 'react'
import type { ProblemListItem } from '@/lib/api'
import CompanyChip from './CompanyChip'

interface Props { problems: ProblemListItem[] }

const CATEGORY: Record<string, string> = {
  react_agent:        'ReAct',
  tool_use:           'Tool Use',
  prompt_engineering: 'Prompting',
  memory_systems:     'Memory',
  multi_agent:        'Multi-Agent',
  evaluation:         'Eval',
  safety_guardrails:  'Safety',
  production_scaling: 'Scaling',
  rag:                'RAG',
  workflow_design:    'Workflow',
}

const TYPE_LABEL: Record<string, string> = {
  debug:    'Debug',
  build:    'Build',
  design:   'Design',
  optimize: 'Optimize',
}

const DIFF_COLOR: Record<string, string> = {
  easy:   'var(--green)',
  medium: 'var(--yellow)',
  hard:   'var(--red)',
}


const DiffDot = memo(function DiffDot({ d }: { d: string }) {
  return (
    <span
      className="inline-block w-2 h-2 rounded-full flex-shrink-0"
      role="img"
      aria-label={`${d} difficulty`}
      style={{ background: DIFF_COLOR[d] ?? 'var(--text-3)' }}
    />
  )
})

const ScoreBadge = memo(function ScoreBadge({ score }: { score: number }) {
  if (score === 0) return <span className="text-[var(--text-3)] text-xs">—</span>
  const color = score >= 70 ? 'var(--green)' : score >= 50 ? 'var(--yellow)' : 'var(--red)'
  return <span className="text-xs tabular-nums" style={{ color }}>{Math.round(score)}</span>
})

const GRID_COLS = 'grid-cols-[1.5rem_minmax(0,1fr)_3rem] sm:grid-cols-[2.25rem_minmax(0,1fr)_5.25rem_5.25rem_4.75rem_3rem]'

const ProblemRow = memo(function ProblemRow({ p, i, interview }: { p: ProblemListItem; i: number; interview: boolean }) {
  return (
    <Link
      href={`/${interview ? 'interview' : 'problems'}/${encodeURIComponent(p.slug)}`}
      prefetch={interview ? false : undefined}
      className={`grid ${GRID_COLS} px-3 py-2 sm:px-4 items-center transition-colors group cursor-pointer border-b border-[var(--border)] border-l-2 last:border-b-0 hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--blue)] ${p.solved ? 'bg-[var(--green-dim)]' : ''}`}
      style={{ borderLeftColor: DIFF_COLOR[p.difficulty] ?? 'var(--border)' }}
    >
      <div className="text-xs text-[var(--text-3)] tabular-nums">
        {String(i + 1).padStart(2, '0')}
      </div>

      <div className="min-w-0 pr-3">
        {/* Single-line layout: diff-dot · title · PRO/✓ · company chips.
            Companies now sit inline so each row is one line tall — saves
            ~20px per row × N rows. `min-w-0` on the title lets it truncate
            instead of pushing chips off-screen. */}
        <div className="flex items-center gap-2 min-w-0">
          <DiffDot d={p.difficulty} />
          <span className="text-sm text-[var(--text)] group-hover:text-[var(--black)] transition-colors truncate min-w-0">
            {p.title}
          </span>
          {p.tier_required !== 'free' && (
            <span className="flex-shrink-0 text-[9px] px-1 py-px border tag-pro">PRO</span>
          )}
          {p.solved === true && (
            <span className="flex-shrink-0 text-[var(--green)] text-[10px]" aria-label={interview ? 'Solved in practice' : 'Solved'}>✓</span>
          )}
          {p.company_tags?.length > 0 && (
            <span className="hidden lg:flex items-center gap-1 flex-shrink-0 ml-1">
              {p.company_tags.slice(0, 3).map(t => <CompanyChip key={t} name={t} />)}
              {p.company_tags.length > 3 && (
                <span
                  className="text-[9px] text-[var(--text-3)] tabular-nums"
                  title={p.company_tags.slice(3).join(', ')}
                >
                  +{p.company_tags.length - 3}
                </span>
              )}
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate pl-4 text-[10px] text-[var(--text-3)] sm:hidden">
          {TYPE_LABEL[p.problem_type] ?? p.problem_type} · {CATEGORY[p.category] ?? p.category}
          {p.company_tags?.length > 0 && ` · ${p.company_tags.join(', ')}`}
        </p>
        {p.company_tags?.length > 0 && (
          <p className="mt-0.5 hidden truncate pl-4 text-[10px] text-[var(--text-3)] sm:block lg:hidden">
            {p.company_tags.join(', ')}
          </p>
        )}
      </div>

      <div className="hidden sm:block text-[11px] text-[var(--text-2)]">{TYPE_LABEL[p.problem_type] ?? p.problem_type}</div>
      <div className="hidden sm:block text-[11px] text-[var(--text-2)]">{CATEGORY[p.category] ?? p.category}</div>
      <div className="hidden sm:block text-xs text-[var(--text-3)] tabular-nums">
        {p.attempt_count > 0 ? p.attempt_count.toLocaleString() : '—'}
      </div>
      <div className="text-right">
        {interview
          ? <span className="text-xs tabular-nums text-[var(--text-2)]">{p.best_score ?? '—'}</span>
          : <ScoreBadge score={p.avg_score} />}
      </div>
    </Link>
  )
})

export function ProblemTable({ problems, interview = false, offset = 0 }: Props & { interview?: boolean; offset?: number }) {
  return (
    <>
      <div className="border border-[var(--border)] rounded-lg bg-[var(--surface-1)] overflow-hidden" style={{ boxShadow: 'var(--shadow)' }}>
        <div className={`grid ${GRID_COLS} px-3 py-2.5 sm:px-4 text-[10px] uppercase tracking-widest text-[var(--text-3)] bg-[var(--surface-2)] border-b border-[var(--border)] font-medium`}>
          <div>#</div>
          <div>{interview ? 'Question' : 'Problem'}</div>
          <div className="hidden sm:block">Type</div>
          <div className="hidden sm:block">Topic</div>
          <div className="hidden sm:block">Attempts</div>
          <div className="text-right">{interview ? 'Best' : 'Avg'}</div>
        </div>
        {problems.map((p, i) => <ProblemRow key={p.id} p={p} i={offset + i} interview={interview} />)}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-[var(--text-3)]">
        {(['easy', 'medium', 'hard'] as const).map(d => (
          <span key={d} className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: DIFF_COLOR[d] }} />
            {d}
          </span>
        ))}
        <span>{interview ? 'Attempts and best score are from problem practice.' : 'Avg = community average score (0–100)'}</span>
      </div>
    </>
  )
}

export default function ProblemList({ problems }: Props) {
  const stats = useMemo(() => {
    const solved = problems.filter(p => p.solved === true).length
    return {
      total:  problems.length,
      solved,
      easy:   problems.filter(p => p.difficulty === 'easy').length,
      medium: problems.filter(p => p.difficulty === 'medium').length,
      hard:   problems.filter(p => p.difficulty === 'hard').length,
      free:   problems.filter(p => p.tier_required === 'free').length,
      pro:    problems.filter(p => p.tier_required === 'pro').length,
      pct:    problems.length > 0 ? Math.round((solved / problems.length) * 100) : 0,
    }
  }, [problems])

  // First-run orientation — shown once until dismissed.
  // Uses localStorage so it persists across page loads and route changes.
  const [showOrientation, setShowOrientation] = useState(false)
  useEffect(() => {
    try {
      if (!localStorage.getItem('agentcode:oriented')) setShowOrientation(true)
    } catch { /* private-browsing */ }
  }, [])
  const dismissOrientation = () => {
    try { localStorage.setItem('agentcode:oriented', '1') } catch { /* quota */ }
    setShowOrientation(false)
  }

  if (stats.total === 0) {
    return (
      <div className="border border-[var(--border)] rounded-lg bg-[var(--surface)] py-16 px-6 text-center space-y-3">
        <p className="text-sm font-semibold text-[var(--black)]">No problems match this filter</p>
        <p className="text-xs text-[var(--text-3)]">Try removing a filter or searching for a different topic.</p>
        <a
          href="/problems"
          className="inline-block text-[11px] border border-[var(--border)] text-[var(--text-2)] hover:text-[var(--black)] px-4 py-2 transition-colors mt-2"
        >
          ← Clear filters
        </a>
      </div>
    )
  }

  return (
    <div className="space-y-4">

      {/* First-run orientation — shows once, dismissed to localStorage */}
      {showOrientation && (
        <div className="border border-[var(--blue-border)] bg-[var(--blue-dim)] px-5 py-4 animate-fade-in">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-2 min-w-0">
              <p className="text-[11px] font-semibold text-[var(--black)]">How AgentCode works</p>
              <ol className="space-y-1">
                {[
                  'Pick a problem below — easy → medium → hard',
                  'Write your answer in the editor (text or code)',
                  'Hit Submit → Claude evaluates in 4–8 s via AI rubric',
                  'Get a 0–100 score + detailed feedback · ≥ 70 = pass',
                ].map((step, i) => (
                  <li key={i} className="flex items-start gap-2 text-[11px] text-[var(--text-2)]">
                    <span className="text-[var(--blue)] flex-shrink-0 tabular-nums">{i + 1}.</span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </div>
            <button
              onClick={dismissOrientation}
              className="flex-shrink-0 text-[10px] text-[var(--text-3)] hover:text-[var(--black)] border border-[var(--border)] px-2 py-1 transition-colors"
              aria-label="Dismiss orientation"
            >
              got it ×
            </button>
          </div>
        </div>
      )}

      {/* Summary scorecard — grid of numeric tiles. Scales to more metrics
          without becoming a wall of comma-separated text. Each tile is
          token-driven so dark mode stays high-contrast automatically. */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {[
          { label: 'total',  value: stats.total,  tone: 'text-[var(--text)]'   },
          { label: 'easy',   value: stats.easy,   tone: 'text-[var(--green)]'  },
          { label: 'medium', value: stats.medium, tone: 'text-[var(--yellow)]' },
          { label: 'hard',   value: stats.hard,   tone: 'text-[var(--red)]'    },
          { label: 'free',   value: stats.free,   tone: 'text-[var(--text-2)]' },
          { label: 'pro',    value: stats.pro,    tone: 'text-[var(--purple)]' },
        ].map(t => (
          <div
            key={t.label}
            className="border border-[var(--border)] rounded-lg bg-[var(--surface-1)] px-3 py-2.5"
          >
            <div className={`text-lg font-bold tabular-nums leading-none ${t.tone}`}>{t.value}</div>
            <div className="text-[10px] uppercase tracking-widest text-[var(--text-3)] mt-1.5">{t.label}</div>
          </div>
        ))}
      </div>

      {/* Personal progress — only renders when the viewer has solved
          anything, so anonymous / new users don't see a 0% bar. */}
      {stats.solved > 0 && (
        <div className="border border-[var(--border)] rounded-lg bg-[var(--surface-1)] px-4 py-3">
          <div className="flex items-baseline justify-between mb-2 gap-3">
            <span className="text-[10px] uppercase tracking-widest text-[var(--text-3)]">your progress</span>
            <span className="text-sm tabular-nums" style={{ color: 'var(--green)' }}>
              <span className="font-bold">{stats.solved}</span>
              <span className="text-[var(--text-3)] font-normal"> / {stats.total} solved · {stats.pct}%</span>
            </span>
          </div>
          <div className="h-1.5 bg-[var(--surface-2)] rounded-full w-full overflow-hidden">
            <div className="h-full bg-[var(--green)] rounded-full transition-all duration-700" style={{ width: `${stats.pct}%` }} />
          </div>
        </div>
      )}

      <ProblemTable problems={problems} />
    </div>
  )
}
