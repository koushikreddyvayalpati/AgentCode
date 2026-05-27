'use client'

import { useRouter, usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useTransition, useMemo } from 'react'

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

export default function ProblemFiltersBar() {
  const router       = useRouter()
  const pathname     = usePathname()
  const searchParams = useSearchParams()
  const [isPending, startTransition] = useTransition()

  const activeDifficulty = searchParams.get('difficulty') ?? ''
  const activeCategory   = searchParams.get('category')   ?? ''
  const activeSearch     = searchParams.get('search')     ?? ''
  const hasFilter        = !!(activeDifficulty || activeCategory || activeSearch)

  // Active filter count for the mobile "Filters (n)" pill.
  const activeFilterCount = useMemo(() => {
    let n = 0
    if (activeDifficulty) n++
    if (activeCategory) n++
    if (activeSearch) n++
    return n
  }, [activeDifficulty, activeCategory, activeSearch])

  const buildHref = useCallback((overrides: Record<string, string>) => {
    const p = new URLSearchParams(searchParams.toString())
    for (const [k, v] of Object.entries(overrides)) {
      if (v) p.set(k, v)
      else   p.delete(k)
    }
    return `${pathname}${p.size ? '?' + p.toString() : ''}`
  }, [pathname, searchParams])

  const navigate = useCallback((href: string) => {
    startTransition(() => router.push(href))
  }, [router])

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
      <div className="max-w-6xl mx-auto px-6 py-2.5">

        {/* Single row — difficulty (fixed-width left) + topic (scrollable middle)
            + status / clear (fixed-width right). Search lives in the page header
            above, so the sticky bar can stay tight. */}
        <div className="flex items-center gap-3 min-w-0">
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
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1 border rounded-full capitalize transition-colors"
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
              role="tablist"
              aria-label="Topic filter"
            >
              {CATEGORIES.map(cat => {
                const active = activeCategory === cat.value
                return (
                  <button
                    key={cat.value || 'all'}
                    onClick={() => selectCategory(cat.value)}
                    aria-pressed={active}
                    role="tab"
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
            {hasFilter && (
              <button
                onClick={clearAll}
                className="text-xs font-medium text-[var(--text-3)] hover:text-[var(--text)] transition-colors"
              >
                Clear
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
