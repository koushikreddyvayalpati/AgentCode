'use client'

import { useSession } from 'next-auth/react'
import { useEffect, useState, memo } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { leaderboard, type LeaderboardEntry } from '@/lib/api'

// Top-3 distinction. Color tokens are CSS-var based so they flip cleanly between themes.
// Copper (3rd place) is the only literal — it's a brand-neutral metallic that reads
// the same in both modes.
const TOP3_BORDER: Record<number, string> = {
  0: 'var(--yellow)',
  1: 'var(--text-2)',
  2: '#b87333',
}
const TOP3_RANK_CLASS: Record<number, string> = {
  0: 'text-[var(--yellow)] font-bold',
  1: 'text-[var(--text-2)] font-semibold',
  2: 'text-[#b87333] font-semibold',
}

const COLS = '3rem 1fr 6rem 4.5rem 5rem'

const LeaderboardRow = memo(function LeaderboardRow({
  entry,
}: {
  entry: LeaderboardEntry
}) {
  const index = entry.rank - 1
  const isTop3 = index >= 0 && index < 3

  return (
    <div
      className="grid items-center gap-2 px-4 py-2.5 border-l-2 transition-colors hover:bg-[var(--surface-2)]"
      style={{
        gridTemplateColumns: COLS,
        borderLeftColor: isTop3 ? TOP3_BORDER[index] : 'transparent',
      }}
    >
      {/* Rank */}
      <span className={`text-sm tabular-nums ${TOP3_RANK_CLASS[index] ?? 'text-[var(--text-3)]'}`}>
        #{entry.rank.toLocaleString()}
      </span>

      {/* User */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-7 h-7 rounded-full bg-[var(--surface-2)] overflow-hidden shrink-0 border border-[var(--border)]">
          {entry.avatar_url && (
            <Image
              src={entry.avatar_url}
              alt={entry.username}
              width={28}
              height={28}
              className="w-full h-full object-cover"
            />
          )}
        </div>
        <Link
          href={`/profile/${entry.username}`}
          className="text-sm font-medium text-[var(--text)] hover:text-[var(--brand)] truncate transition-colors"
        >
          {entry.username}
        </Link>
        {entry.tier === 'pro' && (
          <span
            className="text-xs font-medium px-1.5 py-0.5 border border-[var(--purple-border)] text-[var(--purple)] bg-[var(--purple-dim)] rounded-sm shrink-0"
            title="Pro subscriber"
          >
            Pro
          </span>
        )}
      </div>

      {/* Score */}
      <span className="text-sm font-semibold tabular-nums text-right text-[var(--text)]">
        {entry.total_score.toLocaleString()}
      </span>

      {/* Solved */}
      <span className="text-sm tabular-nums text-right text-[var(--text-2)]">
        {entry.problems_solved}
      </span>

      {/* Streak */}
      <div className="flex items-center justify-end gap-1.5">
        <span className="text-sm tabular-nums text-[var(--text-2)]">
          {entry.streak_days}
          <span className="text-xs text-[var(--text-3)] ml-0.5">d</span>
        </span>
        {entry.streak_days >= 7 && (
          <span
            className="w-1.5 h-1.5 rounded-full bg-[var(--red)]"
            title={`${entry.streak_days}-day active streak`}
            aria-label={`${entry.streak_days}-day active streak`}
          />
        )}
      </div>
    </div>
  )
})

export default function GlobalLeaderboard() {
  const token = useSession().data?.accessToken
  const [entries, setEntries] = useState<LeaderboardEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState<string | null>(null)

  useEffect(() => {
    if (!token) { setLoading(false); return }
    let cancelled = false
    leaderboard.global(token)
      .then(data => { if (!cancelled) setEntries(data.leaderboard || []) })
      .catch(err => { if (!cancelled) setError(err?.message ?? 'Could not load the leaderboard.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [token])

  if (loading) {
    return (
      <div className="border border-[var(--border)] bg-[var(--surface-1)] rounded-md overflow-hidden">
        <div className="grid items-center gap-2 px-4 py-2.5 border-b border-[var(--border)] bg-[var(--surface-2)]" style={{ gridTemplateColumns: COLS }}>
          <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium">#</span>
          <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium">Engineer</span>
          <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium text-right">Score</span>
          <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium text-right">Solved</span>
          <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium text-right">Streak</span>
        </div>
        <div className="divide-y divide-[var(--border)]">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="grid items-center gap-2 px-4 py-2.5 animate-pulse" style={{ gridTemplateColumns: COLS }}>
              <div className="h-3 w-6 bg-[var(--surface-3)] rounded" />
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-full bg-[var(--surface-3)]" />
                <div className="h-3 w-32 bg-[var(--surface-3)] rounded" />
              </div>
              <div className="h-3 w-12 bg-[var(--surface-3)] rounded ml-auto" />
              <div className="h-3 w-8 bg-[var(--surface-3)] rounded ml-auto" />
              <div className="h-3 w-10 bg-[var(--surface-3)] rounded ml-auto" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div role="alert" className="border border-[var(--red-border)] bg-[var(--red-dim)] text-[var(--red)] rounded-md px-4 py-6 text-center">
        <p className="text-sm font-medium">Could not load the leaderboard</p>
        <p className="text-xs text-[var(--text-3)] mt-1">{error}</p>
      </div>
    )
  }

  return (
    <div className="border border-[var(--border)] bg-[var(--surface-1)] rounded-md overflow-hidden">
      {/* Column header */}
      <div
        className="grid items-center gap-2 px-4 py-2.5 border-b border-[var(--border)] bg-[var(--surface-2)] sticky top-0 z-10"
        style={{ gridTemplateColumns: COLS }}
      >
        <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium">#</span>
        <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium">Engineer</span>
        <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium text-right">Score</span>
        <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium text-right">Solved</span>
        <span className="text-xs uppercase tracking-wider text-[var(--text-3)] font-medium text-right">Streak</span>
      </div>

      {entries.length === 0 ? (
        <div className="py-16 px-6 text-center">
          <p className="text-sm font-medium text-[var(--text-2)] mb-1">No rankings yet</p>
          <p className="text-xs text-[var(--text-3)]">
            Your first graded submission qualifies you for the next rank refresh.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)]">
          {entries.map(entry => (
            <LeaderboardRow key={entry.username} entry={entry} />
          ))}
        </div>
      )}

      {/* Footer */}
      {entries.length > 0 && (
        <div className="px-4 py-2.5 bg-[var(--surface-2)] border-t border-[var(--border)] text-xs text-[var(--text-3)] flex items-center justify-between">
          <span>Showing top {entries.length}</span>
          <span className="hidden sm:inline">Your rank is in the sidebar →</span>
        </div>
      )}
    </div>
  )
}
