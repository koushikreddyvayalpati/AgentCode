'use client'

import { useReducer, useState, useCallback, useDeferredValue, useMemo, useRef, useEffect } from 'react'
import { useSession } from 'next-auth/react'
import Link from 'next/link'
import type { Problem, Submission } from '@/lib/api'
import { PRACTICE_UPDATED_EVENT, submissions, sandbox } from '@/lib/api'
import { fetchSSE, pollSubmission } from '@/lib/sse'
import { getQualitySignal } from '@/lib/problemAnswerMetrics'
import ScoreCard from '@/components/feedback/ScoreCard'
import FeedbackStream from '@/components/feedback/FeedbackStream'
import SandboxOutput from '@/components/sandbox/SandboxOutput'
import ProblemTypingChrome from '@/components/problems/ProblemTypingChrome'
import CompanyChip from '@/components/problems/CompanyChip'
import dynamic from 'next/dynamic'

const MonacoEditor = dynamic(() => import('@/components/editor/MonacoEditor'), { ssr: false })

const ProblemMarkdown = dynamic(() => import('@/components/markdown/ProblemMarkdown'), {
  ssr: false,
  loading: () => (
    <div className="p-5 space-y-3 animate-pulse" aria-busy="true">
      {[3, 4, 5, 3].map((w, i) => (
        <div key={i} className={`h-3 bg-[var(--surface-2)] rounded w-${w}/4`} />
      ))}
    </div>
  ),
})

const PyodideRunner = dynamic(() => import('@/components/sandbox/PyodideRunner'), {
  ssr: false,
  loading: () => (
    <div className="border-t border-[var(--border)] px-4 py-3 text-xs text-[var(--text-3)] bg-[var(--surface-1)]" aria-busy="true">
      Loading browser Python runtime…
    </div>
  ),
})

// Declared at module scope — not inside the component — so the type alias is
// not re-created on every render cycle.
type EvalPhase = 'idle' | 'submitting' | 'queued' | 'evaluating' | 'done'

interface Props { problem: Problem }
type Tab = 'problem' | 'code' | 'rubric' | 'hints' | 'solution'

/** E2B code-interpreter runtimes */
const E2B_RUNTIME_LANGS = [
  { id: 'python',     label: 'Python',     monaco: 'python' },
  { id: 'javascript', label: 'JavaScript', monaco: 'javascript' },
  { id: 'typescript', label: 'TypeScript', monaco: 'typescript' },
  { id: 'bash',       label: 'Bash',       monaco: 'shell' },
  { id: 'r',          label: 'R',          monaco: 'r' },
  { id: 'java',       label: 'Java',       monaco: 'java' },
] as const

function monacoLangForE2B(id: string): string {
  return E2B_RUNTIME_LANGS.find(l => l.id === id)?.monaco ?? 'python'
}

const DIFF_STYLE: Record<string, string> = {
  easy:   'text-[var(--green)]  border-[var(--green-border)]  bg-[var(--green-dim)]',
  medium: 'text-[var(--yellow)] border-[var(--yellow-border)] bg-[var(--yellow-dim)]',
  hard:   'text-[var(--red)]    border-[var(--red-border)]    bg-[var(--red-dim)]',
}

const ANSWER_TEMPLATE: Record<string, string> = {
  debug: `## Root Cause
[What is the bug? Be specific — name the exact mechanism causing the failure.]

## Why It Happens
[Explain the sequence of events that leads to the failure. Trace through the code/logs above.]

## Fix
[Write the exact fix. For code: show the corrected code. For prompts: show the corrected prompt.]

## Why The Fix Works
[Explain what the fix prevents that the original code did not handle.]

## Production Detection
[How would you catch this before users notice? Metrics, alerts, logs.]
`,
  build: `## Approach
[Describe your overall design. What tools will the agent use? What is the control flow?]

## Implementation
[Write the key code or pseudocode. Show the agent loop, tool definitions, and prompt.]

## Edge Cases
[What can go wrong? List at least 3 failure modes and how your implementation handles them.]

## Evaluation
[How would you test this? What metrics prove it works in production?]
`,
  design: `## Architecture Overview
[Draw or describe the system components. What are the main modules?]

## Key Design Decisions
[List your 3–5 most important decisions. For each: what you chose, alternatives considered, why.]

## Data Flow
[Step-by-step: how does a request enter the system and what happens at each stage?]

## Failure Modes & Mitigations
[What are the top 3 ways this system fails? How does your design recover?]

## Scaling & Cost
[How does this behave at 10x load? What is the estimated cost per request?]
`,
  optimize: `## Baseline Analysis
[What is the current performance? Latency, cost, accuracy — quote the numbers from the scenario.]

## Bottleneck Identification
[Where is the waste? Be specific about which step is slow/expensive and why.]

## Optimization Strategy
[Your proposed changes. Show before/after for the key metric.]

## Tradeoffs
[What do you give up with this optimization? Accuracy? Reliability? Maintainability?]

## Validation
[How do you confirm the optimization worked without breaking correctness?]
`,
}

