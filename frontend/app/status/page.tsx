'use client'

/**
 * /status — public health page.
 *
 * Probes each upstream from the *user's browser* so the page reflects what
 * a real user would experience (any CDN / DNS / mobile-network issues are
 * visible). A server-rendered status page would falsely report "all green"
 * when the path between the user and the API is broken.
 *
 * For a real launch, swap the probes for a third-party uptime monitor
 * (Better Stack / Statuspage.io) — those add historical uptime, incident
 * timelines, and email subscriptions. This page is the zero-cost MVP.
 */

import { useEffect, useState } from 'react'

type Probe = {
  name: string
  url: string
  description: string
}

const PROBES: Probe[] = [
  { name: 'API',         url: '/health',        description: 'Go API server (Fly.io)' },
  { name: 'Frontend',    url: '/',              description: 'Next.js (Vercel)' },
]

type Status = 'checking' | 'up' | 'down'

export default function StatusPage() {
  const [results, setResults] = useState<Record<string, { status: Status; ms?: number; error?: string }>>(
    () => Object.fromEntries(PROBES.map(p => [p.name, { status: 'checking' as const }])),
  )
  const [lastChecked, setLastChecked] = useState<Date | null>(null)

  async function probe() {
    const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080'
    const next: typeof results = {}
    await Promise.all(PROBES.map(async (p) => {
      const url = p.url.startsWith('/health') ? `${apiBase}${p.url}` : p.url
      const start = performance.now()
      try {
        // 5s timeout via AbortController — a stalled probe shouldn't make
        // the whole row spin forever; we'd rather show "down" and move on.
        const ctrl = new AbortController()
        const t = setTimeout(() => ctrl.abort(), 5000)
        const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' })
        clearTimeout(t)
        next[p.name] = {
          status: res.ok ? 'up' : 'down',
          ms: Math.round(performance.now() - start),
          error: res.ok ? undefined : `HTTP ${res.status}`,
        }
      } catch (err) {
        next[p.name] = {
          status: 'down',
          ms: Math.round(performance.now() - start),
          error: err instanceof Error ? err.message : 'unreachable',
        }
      }
    }))
    setResults(next)
    setLastChecked(new Date())
  }

  useEffect(() => {
    probe()
    // Re-check every 30 s while the page is open. Stops on unmount.
    const t = setInterval(probe, 30_000)
    return () => clearInterval(t)
  }, [])

  const allUp = Object.values(results).every(r => r.status === 'up')
  const anyChecking = Object.values(results).some(r => r.status === 'checking')

  return (
    <div className="page">
      <div className="max-w-3xl mx-auto px-6 py-12">
        <header className="mb-8 text-center">
          <h1 className="text-3xl font-semibold tracking-tight mb-3">System status</h1>
          <div className="inline-flex items-center gap-2.5 px-4 py-2 rounded-full border"
               style={
                 anyChecking ? { borderColor: 'var(--border)', background: 'var(--surface-1)' } :
                 allUp       ? { borderColor: 'var(--green-border)', background: 'var(--green-dim)' } :
                              { borderColor: 'var(--red-border)',   background: 'var(--red-dim)' }
               }>
            <span aria-hidden="true" className={`w-2 h-2 rounded-full ${
              anyChecking ? 'bg-[var(--text-3)] animate-pulse' :
              allUp       ? 'bg-[var(--green)]' :
                            'bg-[var(--red)]'
            }`} />
            <span className={`text-sm font-medium ${
              anyChecking ? 'text-[var(--text-2)]' :
              allUp       ? 'text-[var(--green)]' :
                            'text-[var(--red)]'
            }`}>
              {anyChecking ? 'Checking…' : allUp ? 'All systems operational' : 'Degraded service'}
            </span>
          </div>
          {lastChecked && (
            <p className="text-xs text-[var(--text-3)] mt-3">
              Last checked {lastChecked.toLocaleTimeString()} · auto-refreshes every 30 s
            </p>
          )}
        </header>

        <ul className="card divide-y divide-[var(--border)]">
          {PROBES.map(p => {
            const r = results[p.name] ?? { status: 'checking' as const }
            return (
              <li key={p.name} className="flex items-center gap-4 px-5 py-4">
                <span aria-hidden="true" className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  r.status === 'checking' ? 'bg-[var(--text-3)] animate-pulse' :
                  r.status === 'up'       ? 'bg-[var(--green)]' :
                                            'bg-[var(--red)]'
                }`} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium">{p.name}</div>
                  <div className="text-xs text-[var(--text-3)]">{p.description}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className={`text-sm font-medium capitalize ${
                    r.status === 'up' ? 'text-[var(--green)]' :
                    r.status === 'down' ? 'text-[var(--red)]' :
                    'text-[var(--text-3)]'
                  }`}>
                    {r.status}
                  </div>
                  {r.ms !== undefined && (
                    <div className="text-[10px] font-mono text-[var(--text-3)] tabular-nums">{r.ms} ms</div>
                  )}
                  {r.error && (
                    <div className="text-[10px] text-[var(--red)]">{r.error}</div>
                  )}
                </div>
              </li>
            )
          })}
        </ul>

        <p className="text-xs text-[var(--text-3)] text-center mt-6">
          Probes run from your browser. Status reflects what users actually see —
          not a server-side report.
        </p>
      </div>
    </div>
  )
}
