'use client'

import { useRouter, usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useTransition } from 'react'
import { TRACK_COMPANIES } from '@/lib/api'

const CATEGORIES = [
  { value: '',                   label: 'All' },
  { value: 'react_agent',        label: 'ReAct' },
  { value: 'tool_use',           label: 'Tool Use' },
  { value: 'prompt_engineering', label: 'Prompting' },
  { value: 'memory_systems',     label: 'Memory' },
  { value: 'multi_agent',        label: 'Multi-Agent' },
  { value: 'evaluation',         label: 'Evaluation' },
  { value: 'safety_guardrails',  label: 'Safety' },
  { value: 'production_scaling', label: 'Scaling' },
  { value: 'rag',                label: 'RAG' },
  { value: 'workflow_design',    label: 'Workflow' },
]

const DIFFICULTIES = ['easy', 'medium', 'hard'] as const

const DIFF_TOKENS: Record<string, { bg: string; border: string; text: string; dot: string }> = {
  easy:   { bg: 'var(--green-dim)',  border: 'var(--green-border)',  text: 'var(--green)',  dot: 'var(--green)'  },
  medium: { bg: 'var(--yellow-dim)', border: 'var(--yellow-border)', text: 'var(--yellow)', dot: 'var(--yellow)' },
  hard:   { bg: 'var(--red-dim)',    border: 'var(--red-border)',    text: 'var(--red)',    dot: 'var(--red)'    },
}

export default function ProblemFiltersBar({ interview = false }: { interview?: boolean }) {
  const router       = useRouter()
  const pathname     = usePathname()
  const searchParams = useSearchParams()
  const [isPending, startTransition] = useTransition()

  const activeDifficulty = searchParams.get('difficulty') ?? ''
  const activeCategory   = searchParams.get('category')   ?? ''
  const activeSearch     = searchParams.get('search')     ?? ''
  const format = interview ? searchParams.get('type') ?? '' : ''
  const company = interview ? searchParams.get('company') ?? '' : ''
  const freeOnly = interview && searchParams.get('access') === 'free'
  const activeFilterCount = [activeDifficulty, activeCategory, activeSearch, format, company, freeOnly].filter(Boolean).length

  const buildHref = useCallback((overrides: Record<string, string>) => {
    const p = new URLSearchParams(searchParams.toString())
    if (interview) p.delete('page')
    for (const [k, v] of Object.entries(overrides)) {
      if (v) p.set(k, v)
      else   p.delete(k)
    }
    return `${pathname}${p.size ? '?' + p.toString() : ''}`
  }, [pathname, searchParams, interview])

  const navigate = useCallback((href: string) => {
    startTransition(() => router.push(href, interview ? { scroll: false } : undefined))
  }, [router, interview])

  const toggleDifficulty = (diff: string) =>
    navigate(buildHref({ difficulty: activeDifficulty === diff ? '' : diff }))

  const selectCategory = (cat: string) =>
    navigate(buildHref({ category: cat }))

  const clearAll = () => navigate(pathname)

  return (
    <div
      className="sticky top-[49px] z-40 border-b border-[var(--border)] bg-[var(--surface-1)]/95 backdrop-blur-sm transition-opacity"
      style={{ opacity: isPending ? 0.7 : 1 }}
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5">

        {/* Single row — difficulty (fixed-width left) + topic (scrollable middle)
            + status / clear (fixed-width right). Search lives in the page header
            above, so the sticky bar can stay tight. */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          {/* Difficulty — compact, no label (color-coded dots make it obvious) */}
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {DIFFICULTIES.map(diff => {
              const active = activeDifficulty === diff
              const t = DIFF_TOKENS[diff]
              return (
                <button
                  key={diff}
                  onClick={() => toggleDifficulty(diff)}
                  aria-pressed={active}
                  aria-label={`Difficulty: ${diff}`}
                  title={`Filter by ${diff} difficulty`}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-2 sm:px-3 py-1 border rounded-full capitalize transition-colors"
                  style={active ? {
                    background: t.bg, borderColor: t.border, color: t.text,
                  } : {
                    background: 'transparent',
                    borderColor: 'var(--border)',
                    color: 'var(--text-3)',
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ background: active ? t.dot : 'var(--border-2)' }}
                  />
                  {diff}
                </button>
              )
            })}
          </div>

          <div className="w-px h-5 bg-[var(--border)] flex-shrink-0" />

          {/* Topic — horizontal scroll instead of flex-wrap. Fade-out gradient
              on the right edge hints at overflow on viewports where it clips.
              `min-w-0` on the parent lets this child actually shrink. */}
          <div className="relative flex-1 min-w-0">
            <div
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pr-6"
              role="group"
              aria-label="Topic filter"
            >
              {CATEGORIES.map(cat => {
                const active = activeCategory === cat.value
                return (
                  <button
                    key={cat.value || 'all'}
                    onClick={() => selectCategory(cat.value)}
                    aria-pressed={active}
                    className="text-xs font-medium px-3 py-1 border rounded-full transition-colors whitespace-nowrap flex-shrink-0"
                    style={active ? {
                      background: 'var(--brand-soft)',
                      borderColor: 'var(--brand-border)',
                      color: 'var(--brand)',
                    } : {
                      background: 'transparent',
                      borderColor: 'var(--border)',
                      color: 'var(--text-3)',
                    }}
                  >
                    {cat.label}
                  </button>
                )
              })}
            </div>
            {/* Right-edge fade — subtle affordance that more topics may be
                hidden offscreen. Hidden when content fits (no overflow). */}
            <div
              aria-hidden
              className="pointer-events-none absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-[var(--surface-1)] to-transparent"
            />
          </div>

          {/* Filter status + clear — pinned to the right so they stay reachable
              regardless of how far the topic strip has scrolled. */}
          <div className="flex items-center gap-2 flex-shrink-0">
            {activeFilterCount > 0 && (
              <span
                className="inline-flex items-center gap-1.5 text-[11px] text-[var(--brand)] font-medium px-2 py-0.5 border border-[var(--brand-border)] bg-[var(--brand-soft)] rounded-full"
                aria-label={`${activeFilterCount} active ${activeFilterCount === 1 ? 'filter' : 'filters'}`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand)]" />
                {activeFilterCount}
              </span>
            )}
            {isPending && (
              <span className="text-[10px] uppercase tracking-widest text-[var(--text-3)] animate-pulse">…</span>
            )}
            {activeFilterCount > 0 && (
              <button
                onClick={clearAll}
                className="text-xs font-medium text-[var(--text-3)] hover:text-[var(--text)] transition-colors"
              >
                Clear
              </button>
            )}
          </div>
        </div>
        {interview && (
          <details className="mt-1 text-xs text-[var(--text-2)]" open={format || company || freeOnly ? true : undefined}>
            <summary className="w-fit cursor-pointer py-1 font-medium">More filters</summary>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-1">
              <label className="flex items-center gap-2">
                Format
                <select value={format} className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 capitalize"
                  onChange={event => navigate(buildHref({ type: event.target.value }))}>
                  <option value="">Any</option>
                  {['build', 'debug', 'design', 'optimize'].map(value => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-2">
                Company track
                <select value={company} className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1"
                  onChange={event => navigate(buildHref({ company: event.target.value }))}>
                  <option value="">Any</option>
                  {TRACK_COMPANIES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={freeOnly} className="accent-[var(--brand)]"
                  onChange={event => navigate(buildHref({ access: event.target.checked ? 'free' : '' }))} />
                Free questions only
              </label>
            </div>
          </details>
        )}
      </div>
    </div>
  )
}
