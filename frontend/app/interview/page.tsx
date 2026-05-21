'use client'

/**
 * Interview index — pre-interview landing.
 *
 * Goals after BA review:
 *   1. Remove the rubric-bar verdict mockup (anti-sales — same pattern that
 *      hurt the marketing landing). Replace with a single human "what you
 *      walk away with" line.
 *   2. Add a real "what to expect" onboarding card so first-time candidates
 *      know it's a no-hint, time-boxed simulation.
 *   3. Filters: difficulty + category, not just company. Real candidates
 *      filter by topic.
 *   4. Active design tokens — no more bordered terminal labels for prose.
 */

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { problems as problemsApi, type ProblemListItem } from '@/lib/api'

const COMPANIES   = ['All', 'Anthropic', 'OpenAI', 'Google', 'Microsoft', 'Meta', 'Amazon']
const DIFFICULTIES = ['All', 'easy', 'medium', 'hard'] as const
type Difficulty = typeof DIFFICULTIES[number]

const DIFF_COLOR: Record<string, string> = {
  easy: 'var(--green)', medium: 'var(--yellow)', hard: 'var(--red)',
}
const DIFF_DIM: Record<string, { bg: string; text: string; border: string }> = {
  easy:   { bg: 'var(--green-dim)',  text: 'var(--green)',  border: 'var(--green-border)' },
  medium: { bg: 'var(--yellow-dim)', text: 'var(--yellow)', border: 'var(--yellow-border)' },
  hard:   { bg: 'var(--red-dim)',    text: 'var(--red)',    border: 'var(--red-border)' },
}

// What the user walks away with — replaces the previous "76 HIRE" rubric card.
// Outcome-led copy, no mock score numbers.
const WHAT_YOU_GET = [
  { title: 'Hire / no-hire verdict', desc: 'Calibrated against senior-engineer rubrics. No "good job"s.' },
  { title: 'Per-dimension breakdown', desc: 'Technical depth · communication · trade-off reasoning · production thinking.' },
  { title: 'Specific feedback',       desc: 'Actionable critique — "you missed the consistency window in the conflict path."' },
  { title: 'Replayable transcript',   desc: 'Re-read your full session, see where the interviewer pushed back.' },
]

// Bullet list shown on the side panel — tells first-time candidates what to expect
// before they click into a problem. Real-interview parallels make it feel serious.
const WHAT_TO_EXPECT = [
  'Claude plays the interviewer — probing follow-ups, no hints',
  'Four timed phases: clarification → answer → deep dive → wrap-up',
  '45 minutes total · clock starts when you Begin',
  'Practice mode lets you ask for nudges (recorded on verdict)',
  'Voice in/out supported on Pro',
]

