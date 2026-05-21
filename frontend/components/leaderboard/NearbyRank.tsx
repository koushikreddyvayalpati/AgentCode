'use client'

import { useEffect, useState, useMemo } from 'react'
import { useSession } from 'next-auth/react'
import Image from 'next/image'
import Link from 'next/link'
import { leaderboard, type NearbyRank as NearbyRankData, type LeaderboardEntry } from '@/lib/api'

type EntryWithMe = LeaderboardEntry & { isMe?: boolean }

export default function NearbyRank() {
  const session = useSession().data
  const token = session?.accessToken

  const [data, setData] = useState<NearbyRankData | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!token) { setLoading(false); return }
    let cancelled = false
    leaderboard.nearby(token)
      .then(d => { if (!cancelled) setData(d) })
      .catch(console.error)
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [token])

  const allEntries = useMemo<EntryWithMe[]>(() => {
    if (!data) return []
    return [...(data.above ?? []), { ...data.me, isMe: true }, ...(data.below ?? [])]
  }, [data])

  return (
    <div className="border-b border-[var(--border)]">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border)] bg-[var(--surface-2)]">
        <span className="text-xs uppercase tracking-wider text-[var(--text-2)] font-semibold">Your rank</span>
        {data?.me && (
          <span className="text-sm font-bold tabular-nums text-[var(--text)]">#{data.me.rank}</span>
        )}
      </div>

      {!session ? (
        <div className="px-4 py-6 text-center">
          <Link
            href="/login"
            className="inline-block text-xs font-medium text-[var(--brand)] hover:text-[var(--brand-hover)] transition-colors"
          >
            Sign in to see your rank →
          </Link>
        </div>
      ) : loading ? (
        <div className="divide-y divide-[var(--border)]">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-2.5 px-4 py-2.5 animate-pulse">
              <div className="h-3 w-7 bg-[var(--surface-3)] rounded shrink-0" />
              <div className="w-6 h-6 bg-[var(--surface-3)] rounded-full shrink-0" />
              <div className="h-3 bg-[var(--surface-3)] rounded flex-1 max-w-[100px]" />
              <div className="h-3 w-10 bg-[var(--surface-3)] rounded" />
            </div>
          ))}
        </div>
      ) : !data ? (
        <div className="px-4 py-6 text-center">
          <p className="text-xs text-[var(--text-3)]">Submit a problem to get ranked.</p>
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)]">
          {allEntries.map(entry => (
            <div
              key={entry.username}
              className={`flex items-center gap-2.5 px-4 py-2.5 border-l-2 transition-colors ${
                entry.isMe
                  ? 'bg-[var(--brand-soft)] border-[var(--brand)]'
                  : 'border-transparent hover:bg-[var(--surface-2)]'
              }`}
            >
              <span
                className={`text-xs tabular-nums w-8 shrink-0 ${
                  entry.isMe ? 'text-[var(--brand)] font-bold' : 'text-[var(--text-3)]'
                }`}
              >
                #{entry.rank}
              </span>
              <div className="w-6 h-6 rounded-full bg-[var(--surface-2)] overflow-hidden shrink-0 border border-[var(--border)]">
                {entry.avatar_url && (
                  <Image
                    src={entry.avatar_url}
                    alt={entry.username}
                    width={24}
                    height={24}
                    className="w-full h-full object-cover"
                  />
                )}
              </div>
              <Link
                href={`/profile/${entry.username}`}
                className={`text-sm truncate flex-1 transition-colors hover:text-[var(--brand)] ${
                  entry.isMe ? 'text-[var(--text)] font-semibold' : 'text-[var(--text-2)]'
                }`}
              >
                {entry.username}
                {entry.isMe && (
                  <span className="ml-1.5 text-xs text-[var(--brand)] font-medium">you</span>
                )}
              </Link>
              <span className="text-xs tabular-nums font-medium text-[var(--text-3)] shrink-0">
                {entry.total_score.toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