const TYPE_GUIDANCE: Record<string, { icon: string; heading: string; expectation: string }> = {
  debug:    { icon: '🔍', heading: 'Debug Problem',    expectation: 'Identify root cause → write exact fix → explain detection strategy' },
  build:    { icon: '🔧', heading: 'Build Problem',    expectation: 'Design + implement a working agent with real code or detailed pseudocode' },
  design:   { icon: '🏗️', heading: 'System Design',   expectation: 'Architecture decisions + tradeoffs + failure modes — depth over breadth' },
  optimize: { icon: '⚡', heading: 'Optimize Problem', expectation: 'Quantify the problem first, then show before/after with numbers' },
}

const MONACO_OPTIONS = {
  minimap:             { enabled: false },
  fontSize:            12,
  fontFamily:          'var(--font-mono), ui-monospace, monospace',
  lineNumbers:         'on' as const,
  padding:             { top: 12, bottom: 12 },
  scrollBeyondLastLine: false,
  renderLineHighlight: 'line' as const,
  overviewRulerLanes:  0,
  wordWrap:            'on' as const,
} as const

// ─── Sandbox state ─────────────────────────────────────────────────────────

interface SandboxState {
  output:     string
  error:      string
  durationMs: number | undefined
  running:    boolean
}
type SandboxAction =
  | { type: 'start' }
  | { type: 'done'; output: string; error: string; durationMs: number }
  | { type: 'fail'; error: string; durationMs: number }

const SANDBOX_INIT: SandboxState = { output: '', error: '', durationMs: undefined, running: false }

function sandboxReducer(_: SandboxState, action: SandboxAction): SandboxState {
  switch (action.type) {
    case 'start': return SANDBOX_INIT
    case 'done':  return { output: action.output, error: action.error, durationMs: action.durationMs, running: false }
    case 'fail':  return { output: '', error: action.error, durationMs: action.durationMs, running: false }
  }
}

// ─── Component ─────────────────────────────────────────────────────────────

