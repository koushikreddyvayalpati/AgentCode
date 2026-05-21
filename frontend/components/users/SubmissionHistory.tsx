'use client'

import { useEffect, useState, useCallback } from 'react'
import { useSession } from 'next-auth/react'
import Link from 'next/link'
import { users, type SubmissionSummary } from '@/lib/api'

const STATUS_CONFIG: Record<string, { label: string; color: string; dot: string }> = {
  pass:       { label: 'pass',       color: 'text-[var(--green)]',   dot: 'bg-[var(--green)]' },
  fail:       { label: 'fail',       color: 'text-[var(--red)]',     dot: 'bg-[var(--red)]' },
  error:      { label: 'error',      color: 'text-[var(--text-3)]',  dot: 'bg-[var(--text-3)]' },
  pending:    { label: 'pending',    color: 'text-[var(--yellow)]',  dot: 'bg-[var(--yellow)]' },
  evaluating: { label: 'evaluating', color: 'text-[var(--yellow)]',  dot: 'bg-[var(--yellow)]' },
}

const FILTERS = [
  { value: '',      label: 'all' },
  { value: 'pass',  label: 'pass' },
  { value: 'fail',  label: 'fail' },
  { value: 'error', label: 'error' },
]

const PAGE_SIZE = 20

function ScoreBadge({ score, status }: { score: number | null; status: string }) {
  if (score === null) return <span className="text-[10px] text-[var(--text-3)]">—</span>
  const color = score >= 70 ? 'text-[var(--green)]' : score >= 50 ? 'text-[var(--yellow)]' : 'text-[var(--red)]'
  return <span className={`text-xs font-bold tabular-nums ${color}`}>{score}</span>
}

function RelativeTime({ iso }: { iso: string }) {
  const d = new Date(iso)
  const diff = (Date.now() - d.getTime()) / 1000
  let text: string
  if (diff < 60)           text = 'just now'
  else if (diff < 3600)    text = `${Math.floor(diff / 60)}m ago`
  else if (diff < 86400)   text = `${Math.floor(diff / 3600)}h ago`
  else if (diff < 604800)  text = `${Math.floor(diff / 86400)}d ago`
  else                     text = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return (
    <time dateTime={iso} title={d.toLocaleString()} className="text-xs text-[var(--text-3)] whitespace-nowrap">
      {text}
    </time>
  )
}

export default function SubmissionHistory() {
  const token = useSession().data?.accessToken
  const [submissions, setSubmissions] = useState<SubmissionSummary[]>([])
  const [total, setTotal]             = useState(0)
  const [offset, setOffset]           = useState(0)
  const [statusFilter, setStatusFilter] = useState('')
  const [loading, setLoading]         = useState(true)

  const load = useCallback(async (status: string, off: number) => {
    if (!token) { setLoading(false); return }
    setLoading(true)
    try {
      const data = await users.mySubmissions(token, { status, limit: PAGE_SIZE, offset: off })
      setSubmissions(data.submissions)
      setTotal(data.total)
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => { load(statusFilter, offset) }, [load, statusFilter, offset])

  function changeFilter(f: string) {
    setStatusFilter(f)
    setOffset(0)
  }

  const totalPages = Math.ceil(total / PAGE_SIZE)
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1

  return (
    <div className="border border-[var(--border)] bg-[var(--surface)]">
      {/* Header + filters */}
      <div className="px-5 py-3 border-b border-[var(--border)] bg-[var(--surface-1)] flex items-center justify-between gap-4 flex-wrap">
        <span className="text-[10px] text-[var(--text-3)] uppercase tracking-widest">
          submission_history
          {total > 0 && <span className="ml-2 text-[var(--black)]">({total})</span>}
        </span>
        <div className="flex gap-1">
          {FILTERS.map(f => (
            <button
              key={f.value}
              onClick={() => changeFilter(f.value)}
              className={`px-2.5 py-1 text-[10px] border transition-colors ${
                statusFilter === f.value
                  ? 'border-[var(--black)] text-[var(--black)] bg-[var(--surface-2)]'
                  : 'border-[var(--border)] text-[var(--text-3)] hover:border-[var(--text-2)] hover:text-[var(--text-2)]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* List */}
      {loading ? (
        <div className="divide-y divide-[var(--border)]">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 px-5 py-3 animate-pulse">
              <div className="w-1.5 h-1.5 rounded-full bg-[var(--surface-3)] shrink-0" />
              <div className="h-2.5 bg-[var(--surface-3)] rounded flex-1 max-w-[240px]" />
              <div className="h-2 w-8 bg-[var(--surface-3)] rounded ml-auto" />
              <div className="h-2 w-14 bg-[var(--surface-3)] rounded" />
            </div>
          ))}
        </div>
      ) : submissions.length === 0 ? (
        <div className="px-5 py-12 text-center text-[11px] text-[var(--text-3)]">
          {statusFilter ? `no ${statusFilter} submissions yet` : 'no submissions yet — pick a problem and start practicing'}
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)]">
          {submissions.map(s => {
            const cfg = STATUS_CONFIG[s.status] ?? STATUS_CONFIG.error
            return (
              <div key={s.id} className="flex items-center gap-3 px-5 py-2.5 hover:bg-[var(--surface-1)] transition-colors group">
                {/* Status dot */}
                <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${cfg.dot}`} />

                {/* Problem title */}
                <Link
                  href={`/problems/${s.problem_slug}`}
                  className="flex-1 min-w-0 text-xs text-[var(--black)] truncate hover:underline underline-offset-2"
                >
                  {s.problem_title}
                </Link>

                {/* Type pill */}
                <span className="text-[9px] text-[var(--text-3)] border border-[var(--border)] px-1.5 py-0.5 shrink-0 hidden sm:block">
                  {s.submission_type}
                </span>

                {/* Score */}
                <div className="w-8 text-right shrink-0">
                  <ScoreBadge score={s.score} status={s.status} />
                </div>

                {/* Status label */}
                <span className={`text-[10px] w-16 text-right shrink-0 ${cfg.color}`}>
                  {cfg.label}
                </span>

                {/* Time */}
                <div className="w-16 text-right shrink-0">
                  <RelativeTime iso={s.submitted_at} />
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="px-5 py-3 border-t border-[var(--border)] flex items-center justify-between">
          <span className="text-[10px] text-[var(--text-3)]">
            page {currentPage} of {totalPages}
          </span>
          <div className="flex gap-2">
            <button
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              className="text-[10px] px-2.5 py-1 border border-[var(--border)] text-[var(--text-2)] disabled:opacity-30 hover:border-[var(--text-2)] disabled:cursor-not-allowed"
            >
              ← prev
            </button>
            <button
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              className="text-[10px] px-2.5 py-1 border border-[var(--border)] text-[var(--text-2)] disabled:opacity-30 hover:border-[var(--text-2)] disabled:cursor-not-allowed"
            >
              next →
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
