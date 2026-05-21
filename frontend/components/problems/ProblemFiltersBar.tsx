'use client'

import { useRouter, usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useTransition, useRef, useEffect, useState, useMemo } from 'react'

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

  // Local controlled state for search; debounced push to router.
  const [searchValue, setSearchValue] = useState(activeSearch)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setSearchValue(activeSearch)
  }, [activeSearch])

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

  const handleSearchChange = (value: string) => {
    setSearchValue(value)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      navigate(buildHref({ search: value }))
    }, 300)
  }

  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
  }, [])

  return (
    <div
      className="sticky top-[49px] z-40 border-b border-[var(--border)] bg-[var(--surface-1)]/95 backdrop-blur-sm transition-opacity"
      style={{ opacity: isPending ? 0.7 : 1 }}
    >
      <div className="max-w-6xl mx-auto px-6 py-3 space-y-3">

        {/* Row 1 — section heading + search + clear */}
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text)] tracking-tight">
              Problems
            </h2>
            <span className="text-xs text-[var(--text-3)] font-medium px-2 py-0.5 border border-[var(--border)] rounded-sm">
              {activeFilterCount === 0 ? 'all' : `${activeFilterCount} active`}
            </span>
            {isPending && (
              <span className="text-xs text-[var(--text-3)] animate-pulse">loading…</span>
            )}
          </div>

          {/* Search box — bigger, with icon and clear */}
          <div className="relative flex-1 min-w-[200px] max-w-md ml-auto">
            <svg
              className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-3)]"
              viewBox="0 0 20 20" fill="currentColor" aria-hidden
            >
              <path fillRule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.817-4.817A6 6 0 012 8z" clipRule="evenodd" />
            </svg>
            <label htmlFor="problem-search" className="sr-only">Search problems</label>
            <input
              id="problem-search"
              type="search"
              value={searchValue}
              onChange={e => handleSearchChange(e.target.value)}
              placeholder="Search problems by title, topic, or company…"
              className="w-full text-sm pl-9 pr-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-sm text-[var(--text)] placeholder:text-[var(--text-3)] focus:outline-none focus:border-[var(--brand)] focus:bg-[var(--surface-1)] transition-colors"
            />
          </div>

          {hasFilter && (
            <button
              onClick={clearAll}
              className="text-xs font-medium text-[var(--text-3)] hover:text-[var(--text)] transition-colors shrink-0"
            >
              Clear all
            </button>
          )}
        </div>

        {/* Row 2 — difficulty + categories */}
        <div className="flex items-center gap-4 flex-wrap">
          {/* Difficulty — segmented control */}
          <div className="flex items-center gap-1.5">
            <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium mr-1">
              Difficulty
            </span>
            {DIFFICULTIES.map(diff => {
              const active = activeDifficulty === diff
              const t = DIFF_TOKENS[diff]
              return (
                <button
                  key={diff}
                  onClick={() => toggleDifficulty(diff)}
                  aria-pressed={active}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 border rounded-sm capitalize transition-colors"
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

          <div className="hidden md:block w-px h-5 bg-[var(--border)]" />

          {/* Categories — horizontally scrollable on narrow screens */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium mr-1">
              Topic
            </span>
            {CATEGORIES.map(cat => {
              const active = activeCategory === cat.value
              return (
                <button
                  key={cat.value || 'all'}
                  onClick={() => selectCategory(cat.value)}
                  aria-pressed={active}
                  className="text-xs font-medium px-2.5 py-1 border rounded-sm transition-colors"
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
        </div>
      </div>
    </div>
  )
}