export default function ProblemDetail({ problem }: Props) {
  const { data: session } = useSession()
  const isProSandbox = session?.user?.tier === 'pro' || session?.user?.tier === 'team'

  const hasCode    = !!(problem.broken_code || problem.starter_code)
  const defaultTab = hasCode ? 'code' : 'problem'
  const tabs       = useMemo<Tab[]>(
    () => ['problem', ...(hasCode ? ['code' as Tab] : []), 'rubric', 'hints', 'solution'],
    [hasCode]
  )

  const [activeTab,      setActiveTab]      = useState<Tab>(defaultTab)
  // ── Draft restore — lazy initialiser reads localStorage synchronously on first
  // render so the textarea never flashes empty before filling with the saved draft.
  const draftKey = `draft:${problem.id}`
  const [content, setContent] = useState<string>(() => {
    try { return localStorage.getItem(draftKey) ?? '' } catch { return '' }
  })
  const [subType,        setSubType]        = useState<'text' | 'code'>('text')
  // ── Eval phase ─────────────────────────────────────────────────────────────
  // 'idle' → 'submitting' → 'queued' → 'evaluating' → 'done'
  // Drives the phase indicator strip below the editor.
  const [evalPhase,      setEvalPhase]      = useState<EvalPhase>('idle')
  const [submitError,    setSubmitError]    = useState<string | null>(null)
  const [submission,     setSubmission]     = useState<Submission | null>(null)
  const [streamFeedback, setStreamFeedback] = useState('')
  // Tracks the in-flight submission ID so a double-click / fast retry is
  // rejected client-side without hitting the backend a second time.
  const inFlightIdRef = useRef<string | null>(null)

  // ── Autosave draft ─────────────────────────────────────────────────────────
  // draftKey is declared alongside content above (lazy init reads on first render).
  // Debounce write — 1 s after the user stops typing.
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (content) localStorage.setItem(draftKey, content)
        else          localStorage.removeItem(draftKey)
      } catch { /* quota exceeded — silent */ }
    }, 1_000)
    return () => clearTimeout(t)
  }, [content, draftKey])

  const isSubmitting = evalPhase !== 'idle' && evalPhase !== 'done'

  // Monaco respects data-theme on <html> — read once on mount and whenever
  // the user toggles the theme toggle (MutationObserver).
  const [monacoTheme, setMonacoTheme] = useState<'vs-dark' | 'light'>('light')
  useEffect(() => {
    const read = () =>
      setMonacoTheme(document.documentElement.dataset.theme === 'dark' ? 'vs-dark' : 'light')
    read()
    const obs = new MutationObserver(read)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])
  const [e2bLang,        setE2bLang]        = useState('python')
  const [sbx,            dispatchSbx]       = useReducer(sandboxReducer, SANDBOX_INIT)

  // ── Resizable split pane ────────────────────────────────────────────────────
  const [splitPos,       setSplitPos]       = useState(50) // left pane % of container
  const [isDragging,     setIsDragging]     = useState(false) // drives cursor CSS — must be state, not ref
  const containerRef     = useRef<HTMLDivElement>(null)

  // ── Solve timer — starts on first keystroke ─────────────────────────────────
  const timerStartRef    = useRef<number | null>(null)
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [timerDisplay,   setTimerDisplay]   = useState('')

  const handleContentChange = useCallback((val: string) => {
    setContent(val)
    // Start timer on first non-empty input (not on draft restore — draft sets
    // content before this callback is wired, so timerStartRef stays null until
    // the user actually types something)
    if (!timerStartRef.current && val.trim()) {
      timerStartRef.current = Date.now()
      timerIntervalRef.current = setInterval(() => {
        if (!timerStartRef.current) return
        const elapsed = Date.now() - timerStartRef.current
        const totalS  = Math.floor(elapsed / 1000)
        const m       = Math.floor(totalS / 60)
        const s       = totalS % 60
        const h       = Math.floor(m / 60)
        setTimerDisplay(
          h > 0
            ? `${h}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}`
            : `${m}:${String(s).padStart(2, '0')}`,
        )
      }, 1_000)
    }
  }, [])

  // Drag-to-resize helpers
  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsDragging(true)
    const container = containerRef.current
    if (!container) return
    const onMove = (ev: MouseEvent) => {
      const rect = container.getBoundingClientRect()
      const pct  = ((ev.clientX - rect.left) / rect.width) * 100
      setSplitPos(Math.min(75, Math.max(25, pct)))
    }
    const onUp = () => {
      setIsDragging(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup',  onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup',  onUp)
  }, [])

  const charCount = content.length
  const charPct   = Math.round((charCount / 8000) * 100)

  const deferredLen  = useDeferredValue(content).length
  const meterQuality = useMemo(
    () => getQualitySignal(deferredLen, problem.problem_type),
    [deferredLen, problem.problem_type]
  )

  // Cancel the SSE stream when the component unmounts (e.g. user navigates away).
  // Without this the fetch keeps the connection open until the browser GCs it.
  useEffect(() => () => {
    sseAbortRef.current?.abort()
    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current)
  }, [])

  const guidance = TYPE_GUIDANCE[problem.problem_type]
  const template = ANSWER_TEMPLATE[problem.problem_type] ?? ANSWER_TEMPLATE.debug

  const streamBufRef  = useRef('')
  const streamRafRef  = useRef<number | null>(null)
  // AbortController for the active SSE fetch — cancelled on unmount or new submission.
  const sseAbortRef   = useRef<AbortController | null>(null)

  const flushStream = useCallback(() => {
    streamRafRef.current = null
    const chunk = streamBufRef.current
    streamBufRef.current = ''
    if (chunk) setStreamFeedback(prev => prev + chunk)
  }, [])

  const drainStream = useCallback(() => {
    if (streamRafRef.current != null) {
      cancelAnimationFrame(streamRafRef.current)
      streamRafRef.current = null
    }
    if (streamBufRef.current) {
      const rest = streamBufRef.current
      streamBufRef.current = ''
      setStreamFeedback(prev => prev + rest)
    }
  }, [])

  const loadTemplate = useCallback(() => {
    if (!content.trim() || confirm('This will replace your current answer with the template. Continue?')) {
      setContent(template)
    }
  }, [content, template])

  const handleE2BRun = useCallback(async () => {
    if (!session?.accessToken || !content.trim()) return
    dispatchSbx({ type: 'start' })
    const start = Date.now()
    try {
      const result = await sandbox.run(
        { problem_id: problem.id, code: content, language: e2bLang },
        session.accessToken
      )
      dispatchSbx({
        type:       'done',
        output:     result.output  ?? '',
        error:      result.error   ?? '',
        durationMs: result.duration_ms ?? Date.now() - start,
      })
    } catch (err) {
      dispatchSbx({
        type:       'fail',
        error:      err instanceof Error ? err.message : 'Sandbox run failed',
        durationMs: Date.now() - start,
      })
    }
  }, [session, content, problem.id, e2bLang])

  const handleSubmit = useCallback(async () => {
    if (!session?.accessToken || !content.trim()) return
    if (inFlightIdRef.current) return // already in-flight

    // Cancel any previous in-flight SSE stream before starting a new one.
    sseAbortRef.current?.abort()
    sseAbortRef.current = new AbortController()

    setEvalPhase('submitting')
    setSubmitError(null)
    setSubmission(null)
    setStreamFeedback('')
    streamBufRef.current = ''
    drainStream()

    const onChunk = (chunk: string) => {
      try {
        const data = JSON.parse(chunk)
        if (['pass', 'fail', 'error'].includes(data.status)) {
          drainStream()
          setSubmission(data)
          if (data.status === 'pass') {
            try { localStorage.removeItem(draftKey) } catch { /* quota */ }
          }
          return
        }
        if (data.status === 'evaluating') setEvalPhase('evaluating')
      } catch { /* partial / non-JSON — streaming text */ }
      streamBufRef.current += chunk
      if (streamRafRef.current == null) {
        streamRafRef.current = requestAnimationFrame(flushStream)
      }
    }
    const onDone = () => {
      drainStream()
      inFlightIdRef.current = null
      setEvalPhase('done')
      window.dispatchEvent(new Event(PRACTICE_UPDATED_EVENT))
      // Freeze the timer when eval completes
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current)
        timerIntervalRef.current = null
      }
    }

    try {
      // Hash the key so non-ASCII user input never leaks into an HTTP header.
      // crypto.subtle is available in all modern browsers and in Next.js edge/node.
      const rawKey = `${problem.id}:${subType}:${content.slice(0, 256)}`
      const keyBytes = new TextEncoder().encode(rawKey)
      const hashBuf = await crypto.subtle.digest('SHA-256', keyBytes)
      const ikey = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('')
      const result = await submissions.submit(
        { problem_id: problem.id, content, submission_type: subType },
        session.accessToken,
        ikey,
      )
      inFlightIdRef.current = result.submission_id
      setEvalPhase('queued')

      // Poll once after 3s to detect 'evaluating' status before the 10s SSE heartbeat
      const advancePhase = setTimeout(async () => {
        try {
          const s = await submissions.get(result.submission_id, session.accessToken!)
          if (s.status === 'evaluating') setEvalPhase('evaluating')
        } catch { /* ignore — SSE will complete regardless */ }
      }, 3_000)

      try {
        await fetchSSE(
          `/api/v1/submissions/${result.submission_id}/events`,
          session.accessToken,
          onChunk,
          onDone,
          undefined,
          sseAbortRef.current?.signal,
        )
      } catch (sseErr) {
        // AbortError = intentional cancel (unmount / new submission) — don't fallback
        if (sseErr instanceof Error && sseErr.name === 'AbortError') return
        console.warn('SSE unavailable, falling back to poll:', sseErr)
        setEvalPhase('evaluating')
        // Same abort signal as the SSE attempt — unmount/new-submission stops
        // the fallback poll instead of letting it fetch every 2s for 5 minutes.
        await pollSubmission(
          result.submission_id, session.accessToken, onChunk, onDone,
          undefined, undefined, sseAbortRef.current?.signal,
        )
      } finally {
        clearTimeout(advancePhase)
      }
    } catch (err) {
      // Intentional cancel (unmount / new submission) — a later submission owns
      // the UI state now; writing an error here would clobber it.
      if (err instanceof Error && err.name === 'AbortError') return
      inFlightIdRef.current = null
      const msg = err instanceof Error ? err.message : 'Submission failed — please try again'
      setSubmitError(msg)
      setEvalPhase('idle')
    }
  }, [session, content, subType, problem.id, draftKey, flushStream, drainStream])

  // Cmd+Enter / Ctrl+Enter to submit — wired after handleSubmit is declared
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault()
        handleSubmit()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [handleSubmit])

  return (
    <div className="h-[calc(100vh-49px)] flex flex-col overflow-hidden bg-[var(--surface)]">

      {/* ── Top bar: breadcrumb + title + meta + actions ──────────────
          Two-row layout with proper title hierarchy. Row 1 is a thin
          breadcrumb strip; row 2 is title + meta pills + Interview CTA so
          the actions are aligned with the title baseline instead of being
          buried in a separate row at the top.
       */}
      <div className="flex-shrink-0 border-b border-[var(--border)] bg-[var(--surface-1)]">
        {/* Row 1 — breadcrumb + best/avg stats. Always present, low weight. */}
        <div className="flex items-center justify-between gap-3 px-4 py-1.5 border-b border-[var(--border)] text-[10px]">
          <Link href="/problems" className="text-[var(--text-3)] hover:text-[var(--text-2)] transition-colors flex items-center gap-1">
            <span aria-hidden>←</span> Problem bank
          </Link>
          <div className="flex items-center gap-3 tabular-nums">
            {problem.attempt_count > 0 && problem.avg_score > 0 && (
              <span className="text-[var(--text-3)] hidden md:inline">
                community avg{' '}
                <span className={problem.avg_score >= 70 ? 'text-[var(--green)]' : problem.avg_score >= 50 ? 'text-[var(--yellow)]' : 'text-[var(--red)]'}>
                  {Math.round(problem.avg_score)}
                </span>
                <span className="opacity-60 ml-1">({problem.attempt_count.toLocaleString()})</span>
              </span>
            )}
            {problem.best_score && problem.best_score > 0 && (
              <span className="text-[var(--text-3)]">
                your best{' '}
                <span className={problem.best_score >= 70 ? 'text-[var(--green)]' : 'text-[var(--yellow)]'}>
                  {problem.best_score}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Row 2 — title (proper hierarchy) + meta pills + Interview CTA */}
        <div className="flex items-center justify-between gap-4 px-4 py-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <h1 className="text-base font-bold text-[var(--black)] tracking-tight leading-tight truncate">
              {problem.title}
            </h1>

            {/* Meta pills — same visual language as the list page */}
            <span
              className={`text-[10px] font-medium uppercase tracking-wider px-2 py-0.5 border rounded-full capitalize flex-shrink-0 ${DIFF_STYLE[problem.difficulty]}`}
            >
              {problem.difficulty}
            </span>
            <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--text-3)] border border-[var(--border)] px-2 py-0.5 bg-[var(--surface)] rounded-full flex-shrink-0 hidden sm:inline-block">
              {problem.problem_type}
            </span>
            <span className="text-[10px] text-[var(--text-3)] hidden lg:inline-block flex-shrink-0">
              · {problem.category.replace(/_/g, ' ')}
            </span>
            {problem.tier_required === 'pro' && (
              <span className="text-[10px] font-medium uppercase tracking-wider px-2 py-0.5 border border-[var(--purple-border)] text-[var(--purple)] bg-[var(--purple-dim)] rounded-full flex-shrink-0">
                Pro
              </span>
            )}
            {problem.company_tags?.length > 0 && (
              <span className="hidden lg:flex items-center gap-1 ml-1 flex-shrink-0">
                {problem.company_tags.slice(0, 3).map(t => <CompanyChip key={t} name={t} />)}
                {problem.company_tags.length > 3 && (
                  <span className="text-[9px] text-[var(--text-3)] tabular-nums" title={problem.company_tags.slice(3).join(', ')}>
                    +{problem.company_tags.length - 3}
                  </span>
                )}
              </span>
            )}
          </div>

          {/* Interview CTA — promoted to a proper button. Filled saffron
              (brand) draws the eye since this is the high-value action. */}
          <Link
            href={`/interview/${problem.slug}`}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-fg)] hover:border-[var(--brand)] transition-colors flex-shrink-0"
            title="Start a 45-minute mock interview on this problem"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand)] animate-pulse" aria-hidden />
            <span className="hidden sm:inline">Start interview</span>
            <span className="sm:hidden">Interview</span>
            <span aria-hidden>→</span>
          </Link>
        </div>
      </div>

      {/* ── Two-pane body ──────────────────────────────────────────── */}
      <div
        ref={containerRef}
        className="flex-1 overflow-hidden flex"
        style={{ userSelect: isDragging ? 'none' : undefined, cursor: isDragging ? 'col-resize' : undefined }}
      >

        {/* ════ LEFT: Problem reader ════ */}
        <div className="flex flex-col overflow-hidden border-r border-[var(--border)]" style={{ width: `${splitPos}%`, minWidth: 0 }}>
          <div
            className="flex-shrink-0 flex border-b border-[var(--border)] bg-[var(--surface-1)]"
            role="tablist"
            aria-label="Problem sections"
          >
            {tabs.map(t => (
              <button
                key={t}
                type="button"
                role="tab"
                id={`problem-tab-${t}`}
                aria-selected={activeTab === t}
                aria-controls="problem-reader-panel"
                tabIndex={activeTab === t ? 0 : -1}
                onClick={() => setActiveTab(t)}
                className={`px-3.5 py-2 text-[11px] transition-colors border-b-2 -mb-px ${
                  activeTab === t
                    ? 'text-[var(--black)] border-[var(--black)] bg-[var(--surface)]'
                    : 'text-[var(--text-3)] border-transparent hover:text-[var(--text-2)]'
                }`}
              >
                {t === 'code' ? (problem.broken_code ? 'broken code' : 'starter code') : t}
                {(t === 'hints' || t === 'solution') && !problem.hints && !problem.solution && (
                  <span className="ml-1 text-[8px] text-[var(--text-3)]">pro</span>
                )}
              </button>
            ))}
          </div>

          <div
            id="problem-reader-panel"
            role="tabpanel"
            aria-labelledby={`problem-tab-${activeTab}`}
            className="flex-1 overflow-y-auto bg-[var(--surface)]"
          >
            {activeTab === 'problem' && (
              <div className="p-5">
                <ProblemMarkdown src={problem.description} />
                {problem.expected_behaviour && (
                  <div className="mt-5 border border-[var(--border)] bg-[var(--surface-1)]">
                    <div className="px-4 py-2 border-b border-[var(--border)]">
                      <span className="text-[10px] text-[var(--text-3)] uppercase tracking-widest">expected behaviour</span>
                    </div>
                    <div className="p-4 text-xs text-[var(--text-2)] leading-relaxed whitespace-pre-wrap">
                      {problem.expected_behaviour}
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'code' && (
              <div className="h-full flex flex-col">
                <div className="flex-shrink-0 px-4 py-2.5 border-b border-[var(--border)] bg-[var(--surface-1)] flex items-center justify-between">
                  <span className="text-[10px] text-[var(--text-3)]">
                    {problem.broken_code ? '⚠ broken code — find and fix the bug' : '◎ starter code — complete the implementation'}
                  </span>
                  <button
                    className="text-[10px] text-[var(--text-3)] hover:text-[var(--black)] border border-[var(--border)] px-2 py-1 transition-colors"
                    onClick={() => navigator.clipboard?.writeText(problem.broken_code ?? problem.starter_code ?? '')}
                  >
                    copy
                  </button>
                </div>
                <div className="flex-1 overflow-hidden">
                  <MonacoEditor
                    height="100%"
                    language="python"
                    theme={monacoTheme}
                    value={problem.broken_code ?? problem.starter_code ?? ''}
                    options={{ ...MONACO_OPTIONS, readOnly: true, domReadOnly: true, lineNumbers: 'on', cursorStyle: 'line' }}
                  />
                </div>
              </div>
            )}

            {activeTab === 'rubric' && problem.eval_rubric && (
              <div className="p-5 space-y-5">
                <div className="border border-[var(--border)] bg-[var(--surface-1)] px-4 py-3 text-xs text-[var(--text-2)] leading-relaxed">
                  <span className="font-semibold text-[var(--black)]">How you are graded:</span> Each criterion is scored 0–100 and
                  multiplied by its weight. Total = weighted sum.
                  A score ≥ 70 is a <span className="text-[var(--green)] font-semibold">pass</span>.
                </div>
                {problem.eval_rubric.map((c, i) => (
                  <div key={i} className="border border-[var(--border)] bg-[var(--surface)]">
                    <div className="px-4 py-3 flex items-center justify-between border-b border-[var(--border)]">
                      <span className="text-xs font-semibold text-[var(--black)] capitalize">
                        {c.criterion.replace(/_/g, ' ')}
                      </span>
                      <span className="text-[10px] text-[var(--surface)] bg-[var(--text-2)] px-2 py-px">
                        {Math.round(c.weight * 100)}% of score
                      </span>
                    </div>
                    {c.signals?.length > 0 && (
                      <div className="px-4 py-3">
                        <div className="text-[9px] text-[var(--text-3)] uppercase tracking-widest mb-2">Claude looks for:</div>
                        <ul className="space-y-1.5">
                          {c.signals.map((s, j) => (
                            <li key={j} className="flex items-start gap-2 text-xs text-[var(--text-2)]">
                              <span className="text-[var(--green)] flex-shrink-0 mt-0.5 text-[10px]">✓</span>
                              <span>{s}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {activeTab === 'hints' && (
              problem.hints ? (
                <div className="p-5 space-y-2">
                  <p className="text-xs text-[var(--text-3)] mb-4">
                    Reveal hints one at a time. Each hint is more specific than the last.
                  </p>
                  {problem.hints.map((hint, i) => (
                    <details key={i} className="group border border-[var(--border)] bg-[var(--surface)]">
                      <summary className="cursor-pointer px-4 py-3 text-xs text-[var(--text-2)] hover:text-[var(--black)] flex items-center gap-2 select-none list-none">
                        <span className="text-[var(--text-3)] group-open:text-[var(--black)] transition-colors">▶</span>
                        Hint {hint.level} of {problem.hints!.length}
                      </summary>
                      <div className="px-4 pb-4 pt-2 text-[13px] text-[var(--text)] leading-relaxed border-t border-[var(--border)]">
                        {hint.text}
                      </div>
                    </details>
                  ))}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-20 gap-4 text-center px-8">
                  <div className="w-10 h-10 border border-[var(--border)] flex items-center justify-center text-xl">💡</div>
                  <div>
                    <p className="text-sm font-semibold text-[var(--black)] mb-1">Hints are Pro</p>
                    <p className="text-xs text-[var(--text-3)] leading-relaxed">3 progressive hints per problem — nudges without spoilers.</p>
                  </div>
                  <a href="/billing" className="btn-primary text-xs">Upgrade to Pro — $19/mo</a>
                </div>
              )
            )}

            {activeTab === 'solution' && (
              problem.solution ? (
                <div className="p-5">
                  <div className="border border-[var(--yellow-border)] bg-[var(--yellow-dim)] rounded-md px-4 py-2.5 mb-5 text-xs text-[var(--yellow)]">
                    ⚠ View after attempting the problem — reading the solution first kills the learning.
                  </div>
                  <ProblemMarkdown src={problem.solution} />
                  {problem.solution_code && (
                    <div className="mt-5">
                      <div className="text-[10px] text-[var(--text-3)] uppercase tracking-widest mb-2">reference implementation</div>
                      <pre className="p-4 bg-[var(--surface-1)] border border-[var(--border)] text-[12px] text-[var(--text)] leading-relaxed overflow-x-auto">
                        {problem.solution_code}
                      </pre>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-20 gap-4 text-center px-8">
                  <div className="w-10 h-10 border border-[var(--border)] flex items-center justify-center text-xl">📖</div>
                  <div>
                    <p className="text-sm font-semibold text-[var(--black)] mb-1">Model answers are Pro</p>
                    <p className="text-xs text-[var(--text-3)] leading-relaxed">Full expert answer with code and reasoning.</p>
                  </div>
                  <a href="/billing" className="btn-primary text-xs">Upgrade to Pro — $19/mo</a>
                </div>
              )
            )}
          </div>
        </div>

        {/* ── Drag handle ── */}
        <div
          onMouseDown={handleDragStart}
          className="w-1 flex-shrink-0 cursor-col-resize bg-[var(--border)] hover:bg-[var(--text-3)] transition-colors active:bg-[var(--black)] relative group"
          title="Drag to resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panels"
        >
          {/* Grab zone — wider than the visual bar for easier interaction */}
          <div className="absolute inset-y-0 -left-1.5 -right-1.5" />
        </div>

        {/* ════ RIGHT: Editor + results ════ */}
        <div className="flex flex-col overflow-hidden bg-[var(--surface)]" style={{ flex: 1, minWidth: 0 }}>

          {/* Editor header (merged with guidance) */}
          <div className="flex-shrink-0 flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)] bg-[var(--surface-1)]">
            <div className="flex items-center gap-2 min-w-0">
              {guidance && (
                <span
                  className="text-[11px] flex-shrink-0"
                  title={guidance.expectation}
                >{guidance.icon}</span>
              )}
              <span className="text-xs text-[var(--text-3)] hidden sm:block">answer</span>
              <ProblemTypingChrome metricLen={deferredLen} problemType={problem.problem_type} />
              {timerDisplay && (
                <span className="text-xs text-[var(--text-3)] border border-[var(--border)] px-1.5 py-px tabular-nums">
                  {timerDisplay}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={loadTemplate}
                className="text-[10px] text-[var(--text-3)] hover:text-[var(--black)] border border-[var(--border)] px-2 py-0.5 transition-colors hidden sm:block"
                title="Load answer structure template"
              >
                template
              </button>
              {/* Text / Code toggle */}
              <div className="flex border border-[var(--border)] overflow-hidden">
                {(['text', 'code'] as const).map(type => (
                  <button
                    key={type}
                    onClick={() => setSubType(type)}
                    className={`px-3 py-1 text-[10px] transition-colors ${
                      subType === type
                        ? 'bg-[var(--black)] text-[var(--surface)]'
                        : 'bg-[var(--surface)] text-[var(--text-3)] hover:text-[var(--text)]'
                    }`}
                  >
                    {type}
                  </button>
                ))}
              </div>
              {subType === 'code' && isProSandbox && (
                <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-3)]">
                  <span>runtime</span>
                  <select
                    value={e2bLang}
                    onChange={e => setE2bLang(e.target.value)}
                    className="border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] px-2 py-1 text-[10px] max-w-[9rem]"
                    aria-label="E2B sandbox language"
                  >
                    {E2B_RUNTIME_LANGS.map(l => (
                      <option key={l.id} value={l.id}>{l.label}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </div>

          {/* Editor area */}
          <div className="flex-1 overflow-hidden relative">
            {subType === 'code' ? (
              <MonacoEditor
                height="100%"
                language={isProSandbox ? monacoLangForE2B(e2bLang) : 'python'}
                theme={monacoTheme}
                value={content}
                onChange={v => handleContentChange(v || '')}
                options={MONACO_OPTIONS}
              />
            ) : (
              <textarea
                value={content}
                onChange={e => handleContentChange(e.target.value)}
                placeholder={`${template}\n\n(Click "use template" above to load this structure)`}
                className="w-full h-full bg-[var(--surface)] text-[13px] text-[var(--text)] p-3 resize-none outline-none leading-[1.75] placeholder:text-[var(--text-3)] block"
                maxLength={8000}
              />
            )}
          </div>

          {/* Short-answer hint bar */}
          {deferredLen > 0 && deferredLen < 600 && (
            <div className="flex-shrink-0 px-3 py-1.5 border-t border-[var(--yellow-border)] bg-[var(--yellow-dim)]" role="status">
              <p className="text-[10px] text-[var(--yellow)]">{meterQuality.hint}</p>
            </div>
          )}

          {/* Sandbox */}
          {subType === 'code' && (
            <div className="flex-shrink-0">
              {isProSandbox ? (
                <div className="border-t border-[var(--border)]">
                  <div className="flex items-center justify-between px-4 py-2 bg-[var(--surface-1)] border-b border-[var(--border)]">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-[var(--text-3)]">sandbox</span>
                      <span className="text-[9px] text-[var(--purple)] border border-[var(--purple-border)] px-1.5 py-px">
                        E2B · {e2bLang}
                      </span>
                    </div>
                    <button
                      onClick={handleE2BRun}
                      disabled={sbx.running || !content.trim()}
                      className={`text-[10px] px-3 py-1.5 border transition-colors ${
                        sbx.running || !content.trim()
                          ? 'border-[var(--border)] text-[var(--text-3)] cursor-not-allowed'
                          : 'border-[var(--purple-border)] text-[var(--purple)] hover:bg-[var(--purple-dim)] cursor-pointer'
                      }`}
                    >
                      {sbx.running ? 'Running...' : '▶ Run in E2B'}
                    </button>
                  </div>
                  <SandboxOutput
                    output={sbx.output}
                    error={sbx.error}
                    durationMs={sbx.durationMs}
                    runtime="e2b"
                    isRunning={sbx.running}
                  />
                </div>
              ) : (
                <PyodideRunner code={content} problemId={problem.id} />
              )}
            </div>
          )}

          {/* Rubric quick-view */}
          <div className="flex-shrink-0 border-t border-[var(--border)]">
            <details className="group">
              <summary className="px-3 py-1.5 flex items-center gap-2 cursor-pointer select-none list-none bg-[var(--surface-1)] hover:bg-[var(--surface-2)] transition-colors">
                <span className="text-[10px] text-[var(--text-3)] group-open:text-[var(--black)] transition-colors">▶ scoring criteria</span>
                <span className="text-[9px] text-[var(--text-3)] ml-auto opacity-50">expand</span>
              </summary>
              <div className="border-t border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5">
                {(problem.eval_rubric || []).map((c, i) => (
                  <div key={i} className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--text-2)] truncate capitalize">
                      {c.criterion.replace(/_/g, ' ')}
                    </span>
                    <span className="text-xs text-[var(--text-3)] flex-shrink-0">
                      {Math.round(c.weight * 100)}%
                    </span>
                  </div>
                ))}
              </div>
            </details>
          </div>

          {/* Submit footer */}
          <div className="flex-shrink-0 border-t border-[var(--border)] bg-[var(--surface-1)]">
            {/* Character meter */}
            <div className="h-0.5 bg-[var(--border)] relative">
              <div
                className="h-0.5 absolute top-0 left-0 transition-all duration-300"
                style={{
                  width: `${charPct}%`,
                  background: charPct > 90 ? 'var(--red)' : charPct > 60 ? 'var(--yellow)' : meterQuality.color,
                }}
              />
            </div>

            {/* Eval phase strip — replaces the generic "Claude is evaluating..." text */}
            {evalPhase !== 'idle' && evalPhase !== 'done' && (
              <div
                className="px-4 py-1.5 flex items-center gap-2 border-b border-[var(--border)] bg-[var(--surface-2)]"
                role="status"
                aria-live="polite"
              >
                <span className="spinner flex-shrink-0" />
                <div className="flex items-center gap-1.5 text-[10px]">
                  {/* Step dots */}
                  {(['submitting', 'queued', 'evaluating'] as const).map((phase, idx) => {
                    const labels: Record<string, string> = {
                      submitting: 'sending',
                      queued:     'in queue',
                      evaluating: 'claude reading',
                    }
                    const reached =
                      (phase === 'submitting') ||
                      (phase === 'queued'     && (evalPhase === 'queued'     || evalPhase === 'evaluating')) ||
                      (phase === 'evaluating' && evalPhase === 'evaluating')
                    return (
                      <span key={phase} className="flex items-center gap-1">
                        {idx > 0 && <span className="text-[var(--border-2)]">→</span>}
                        <span className={reached ? 'text-[var(--black)]' : 'text-[var(--text-3)]'}>
                          {labels[phase]}
                        </span>
                      </span>
                    )
                  })}
                  <span className="text-[var(--text-3)] ml-1">· takes 4–8s</span>
                </div>
              </div>
            )}

            <div className="px-3 py-2 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 text-xs text-[var(--text-3)] min-w-0">
                <span className={`tabular-nums ${charCount > 7200 ? 'text-[var(--yellow)]' : ''}`}>
                  {charCount.toLocaleString()}/8k
                </span>
                {evalPhase === 'idle' && content.length > 0 && (
                  <span className="text-[var(--text-3)] hidden sm:inline opacity-60">saved</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {!session ? (
                  <a href="/login" className="text-[11px] border border-[var(--border)] text-[var(--text-2)] px-4 py-2 hover:text-[var(--black)] transition-colors">
                    Sign in to submit
                  </a>
                ) : (
                  <button
                    onClick={handleSubmit}
                    disabled={isSubmitting || !content.trim()}
                    className={`text-[11px] px-5 py-2 border transition-all ${
                      isSubmitting || !content.trim()
                        ? 'border-[var(--border)] text-[var(--text-3)] cursor-not-allowed bg-[var(--surface)]'
                        : 'border-[var(--black)] text-[var(--surface)] bg-[var(--black)] hover:bg-[var(--text)] cursor-pointer'
                    }`}
                    aria-busy={isSubmitting}
                  >
                    {isSubmitting ? 'evaluating...' : <><span>Submit</span><span className="ml-1.5 text-[9px] opacity-50">⌘↵</span></>}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Error panel */}
          {submitError && (
            <div className="flex-shrink-0 border-t border-[var(--red-border)] bg-[var(--red-dim)] px-4 py-3 flex items-start justify-between gap-3" role="alert">
              <div className="flex items-start gap-2 min-w-0">
                <span className="text-[var(--red)] flex-shrink-0 text-xs mt-px">✕</span>
                <p className="text-[11px] text-[var(--red)] leading-relaxed">{submitError}</p>
              </div>
              <button
                onClick={() => setSubmitError(null)}
                className="flex-shrink-0 text-[10px] text-[var(--red)] hover:text-[var(--text)] transition-colors"
                aria-label="Dismiss error"
              >
                dismiss
              </button>
            </div>
          )}

          {/* Results panel — streaming feedback + final score card */}
          {(isSubmitting || submission) && (
            <div
              className="flex-shrink-0 border-t border-[var(--border)] overflow-y-auto"
              style={{ maxHeight: 400 }}
              role="region"
              aria-label="Evaluation result"
              aria-live="polite"
            >
              {isSubmitting && !submission && <FeedbackStream text={streamFeedback} />}
              {submission && <ScoreCard submission={submission} avgScore={problem.avg_score} attemptCount={problem.attempt_count} />}
            </div>
          )}

          {/* Pass celebration + next-step CTA */}
          {submission?.status === 'pass' && (
            <div className="flex-shrink-0 border-t-2 border-[var(--green)] bg-[var(--green-dim)] px-5 py-4 animate-fade-in">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-[var(--green)] flex items-center justify-center flex-shrink-0">
                    <span className="text-white text-sm font-bold">✓</span>
                  </div>
                  <div>
                    <p className="text-sm font-bold text-[var(--green)] leading-tight">
                      Solved! {submission.score}/100
                      {timerDisplay && <span className="ml-2 text-[10px] opacity-70">in {timerDisplay}</span>}
                    </p>
                    <p className="text-[10px] text-[var(--green)] opacity-70 mt-0.5">
                      Score saved · skill radar updated · streak extended
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <a
                    href={`/problems?category=${problem.category}`}
                    className="text-[10px] border-2 border-[var(--green)] text-[var(--green)] hover:bg-[var(--green)] hover:text-white px-3 py-1.5 transition-all font-semibold"
                  >
                    Next problem →
                  </a>
                  <a
                    href="/problems"
                    className="text-[10px] text-[var(--green)] opacity-60 hover:opacity-100 transition-opacity"
                  >
                    All problems
                  </a>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
