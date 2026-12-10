import { Suspense } from 'react'
import Link from 'next/link'
import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'
import { problems, type ProblemListParams } from '@/lib/api'
import { ProblemTable } from '@/components/problems/ProblemList'
import ProblemFiltersBar from '@/components/problems/ProblemFiltersBar'
import ProblemSearchInput from '@/components/problems/ProblemSearchInput'
import InterviewAccess from '@/components/interview/InterviewAccess'

export const dynamic = 'force-dynamic'

const PAGE_SIZE = 24
const MAX_PAGE = Math.floor(5000 / PAGE_SIZE) + 1

function catalogHref(filters: ProblemListParams, page: number) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value) query.set(key, String(value))
  }
  if (page > 1) query.set('page', String(page))
  return query.size ? `/interview?${query}` : '/interview'
}

async function InterviewQuestions({ filters, page }: { filters: ProblemListParams; page: number }) {
  const offset = (page - 1) * PAGE_SIZE
  const session = await getServerSession(authOptions)
  const result = await problems.list({ ...filters, offset, limit: PAGE_SIZE + 1 }, session?.accessToken).catch(() => null)
  if (!result) return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-5 text-sm" role="alert">
      <p>Couldn’t load interview questions.</p>
      <a className="mt-2 inline-block underline" href={catalogHref(filters, page)}>Try again</a>
    </div>
  )

  const questions = (result.problems ?? []).slice(0, PAGE_SIZE)
  const hasNext = result.count > PAGE_SIZE && page < MAX_PAGE
  if (questions.length === 0) return (
    <div className="space-y-3 rounded-lg border border-[var(--border)] py-12 text-center text-sm">
      <p className="font-semibold">No questions match these filters</p>
      <Link href={page > 1 ? catalogHref(filters, page - 1) : '/interview'} className="btn-secondary btn-sm">
        {page > 1 ? 'Previous page' : 'Clear filters'}
      </Link>
    </div>
  )

  return (
    <section aria-label="Interview questions" className="space-y-3">
      <p role="status" className="text-xs tabular-nums text-[var(--text-3)]">
        Showing questions {offset + 1}–{offset + questions.length}
      </p>
      <ProblemTable problems={questions} interview offset={offset} />
      {(page > 1 || hasNext) && (
        <nav aria-label="Question pages" className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-sm">
          {page > 1 ? <Link href={catalogHref(filters, page - 1)} className="btn-secondary btn-sm">← Previous</Link> : <span />}
          <span className="tabular-nums text-[var(--text-2)]">Page {page}</span>
          {hasNext ? <Link href={catalogHref(filters, page + 1)} className="btn-secondary btn-sm">Next →</Link> : <span />}
        </nav>
      )}
    </section>
  )
}

export default async function InterviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const read = (key: string) => {
    const value = params[key]
    return Array.isArray(value) ? value[0] : value
  }
  const filters: ProblemListParams = {
    difficulty: read('difficulty'), category: read('category'), search: read('search'),
    type: read('type'), company: read('company'), access: read('access') === 'free' ? 'free' : undefined,
  }
  const requestedPage = Number(read('page') ?? '1')
  const page = Number.isSafeInteger(requestedPage) ? Math.min(MAX_PAGE, Math.max(1, requestedPage)) : 1

  return (
    <div className="page">
      <Suspense fallback={<div className="h-12 border-b border-[var(--border)]" />}>
        <ProblemFiltersBar interview />
      </Suspense>
      <div className="mx-auto max-w-5xl space-y-5 px-4 pb-6 pt-8 sm:px-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">Interview Questions</h1>
            <p className="mt-1 text-sm text-[var(--text-3)]">Choose a question for a 45-minute mock interview with follow-ups and a graded verdict.</p>
          </div>
          <Suspense fallback={<div className="h-9 w-full rounded-md bg-[var(--surface-1)] sm:w-80" />}>
            <ProblemSearchInput interview />
          </Suspense>
        </header>
        <InterviewAccess />
        <Suspense key={catalogHref(filters, page)} fallback={<p className="py-4 text-sm text-[var(--text-3)]" role="status">Loading interview questions…</p>}>
          <InterviewQuestions filters={filters} page={page} />
        </Suspense>
      </div>
    </div>
  )
}
