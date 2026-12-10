'use client'

import { useRouter, usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

/**
 * Search box for the Problem Bank, rendered next to the page header.
 * Lifted out of ProblemFiltersBar so the sticky filter bar can stay
 * compact (a single row of pills) while search lives at the top of
 * the page in a more prominent position.
 *
 * URL-driven (?search=...) so:
 *   - Results are shareable via link
 *   - Browser back/forward navigates between searches
 *   - SSR fetches the right filtered list on first paint
 *
 * 300 ms debounce avoids one router.push per keystroke.
 */
export default function ProblemSearchInput({ interview = false }: { interview?: boolean }) {
  const router       = useRouter()
  const pathname     = usePathname()
  const searchParams = useSearchParams()
  const [isPending, startTransition] = useTransition()

  const activeSearch = searchParams.get('search') ?? ''
  const [value, setValue] = useState(activeSearch)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Keep local state in sync when the URL changes externally (e.g. Clear all)
  useEffect(() => { setValue(activeSearch) }, [activeSearch])

  const push = useCallback((next: string) => {
    const p = new URLSearchParams(window.location.search)
    if (interview) p.delete('page')
    next = next.trim()
    if (next) p.set('search', next); else p.delete('search')
    const href = `${pathname}${p.size ? '?' + p.toString() : ''}`
    startTransition(() => router.push(href, interview ? { scroll: false } : undefined))
  }, [pathname, router, interview])

  const onChange = (next: string) => {
    setValue(next)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => push(next), 300)
  }

  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
  }, [])

  return (
    <div className="relative w-full sm:w-80 md:w-96">
      <svg
        className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-3)] pointer-events-none"
        viewBox="0 0 20 20" fill="currentColor" aria-hidden
      >
        <path fillRule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.817-4.817A6 6 0 012 8z" clipRule="evenodd" />
      </svg>
      <label htmlFor="problem-search" className="sr-only">{interview ? 'Search interview questions' : 'Search problems'}</label>
      <input
        id="problem-search"
        type="search"
        maxLength={interview ? 80 : undefined}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={interview ? 'Search interview question titles…' : 'Search problems by title, topic, or company…'}
        className="w-full text-sm pl-9 pr-3 py-2 bg-[var(--surface-1)] border border-[var(--border)] rounded-md text-[var(--text)] placeholder:text-[var(--text-3)] focus:outline-none focus:border-[var(--brand)] focus:bg-[var(--surface)] focus:ring-2 focus:ring-[var(--brand-soft)] transition-colors"
      />
      {isPending && (
        <span
          aria-live="polite"
          className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] uppercase tracking-widest text-[var(--text-3)] animate-pulse"
        >
          …
        </span>
      )}
    </div>
  )
}