export default function InterviewIndexPage() {
  const [allProblems, setAllProblems] = useState<ProblemListItem[]>([])
  const [company,    setCompany]      = useState('All')
  const [difficulty, setDifficulty]   = useState<Difficulty>('All')
  const [search,     setSearch]       = useState('')
  const [loading,    setLoading]      = useState(true)

  useEffect(() => {
    problemsApi.list({ limit: 50 })
      .then(d => setAllProblems(d.problems))
      .catch(console.error)
      .finally(() => setLoading(false))
  }, [])

  const filtered = allProblems.filter(p => {
    if (company !== 'All' && !p.company_tags?.some(t => t.toLowerCase() === company.toLowerCase())) {
      return false
    }
    if (difficulty !== 'All' && p.difficulty !== difficulty) return false
    if (search && !p.title.toLowerCase().includes(search.toLowerCase())) return false
    return true
  })

  return (
    <div
      className="flex bg-[var(--surface)]"
      style={{ minHeight: 'calc(100vh - 49px)' }}
    >

      {/* ── LEFT: Hero + onboarding (always visible on desktop) ──────────── */}
      <aside className="hidden lg:flex flex-col w-[420px] shrink-0 border-r border-[var(--border)] overflow-y-auto bg-[var(--surface-1)]">
        <div className="px-6 py-8">
          <div className="inline-flex items-center gap-2 mb-5 text-xs font-medium text-[var(--brand)] border border-[var(--brand-border)] px-3 py-1 bg-[var(--brand-soft)] rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand)] inline-block" aria-hidden="true" />
            Pro · AI Interview Simulator
          </div>

          <h1 className="text-2xl md:text-3xl font-semibold tracking-tight leading-tight mb-3">
            Practice at <span style={{ color: 'var(--brand)' }}>Anthropic, OpenAI, DeepMind</span> caliber.
          </h1>

          <p className="text-base text-[var(--text-2)] leading-relaxed mb-6">
            Claude plays the interviewer. Probing follow-ups, timed phases, and a
            calibrated hire / no-hire verdict at the end.
          </p>

          {/* What to expect — first-timer onboarding */}
          <div className="card card-body shadow-sm mb-6">
            <h2 className="text-sm font-semibold mb-3">What to expect</h2>
            <ul className="space-y-2">
              {WHAT_TO_EXPECT.map((line) => (
                <li key={line} className="text-sm text-[var(--text-2)] flex items-start gap-2">
                  <span aria-hidden="true" style={{ color: 'var(--brand)' }} className="mt-0.5 flex-shrink-0">→</span>
                  {line}
                </li>
              ))}
            </ul>
          </div>

          {/* What you walk away with — outcome-led, no mock score bars */}
          <div className="card card-body shadow-sm">
            <h2 className="text-sm font-semibold mb-3">What you walk away with</h2>
            <ul className="space-y-3">
              {WHAT_YOU_GET.map(item => (
                <li key={item.title}>
                  <div className="text-sm font-medium text-[var(--text)] mb-0.5 flex items-center gap-2">
                    <span aria-hidden="true" style={{ color: 'var(--brand)' }}>✓</span>
                    {item.title}
                  </div>
                  <p className="text-xs text-[var(--text-3)] pl-5 leading-relaxed">{item.desc}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </aside>

      {/* ── RIGHT: Filters + problem picker ──────────────────────────────── */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">

        {/* Mobile hero */}
        <div className="lg:hidden px-5 py-4 border-b border-[var(--border)] bg-[var(--surface-1)]">
          <h1 className="text-xl font-semibold mb-1">AI Interview Simulator</h1>
          <p className="text-sm text-[var(--text-3)]">
            Claude plays the interviewer · hire/no-hire verdict · 45 min sessions
          </p>
        </div>

        {/* Filter bar */}
        <div className="px-5 py-4 border-b border-[var(--border)] bg-[var(--surface)] shrink-0 space-y-3">
          {/* Search */}
          <div>
            <label htmlFor="iv-search" className="sr-only">Search interviews</label>
            <input
              id="iv-search"
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search problems by title…"
              className="w-full text-sm bg-[var(--surface-1)] border border-[var(--border)] rounded-md px-3 py-2 text-[var(--text)] placeholder:text-[var(--text-3)] focus:outline-none focus:ring-2 focus:ring-[var(--brand)] focus:border-transparent"
            />
          </div>

          {/* Difficulty pills */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-mono uppercase tracking-widest text-[var(--text-3)] mr-1">Difficulty</span>
            {DIFFICULTIES.map(d => (
              <button
                key={d}
                onClick={() => setDifficulty(d)}
                className={`text-xs px-3 py-1.5 rounded-md border transition-colors capitalize ${
                  difficulty === d
                    ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'border-[var(--border)] text-[var(--text-3)] hover:text-[var(--text)] hover:border-[var(--border-2)]'
                }`}
                aria-pressed={difficulty === d}
              >
                {d}
              </button>
            ))}
          </div>

          {/* Company pills */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-mono uppercase tracking-widest text-[var(--text-3)] mr-1">Company</span>
            {COMPANIES.map(co => (
              <button
                key={co}
                onClick={() => setCompany(co)}
                className={`text-xs px-3 py-1.5 rounded-md border transition-colors ${
                  company === co
                    ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'border-[var(--border)] text-[var(--text-3)] hover:text-[var(--text)] hover:border-[var(--border-2)]'
                }`}
                aria-pressed={company === co}
              >
                {co}
              </button>
            ))}
          </div>
        </div>

        {/* Result count */}
        <div className="px-5 py-2 border-b border-[var(--border)] bg-[var(--surface-1)] shrink-0 flex items-center justify-between">
          <span className="text-xs text-[var(--text-3)]">
            {loading ? 'Loading…' : `${filtered.length} interview${filtered.length !== 1 ? 's' : ''} available`}
          </span>
          <span className="text-xs text-[var(--text-3)]">45 min · voice on Pro</span>
        </div>

        {/* Problem list */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="divide-y divide-[var(--border)]">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="flex items-center gap-4 px-5 py-4 animate-pulse">
                  <div className="h-3 w-3 bg-[var(--surface-3)] rounded-full shrink-0" />
                  <div className="flex-1 h-3 bg-[var(--surface-3)] rounded max-w-xs" />
                  <div className="h-3 w-12 bg-[var(--surface-3)] rounded" />
                </div>
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="empty-state">
              <h3>No interviews match your filters</h3>
              <p>Try clearing a filter or searching for a different keyword.</p>
              <button
                onClick={() => { setCompany('All'); setDifficulty('All'); setSearch('') }}
                className="btn-secondary btn-sm"
              >
                Clear all filters
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {filtered.map(p => {
                const dim = DIFF_DIM[p.difficulty] ?? DIFF_DIM.easy
                return (
                  <li key={p.id}>
                    <Link
                      href={`/interview/${p.slug}`}
                      className="flex items-center gap-3 px-5 py-4 border-l-2 hover:bg-[var(--surface-1)] transition-colors group"
                      style={{ borderLeftColor: DIFF_COLOR[p.difficulty] ?? 'transparent' }}
                    >
                      <span
                        className="text-[10px] font-mono uppercase tracking-widest px-1.5 py-0.5 border rounded-sm shrink-0 w-16 text-center"
                        style={{ color: dim.text, background: dim.bg, borderColor: dim.border }}
                      >
                        {p.difficulty}
                      </span>

                      <div className="flex-1 min-w-0">
                        <div className="text-sm text-[var(--text)] group-hover:text-[var(--brand)] transition-colors truncate font-medium">
                          {p.title}
                        </div>
                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                          <span className="text-xs text-[var(--text-3)]">{p.category.replace(/_/g, ' ')}</span>
                          {p.company_tags?.slice(0, 2).map(tag => (
                            <span key={tag} className="text-[10px] font-mono border border-[var(--border)] px-1.5 py-px text-[var(--text-3)] bg-[var(--surface-2)] rounded-sm">
                              {tag}
                            </span>
                          ))}
                          {p.tier_required === 'pro' && (
                            <span className="text-[10px] font-mono uppercase tracking-widest border border-[var(--brand-border)] text-[var(--brand)] bg-[var(--brand-soft)] px-1.5 py-px rounded-sm">
                              Pro
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-3">
                        {p.avg_score > 0 ? (
                          <div className="text-right">
                            <div className={`text-base font-semibold tabular-nums ${
                              p.avg_score >= 70 ? 'text-[var(--green)]' :
                              p.avg_score >= 50 ? 'text-[var(--yellow)]' : 'text-[var(--red)]'
                            }`}>{Math.round(p.avg_score)}</div>
                            <div className="text-[10px] text-[var(--text-3)] uppercase tracking-wider">avg</div>
                          </div>
                        ) : (
                          <span className="text-sm text-[var(--text-3)] w-8 text-right">—</span>
                        )}
                        <span className="text-[var(--text-3)] group-hover:text-[var(--brand)] transition-colors" aria-hidden="true">→</span>
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        {/* Footer hint */}
        <div className="shrink-0 px-5 py-3 border-t border-[var(--border)] bg-[var(--surface-1)] text-xs text-[var(--text-3)]">
          Pick a problem — 2 min to read, then the clock starts. You can switch to Practice mode for nudges.
        </div>
      </div>
    </div>
  )
}
