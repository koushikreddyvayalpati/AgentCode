import { Suspense } from 'react'
import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'
import { problems } from '@/lib/api'
import ProblemList from '@/components/problems/ProblemList'
import ProblemFiltersBar from '@/components/problems/ProblemFiltersBar'
import ProblemSearchInput from '@/components/problems/ProblemSearchInput'
import { NativeSponsorRow } from '@/components/ads/AdSlot'
import OnboardingChecklist from '@/components/onboarding/OnboardingChecklist'

// Next 15+: searchParams is a Promise. The page awaits it once and passes the
// resolved object down so ProblemData and the Suspense key see plain values.
type SearchParams = { difficulty?: string; category?: string; search?: string }
interface Props {
  searchParams: Promise<SearchParams>
}

// Force dynamic rendering. The page reads `searchParams` so Next.js should
// auto-detect this, but the explicit directive is defensive — without it,
// some build optimisations can statically pre-render the no-filters case
// and serve that even when query params change.
export const dynamic = 'force-dynamic'

// Server component — fetches the filtered list and passes it to ProblemList.
// Wrapped in <Suspense> so only this subtree re-renders on filter changes; the
// ProblemFiltersBar and NavBar above stay mounted and interactive throughout.
// Receives the ALREADY-resolved searchParams object (parent awaited it).
async function ProblemData({ searchParams }: { searchParams: SearchParams }) {
  const session = await getServerSession(authOptions)
  const token   = session?.accessToken

  const data = await problems.list(
    {
      difficulty: searchParams.difficulty,
      category:   searchParams.category,
      search:     searchParams.search,
      // The problem bank is a curated catalogue (~60 today, roadmap ~200).
      // Fetch the whole bank in one request — the filter bar handles
      // discovery client-side, so no "load more" pagination is needed.
      // Backend caps this at 500; bumping the bank past that would be the
      // trigger to add real pagination.
      limit:      300,
    },
    token,
  )
  return <ProblemList problems={data.problems} />
}

// FilterBarFallback — static shell shown while useSearchParams resolves on first load.
// Matches the filter bar height so there's no layout shift.
function FilterBarFallback() {
  return (
    <div className="sticky top-[49px] z-40 border-b border-[var(--border)] bg-[var(--surface)]">
      <div className="max-w-5xl mx-auto px-6 py-2.5 h-10" />
    </div>
  )
}

export default async function ProblemsPage({ searchParams }: Props) {
  const sp = await searchParams
  return (
    <div className="page">
      {/*
        ProblemFiltersBar is a 'use client' component using useSearchParams().
        Next.js requires useSearchParams() to be wrapped in <Suspense> when used
        in a component that is rendered by a Server Component. Without this boundary,
        the entire page would be de-optimised to client-side rendering.

        On filter click it calls router.push() inside startTransition so:
        - Only the ProblemData Suspense boundary below re-renders
        - The filter bar, NavBar, and page chrome stay mounted (no full reload)
        - isPending dims the bar slightly to signal loading is in progress
        - Search is debounced 300ms so it doesn't push on every keystroke
      */}
      <Suspense fallback={<FilterBarFallback />}>
        <ProblemFiltersBar />
      </Suspense>

      <div className="max-w-5xl mx-auto px-6 pt-8 pb-5 space-y-5">
        {/* Page header — title on the left, search on the right. The search
            box was promoted out of the sticky filter bar so the bar can stay
            compact (single row of pills) while keeping search prominent. */}
        <header className="flex items-end justify-between gap-4 flex-wrap">
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">Problem Bank</h1>
            <p className="text-sm text-[var(--text-3)] mt-1">
              Practice <span className="text-[var(--text-2)]">agentic-AI interview problems</span>. Pick by difficulty, topic, or company track.
            </p>
          </div>
          {/* useSearchParams() requires Suspense in App Router server pages.
              Inline boundary so the title renders even while NextRouter hydrates. */}
          <Suspense fallback={<div className="w-full sm:w-80 md:w-96 h-9 bg-[var(--surface-1)] border border-[var(--border)] rounded-md animate-pulse" />}>
            <ProblemSearchInput />
          </Suspense>
        </header>

        {/* Onboarding checklist — auto-hides when complete or dismissed,
            persisted to localStorage. Sits above sponsor + list so first-time
            users see it before scrolling. */}
        <OnboardingChecklist />

        {/* Native sponsor row — single line, blends with content, hidden for
            Pro tier. Placed above the list (not above the filter bar) so it
            doesn't push the filter UI down on every load. */}
        <NativeSponsorRow
          text="Anthropic is hiring AI engineers — work on Claude with the team that built it."
          href="https://www.anthropic.com/careers"
          ctaLabel="See roles"
        />
        <Suspense
          // key forces a fresh suspense boundary whenever filters change.
          // Without this, React can reuse the old boundary and the inner
          // server component fetch returns from RSC cache → search appears
          // not to update even though backend was hit.
          key={`${sp.search ?? ''}|${sp.difficulty ?? ''}|${sp.category ?? ''}`}
          fallback={<ProblemListSkeleton />}
        >
          <ProblemData searchParams={sp} />
        </Suspense>
      </div>
    </div>
  )
}

function ProblemListSkeleton() {
  return (
    <div className="space-y-4">
      <div className="h-4 w-48 bg-[var(--surface-2)] rounded animate-pulse" />
      <div className="border border-[var(--border)] divide-y divide-[var(--border)]">
        {Array.from({ length: 12 }).map((_, i) => (
          <div
            key={i}
            className="grid px-4 py-3 animate-pulse"
            style={{ gridTemplateColumns: '2rem 1fr 5rem 5rem 4.5rem 3rem' }}
          >
            <div className="h-2.5 bg-[var(--surface-2)] rounded" />
            <div className="h-2.5 bg-[var(--surface-2)] rounded w-3/4" />
            <div className="h-2.5 bg-[var(--surface-2)] rounded w-12" />
            <div className="h-2.5 bg-[var(--surface-2)] rounded w-14" />
            <div className="h-2.5 bg-[var(--surface-2)] rounded w-8" />
            <div className="h-2.5 bg-[var(--surface-2)] rounded w-6 ml-auto" />
          </div>
        ))}
      </div>
    </div>
  )
}
