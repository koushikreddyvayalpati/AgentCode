'use client'

import { useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import Link from 'next/link'
import type { DailyChallenge as DailyChallengeData } from '@/lib/api'
import { leaderboard } from '@/lib/api'

const DIFF_STYLE: Record<string, string> = {
  easy:   'text-[var(--green)]  border-[var(--green-border)]  bg-[var(--green-dim)]',
  medium: 'text-[var(--yellow)] border-[var(--yellow-border)] bg-[var(--yellow-dim)]',
  hard:   'text-[var(--red)]    border-[var(--red-border)]    bg-[var(--red-dim)]',
}

function Countdown({ targetDate }: { targetDate: string }) {
  const [timeLeft, setTimeLeft] = useState('')

  useEffect(() => {
    const compute = () => {
      const tomorrow = new Date(targetDate)
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
      const diff = tomorrow.getTime() - Date.now()
      if (diff <= 0) { setTimeLeft('00:00:00'); return }
      const h = Math.floor(diff / 3_600_000).toString().padStart(2, '0')
      const m = Math.floor((diff % 3_600_000) / 60_000).toString().padStart(2, '0')
      const s = Math.floor((diff % 60_000) / 1_000).toString().padStart(2, '0')
      setTimeLeft(`${h}:${m}:${s}`)
    }
    compute()
    const id = setInterval(compute, 1_000)
    return () => clearInterval(id)
  }, [targetDate])

  return <span className="text-xs font-mono tabular-nums text-[var(--red)]">{timeLeft}</span>
}

export default function DailyChallenge() {
  const token = useSession().data?.accessToken

  const [challenge, setChallenge] = useState<DailyChallengeData | null>(null)
  const [loading, setLoading]     = useState(true)
  const [missing, setMissing]     = useState(false)

  useEffect(() => {
    if (!token) { setLoading(false); return }
    let cancelled = false
    leaderboard.dailyChallenge(token)
      .then(data => { if (!cancelled) setChallenge(data) })
      .catch(err => {
        if (!cancelled) {
          const msg = err?.message ?? ''
          if (msg.includes('404') || msg.includes('not found')) setMissing(true)
        }
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [token])

  if (loading) {
    return (
      <div className="border-b border-[var(--border)] px-4 py-4 animate-pulse space-y-3">
        <div className="h-3 w-32 bg-[var(--surface-3)] rounded" />
        <div className="h-4 w-48 bg-[var(--surface-3)] rounded" />
        <div className="h-9 w-full bg-[var(--surface-3)] rounded mt-2" />
      </div>
    )
  }

  if (missing || !challenge) {
    return (
      <div className="border-b border-[var(--border)] px-4 py-5">
        <p className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium mb-2">
          Daily Challenge
        </p>
        <p className="text-xs text-[var(--text-3)]">No challenge today. Check back tomorrow.</p>
      </div>
    )
  }

  return (
    <div className="border-b border-[var(--border)]">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border)] bg-[var(--surface-2)]">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--red)] animate-pulse" />
          <span className="text-xs uppercase tracking-wider text-[var(--text-2)] font-semibold">
            Daily Challenge
          </span>
        </div>
        <Countdown targetDate={challenge.challenge_date} />
      </div>

      {/* Body */}
      <div className="px-4 py-4 space-y-3">
        {/* Diff + category */}
        <div className="flex items-center gap-2">
          <span className={`text-xs font-medium px-2 py-0.5 border rounded-sm capitalize ${DIFF_STYLE[challenge.problem.difficulty] ?? ''}`}>
            {challenge.problem.difficulty}
          </span>
          <span className="text-xs text-[var(--text-3)] truncate capitalize">
            {challenge.problem.category.replace(/_/g, ' ')}
          </span>
        </div>

        {/* Title */}
        <h3 className="text-sm font-semibold text-[var(--text)] leading-snug">
          {challenge.problem.title}
        </h3>

        {/* Stats */}
        <div className="flex items-center gap-4 text-xs text-[var(--text-3)]">
          <span>
            <span className="text-[var(--text)] font-semibold tabular-nums">{challenge.participants}</span>
            {' '}playing
          </span>
          {challenge.avg_score > 0 && (
            <span>
              <span className={`font-semibold tabular-nums ${
                challenge.avg_score >= 70 ? 'text-[var(--green)]' :
                challenge.avg_score >= 50 ? 'text-[var(--yellow)]' : 'text-[var(--red)]'
              }`}>{Math.round(challenge.avg_score)}</span>
              {' '}avg
            </span>
          )}
        </div>

        {/* CTA */}
        <Link
          href={`/problems/${challenge.problem.slug}`}
          className="block text-center text-xs font-semibold px-3 py-2 bg-[var(--brand)] text-[var(--brand-fg)] hover:bg-[var(--brand-hover)] rounded-sm transition-colors shadow-sm"
        >
          Attempt today's challenge →
        </Link>
      </div>
    </div>
  )
}
