'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { interviews, users, type InterviewResumeSummary, type UsageSnapshot } from '@/lib/api'

export default function InterviewAccess() {
  const session = useSession().data
  const token = session?.accessToken
  const [access, setAccess] = useState<{ token: string; saved: InterviewResumeSummary | null; usage: UsageSnapshot | null }>()

  useEffect(() => {
    if (!token) return
    const request = new AbortController()
    Promise.allSettled([interviews.resumeSummary(token, request.signal), users.myUsage(token, request.signal)])
      .then(([saved, usage]) => {
        if (!request.signal.aborted) {
          setAccess({ token, saved: saved.status === 'fulfilled' ? saved.value : null, usage: usage.status === 'fulfilled' ? usage.value : null })
        }
      })
    return () => request.abort()
  }, [token])

  const current = token && access?.token === token ? access : undefined
  const usage = current?.usage
  const saved = current?.saved
  const tier = usage?.tier ?? session?.user?.tier
  const paid = tier === 'pro' || tier === 'team'
  const remaining = usage ? Math.max(0, usage.interviews_limit - usage.interviews_used) : null

  return (
    <section aria-label="Your mock interviews" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-3 py-2.5 sm:px-4">
      <div className="min-w-0 text-sm">
        {saved && <p className="break-words font-medium text-[var(--text)]">{saved.problem_title}</p>}
        <p className="text-[var(--text-2)]">
          {saved && 'Unfinished interview · '}
          {remaining !== null ? <span className="tabular-nums">{remaining} of {usage?.interviews_limit} {usage?.interviews_limit === 1 ? 'interview' : 'interviews'} left this month</span>
            : paid ? 'Pro interview access' : 'Two free mock interviews per month'}
        </p>
      </div>
      {saved && (
        <Link className="btn-primary btn-sm" href={`/interview/${encodeURIComponent(saved.problem_slug)}?session=${encodeURIComponent(saved.id)}`}>
          Resume interview
        </Link>
      )}
    </section>
  )
}
