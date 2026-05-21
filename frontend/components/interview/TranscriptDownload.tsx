'use client'

import { useState } from 'react'
import { useSession } from 'next-auth/react'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080'

interface Props {
  sessionId: string
}

/**
 * Two-button download row for the interview transcript.
 *
 * - Markdown: human-readable Q&A with verdict + dimension scores. Best for
 *   sharing in chat, archiving in Notion, or pasting into a study journal.
 * - JSON: full structured data with timestamps + all scores. Best for
 *   programmatic use or anyone who wants the raw export.
 *
 * Download is triggered by fetching the file (so we can attach the Bearer
 * token in the Authorization header — a plain <a href> can't carry one)
 * and then creating an object-URL + clicking a temporary anchor. The blob
 * URL is revoked immediately after to avoid holding the response in memory.
 */
export default function TranscriptDownload({ sessionId }: Props) {
  const token = useSession().data?.accessToken
  const [downloading, setDownloading] = useState<'md' | 'json' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const download = async (format: 'md' | 'json') => {
    if (!token || downloading) return
    setDownloading(format)
    setError(null)
    try {
      const res = await fetch(
        `${API_URL}/api/v1/interviews/${sessionId}/transcript?format=${format}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          credentials: 'include',
        },
      )
      if (!res.ok) {
        throw new Error(`Download failed (${res.status})`)
      }
      // Pull the filename from Content-Disposition so it matches the server-
      // generated slug. Fallback to a sensible default if the header isn't set.
      const cd = res.headers.get('Content-Disposition') ?? ''
      const match = cd.match(/filename="([^"]+)"/)
      const filename = match?.[1] ?? `agentcode-interview-${sessionId.slice(0, 8)}.${format}`

      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Download failed')
    } finally {
      setDownloading(null)
    }
  }

  return (
    <div className="border border-[var(--border)] bg-[var(--surface-1)] p-5">
      <div className="flex items-start justify-between gap-4 mb-3">
        <div>
          <div className="text-xs font-semibold text-[var(--text-2)] uppercase tracking-wider mb-1">
            Download transcript
          </div>
          <p className="text-xs text-[var(--text-3)] leading-relaxed">
            Save a copy of the full conversation, verdict, and dimension scores.
          </p>
        </div>
      </div>

      <div className="flex gap-2 flex-wrap">
        <button
          onClick={() => download('md')}
          disabled={!!downloading}
          className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 border border-[var(--border)] text-[var(--text)] bg-[var(--surface)] hover:bg-[var(--surface-2)] rounded-sm transition-colors disabled:opacity-40 disabled:cursor-wait"
        >
          <DocIcon />
          {downloading === 'md' ? 'Preparing…' : 'Markdown (.md)'}
        </button>
        <button
          onClick={() => download('json')}
          disabled={!!downloading}
          className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 border border-[var(--border)] text-[var(--text)] bg-[var(--surface)] hover:bg-[var(--surface-2)] rounded-sm transition-colors disabled:opacity-40 disabled:cursor-wait"
        >
          <CodeIcon />
          {downloading === 'json' ? 'Preparing…' : 'JSON (.json)'}
        </button>
      </div>

      {error && (
        <p role="alert" className="text-xs text-[var(--red)] mt-3">
          {error}
        </p>
      )}
    </div>
  )
}

function DocIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="9" y1="13" x2="15" y2="13" />
      <line x1="9" y1="17" x2="15" y2="17" />
    </svg>
  )
}

function CodeIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  )
}
