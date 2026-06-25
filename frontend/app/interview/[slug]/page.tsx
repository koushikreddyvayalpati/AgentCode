'use client'

import React, { useState, useCallback, useRef, useEffect, Fragment, use } from 'react'
import { useSession } from 'next-auth/react'
import dynamic from 'next/dynamic'
import { interviews, problems, sandbox, type InterviewSession, type TranscriptEntry, type Problem } from '@/lib/api'
import { fetchSSE, SSEConnectError, SSEDropError } from '@/lib/sse'
import VerdictCard from '@/components/interview/VerdictCard'
import InterviewAvatar from '@/components/interview/InterviewAvatar'
import UserCameraTile from '@/components/interview/UserCameraTile'
import SandboxOutput from '@/components/sandbox/SandboxOutput'
import Scratchpad from '@/components/interview/Scratchpad'
import { useSpeechRecognition } from '@/hooks/useSpeechRecognition'
import { useSpeechSynthesis } from '@/hooks/useSpeechSynthesis'
import { useInterviewTimer, PHASES, formatTime } from '@/hooks/useInterviewTimer'

const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false })

// Languages available in the E2B sandbox.
// Non-Python languages run via a Python subprocess shim on the backend
// (base64-encoded user code → temp file → runtime binary), so all
// runtimes pre-installed in the code-interpreter-v1 template work.
const CODE_LANGS = [
  { id: 'python',     label: 'Python'     },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'go',         label: 'Go'         },
  { id: 'bash',       label: 'Bash'       },
  { id: 'java',       label: 'Java'       },
  { id: 'r',          label: 'R'          },
  { id: 'rust',       label: 'Rust'       },
  { id: 'cpp',        label: 'C++'        },
] as const

// Next 15+: params is a Promise even in client components. Unwrapped below
// with React's use() hook.
interface Props { params: Promise<{ slug: string }> }

// ── Inline markdown renderer ────────────────────────────────────────────────
function InlineTokens({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g).map((tok, ti) => {
        if (tok.startsWith('**') && tok.endsWith('**'))
          return <strong key={ti} className="font-semibold text-[var(--black)]">{tok.slice(2, -2)}</strong>
        if (tok.startsWith('`') && tok.endsWith('`'))
          return <code key={ti} className="bg-[var(--surface-2)] border border-[var(--border)] px-1 py-px rounded-sm text-[0.85em]">{tok.slice(1, -1)}</code>
        if (tok.startsWith('*') && tok.endsWith('*'))
          return <em key={ti}>{tok.slice(1, -1)}</em>
        return <Fragment key={ti}>{tok}</Fragment>
      })}
    </>
  )
}

/**
 * Decode the `exp` claim from a JWT without verifying the signature.
 *
 * Signature verification happens server-side on every API request — the
 * client never trusts this claim for authorization, only as a hint about
 * when to refresh. atob() handles both base64 and base64url because every
 * modern browser is permissive about the characters; we still normalise
 * the URL-safe alphabet defensively so a `-` or `_` in the payload doesn't
 * blow up the decode.
 *
 * Returns the expiry as a millisecond epoch (matches Date.now()), or
 * `null` if the token is missing, malformed, or has no `exp` field. A
 * `null` from this helper means "you can't tell when it expires" which
 * the caller treats as "don't bother trying to refresh proactively" —
 * the backend's 401 then surfaces the dead-token state.
 */
function jwtExp(token: string | undefined): number | null {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const decoded = JSON.parse(atob(payload + '==='.slice((payload.length + 3) % 4))) as { exp?: number }
    if (typeof decoded.exp !== 'number') return null
    return decoded.exp * 1000 // JWT `exp` is seconds since epoch; Date.now() is ms
  } catch {
    return null
  }
}

function MarkdownText({ text }: { text: string }) {
  const lines = text.split('\n')
  const nodes: React.ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    // H2/H3 headings
    if (line.startsWith('## ')) {
      nodes.push(
        <p key={i} className="text-[10px] font-bold text-[var(--black)] uppercase tracking-widest mt-3 mb-1 first:mt-0">
          {line.slice(3)}
        </p>
      )
    } else if (line.startsWith('### ')) {
      nodes.push(
        <p key={i} className="text-[10px] font-semibold text-[var(--text)] mt-2 mb-0.5">
          {line.slice(4)}
        </p>
      )
    // Bullet list items (- or *)
    } else if (/^[-*] /.test(line)) {
      nodes.push(
        <div key={i} className="flex items-start gap-2 my-0.5">
          <span className="text-[var(--text-3)] shrink-0 mt-px">–</span>
          <span><InlineTokens text={line.slice(2)} /></span>
        </div>
      )
    // Numbered list items
    } else if (/^\d+\. /.test(line)) {
      const num = line.match(/^(\d+)\. /)?.[1] ?? ''
      nodes.push(
        <div key={i} className="flex items-start gap-2 my-0.5">
          <span className="text-[var(--text-3)] tabular-nums shrink-0 w-4 text-right">{num}.</span>
          <span><InlineTokens text={line.replace(/^\d+\. /, '')} /></span>
        </div>
      )
    // Blank line → spacer
    } else if (line.trim() === '') {
      nodes.push(<div key={i} className="h-1.5" />)
    // Normal text
    } else {
      nodes.push(
        <p key={i} className="leading-relaxed">
          <InlineTokens text={line} />
        </p>
      )
    }
    i++
  }
  return <>{nodes}</>
}

// ── Persona ─────────────────────────────────────────────────────────────────
const PERSONAS: Record<string, { name: string; co: string }> = {
  anthropic:  { name: 'Jordan', co: 'Anthropic' },
  google:     { name: 'Sam',    co: 'Google DeepMind' },
  openai:     { name: 'Riley',  co: 'OpenAI' },
  microsoft:  { name: 'Casey',  co: 'Microsoft' },
  meta:       { name: 'Morgan', co: 'Meta AI' },
  amazon:     { name: 'Taylor', co: 'Amazon' },
}

function getPersona(tags?: string[]) {
  const match = tags?.find(t => PERSONAS[t.toLowerCase()])
  return match ? PERSONAS[match.toLowerCase()] : { name: 'Alex', co: 'Senior AI Engineer' }
}

const DIFF_COLOR: Record<string, string> = {
  easy: 'var(--green)', medium: 'var(--yellow)', hard: 'var(--red)',
}

// ── Reading-phase timer hook ─────────────────────────────────────────────────
function useReadingTimer(active: boolean) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!active) { setElapsed(0); return }
    const id = setInterval(() => setElapsed(e => e + 1), 1000)
    return () => clearInterval(id)
  }, [active])
  return elapsed
}

// ── Main page ────────────────────────────────────────────────────────────────
export default function InterviewPage({ params }: Props) {
  // Unwrap the route params Promise (Next 15+). use() suspends until resolved,
  // which is instant for params, then `slug` is a plain string usable
  // synchronously throughout the component.
  const { slug } = use(params)
  const { data: session, update: refreshSession } = useSession()
  const [interview, setInterview]     = useState<InterviewSession | null>(null)
  const [problem,   setProblem]       = useState<Problem | null>(null)
  // stage: idle → loading problem → reading → starting session → active
  const [stage, setStage]             = useState<'idle' | 'reading' | 'starting' | 'active'>('idle')
  const [loadingProblem, setLoadingProblem] = useState(false)
  const [message,   setMessage]       = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamText,  setStreamText] = useState('')
  const chatEndRef  = useRef<HTMLDivElement>(null)

  // Solution editor state
  const [editorMode, setEditorMode]   = useState<'text' | 'code'>('text')
  const [codeLang,   setCodeLang]     = useState('python')
  const [codeValue,  setCodeValue]    = useState('')

  // Sandbox run state
  const [sbxRunning,  setSbxRunning]  = useState(false)
  const [sbxOutput,   setSbxOutput]   = useState('')
  const [sbxError,    setSbxError]    = useState('')
  const [sbxDuration, setSbxDuration] = useState<number | undefined>(undefined)
  const [sbxRuntime,        setSbxRuntime]        = useState<'e2b' | 'pyodide' | null>(null)
  const [sbxRuntimeVersion, setSbxRuntimeVersion] = useState<string | undefined>(undefined)

  // ── Practice vs. Interview mode (UNIQUE: industry-first toggle) ───────────
  // Default is 'interview' — full grading, no help. Switching to 'practice'
  // unlocks the "Stuck — give me a nudge" button, but every nudge taken is
  // recorded on the verdict so users see the cost.
  const [trainingMode, setTrainingMode] = useState<'interview' | 'practice'>('interview')
  // Count of nudges used this session — surfaced on the End screen so users
  // can see *how much* of their score was assisted.
  const [nudgesUsed, setNudgesUsed] = useState(0)
  // Rubric coverage tracker (UNIQUE: live skill-axis chip). Each rubric axis
  // starts un-touched; a server response with `axes_touched` flips them to
  // covered. Backend can populate this; for now we infer client-side from
  // keyword heuristics over the user's text.
  //
  // Persisted to localStorage keyed by interview id so a browser refresh
  // doesn't blank the chips mid-session. This is a pure pacing hint (server
  // scoring is authoritative), so localStorage is the right tier — no need to
  // round-trip a heuristic to the DB. `coverageHydratedRef` gates the save
  // effect so the initial empty Set doesn't clobber a stored value before the
  // hydrate effect has run.
  const [axesTouched, setAxesTouched] = useState<Set<string>>(new Set())
  const coverageHydratedRef = useRef(false)

  // Server-driven phase override. When the interviewer calls advance_phase
  // the SSE handler sets this; useInterviewTimer below picks it up so the
  // pipeline dots, phase label, and phase-instruction sent on the next turn
  // all reflect Claude's decision rather than waiting for the timer to roll.
  const [phaseOverride, setPhaseOverride] = useState<string | null>(null)
  // When the current phase began (ISO8601). Hydrated from the persisted
  // phase_entered_at on mount and bumped to "now" each time a phase_change
  // SSE event fires, so the phase clock is exact both live and after a
  // refresh. Drives useInterviewTimer's phase-elapsed computation.
  const [phaseEnteredAt, setPhaseEnteredAt] = useState<string | null>(null)

  // Send-error banner. Set when an SSE turn fails after the optimistic user
  // message was appended; cleared when the user retries or starts another turn.
  const [sendError, setSendError] = useState<string | null>(null)
  // Aborts in-flight SSE on unmount to prevent setState-after-unmount warnings.
  const sendAbortRef = useRef<AbortController | null>(null)

  // rAF-batched stream rendering. SSE chunks can arrive far faster than the
  // display refreshes; setting state per chunk re-renders this whole page per
  // chunk. Accumulate into a ref and flush at most once per animation frame —
  // caps transcript re-renders at the frame rate regardless of chunk rate.
  // (Same pattern as ProblemDetail's feedback stream.)
  const streamAccRef = useRef('')
  const streamRafRef = useRef<number | null>(null)
  const cancelStreamFlush = useCallback(() => {
    if (streamRafRef.current != null) {
      cancelAnimationFrame(streamRafRef.current)
      streamRafRef.current = null
    }
  }, [])
  useEffect(() => () => {
    sendAbortRef.current?.abort()
    if (streamRafRef.current != null) cancelAnimationFrame(streamRafRef.current)
  }, [])

  const handleRun = useCallback(async () => {
    if (!session?.accessToken || !codeValue.trim() || sbxRunning) return
    setSbxRunning(true)
    setSbxOutput('')
    setSbxError('')
    setSbxDuration(undefined)
    const start = Date.now()
    try {
      const result = await sandbox.run(
        { code: codeValue, language: codeLang },
        session.accessToken,
      )
      setSbxRuntime(result.runtime)
      setSbxRuntimeVersion(result.runtime_version ?? undefined)
      setSbxOutput(result.output  ?? '')
      setSbxError(result.error    ?? '')
      setSbxDuration(result.duration_ms ?? Date.now() - start)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'run failed'
      setSbxError(msg)
      setSbxDuration(Date.now() - start)
    } finally {
      setSbxRunning(false)
    }
  }, [session, codeValue, codeLang, sbxRunning])

  useEffect(() => {
    // Instant scroll while streaming: smooth-scroll animations queue per
    // update and fight each other at frame rate, lagging behind the text.
    // Smooth only for discrete events (a full message landing).
    chatEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' })
  }, [interview?.transcript, streamText, isStreaming])

  const tts = useSpeechSynthesis()

  // Reading timer (counts up; after 120 s the Begin button highlights)
  const readingElapsed = useReadingTimer(stage === 'reading')
  const READING_SOFT_SECS = 120

  // Interview phase timer — must be declared before any useEffect that reads it
  const timer = useInterviewTimer(
    interview?.started_at ?? null,
    interview?.time_limit_secs ?? 2700,
    phaseOverride,
    phaseEnteredAt,
  )


  // Send message to backend, including current phase context
  // sendWithText accepts an optional `isNudge` flag. When set, the request
  // body marks the turn as a hint-request so the backend can: (1) augment
  // the system prompt to make the interviewer give a Socratic nudge instead
  // of grading, and (2) record the nudge for verdict-time penalty.
  const sendWithText = useCallback(async (text: string, isNudge = false) => {
    const userMsg = text.trim()
    if (!session?.accessToken || !interview || !userMsg || isStreaming) return

    // Immediate-end intent. If the candidate clearly wants OUT — not just
    // wants to advance phase — surface the End confirmation modal instead
    // of sending to Claude. Cheaper, faster, and avoids the "I keep saying
    // wrap up and Claude keeps drilling" failure mode.
    const lc = userMsg.toLowerCase()
    const endPhrases = [
      'end the interview', 'end this interview', "i'm gonna end",
      'i wanna end', 'i want to end', "let's end the interview",
      'end it now', 'stop the interview', 'i quit the interview',
    ]
    if (endPhrases.some(p => lc.includes(p))) {
      setConfirmEndOpen(true)
      return
    }

    // Live rubric tracker (UNIQUE): infer which rubric axes the user has
    // touched in this turn from keyword heuristics over the rubric criteria.
    // Server-side scoring is the authoritative number — this is purely for
    // mid-interview pacing feedback ("you haven't talked about detection yet").
    if (problem?.eval_rubric) {
      setAxesTouched(prev => {
        const next = new Set(prev)
        const lc = userMsg.toLowerCase()
        for (const r of problem.eval_rubric ?? []) {
          const c = r.criterion.toLowerCase()
          // First word of the criterion is usually distinctive ("detection",
          // "safeguard", "fix"). Match liberally — false positives are fine
          // because this is just an "axes touched" indicator, not a score.
          const firstToken = c.split(/[\s_-]/).find(w => w.length > 3)
          if (firstToken && lc.includes(firstToken)) next.add(r.criterion)
        }
        return next
      })
    }

    setMessage('')
    setIsStreaming(true)
    setStreamText('')
    setSendError(null)
    tts.cancel()

    const userEntry = { role: 'user' as const, content: userMsg, ts: new Date().toISOString() }
    setInterview(prev => prev ? {
      ...prev,
      transcript: [...(prev.transcript || []), userEntry],
    } : prev)

    // AbortController so unmounting cancels the SSE stream and prevents
    // setState calls on an unmounted component.
    const controller = new AbortController()
    sendAbortRef.current = controller

    // Refresh the NextAuth session ONLY when the JWT is close to expiry.
    //
    // Why not unconditionally: NextAuth's update() round-trips through the
    // server (~50-200ms) every time we call it, even when no actual refresh
    // is needed. At 1 send/8s during voice mode that's >1s/min of pure
    // wasted latency. By peeking at the JWT's `exp` claim client-side we
    // can skip the call entirely for ~14 of every 15 minutes.
    //
    // The 90-second buffer mirrors NextAuth's own REFRESH_BUFFER_MS in
    // lib/auth.ts — we trigger the refresh *just before* the server-side
    // callback would have refreshed anyway, so the result is a single
    // network round-trip rather than two (peek + refresh).
    //
    // Fails open: any parse failure or expired-can't-decode token still
    // proceeds with whatever token we have. The backend's 401 then surfaces
    // as the existing SSEConnectError("invalid or expired token") path,
    // which the user can recover from with a page refresh.
    let token = session.accessToken
    const exp = jwtExp(token)
    const REFRESH_BUFFER_MS = 90_000
    if (exp !== null && Date.now() + REFRESH_BUFFER_MS >= exp) {
      try {
        const refreshed = await refreshSession()
        if (refreshed?.accessToken) token = refreshed.accessToken
      } catch { /* keep existing token; backend will surface 401 if truly dead */ }
    }

    let acc = ''
    try {
      await fetchSSE(
        `/api/v1/interviews/${interview.id}/respond`,
        token,
        (chunk) => {
          // Defence-in-depth against em dashes in the interviewer's voice.
          // The system prompt forbids them, but Claude occasionally slips
          // one in; strip here so neither the rendered text nor the TTS
          // hears a stray "—". Replace with a period+space so prosody and
          // sentence-boundary chunking in the TTS hook still segment right.
          const cleaned = chunk.replace(/[–—]\s*/g, '. ')
          acc += cleaned
          // Display flush is rAF-batched (≤1 re-render per frame). TTS gets
          // every chunk immediately — sentence buffering needs real cadence.
          streamAccRef.current = acc
          if (streamRafRef.current == null) {
            streamRafRef.current = requestAnimationFrame(() => {
              streamRafRef.current = null
              setStreamText(streamAccRef.current)
            })
          }
          // Real-time speech: feed each chunk to TTS as it arrives. The hook
          // buffers until a sentence terminator, then speaks. User starts
          // hearing the answer ~1s after stream begins, not 8s later.
          tts.speakChunk(cleaned)
        },
        () => {
          const aiEntry = { role: 'interviewer' as const, content: acc, ts: new Date().toISOString() }
          setInterview(prev => prev ? {
            ...prev,
            transcript: [...(prev.transcript || []), aiEntry],
          } : prev)
          cancelStreamFlush()
          setStreamText('')
          setIsStreaming(false)
          // Speak any trailing partial sentence; the hook handles state→idle
          // once the speech queue drains, so the avatar pulses for the full
          // duration of the audio.
          tts.flushSpeak()
        },
        {
          message:      userMsg,
          phase:        timerRef.current.phaseId,
          elapsed_secs: timerRef.current.totalElapsed,
          is_nudge:     isNudge,
        },
        controller.signal,
        // Named events: phase_change fires when the interviewer's
        // advance_phase tool call succeeds server-side, or when the
        // server-side keyword fallback detects an explicit advance request.
        // error fires for token-cap exhaustion, busy session, upstream
        // Claude failures — surface to the user instead of silently
        // committing an empty assistant message.
        (name, data) => {
          if (name === 'phase_change') {
            try {
              const payload = JSON.parse(data) as { to: string; reason?: string }
              setPhaseOverride(payload.to)
              // The advance just happened — reset the phase clock to now so
              // the "phase remaining" budget restarts from this moment. The
              // server's UpdatePhase sets phase_entered_at=NOW() in the same
              // turn, so this matches what a subsequent refresh would load.
              setPhaseEnteredAt(new Date().toISOString())
            } catch { /* malformed event — ignore */ }
          } else if (name === 'error') {
            acc = '' // suppress empty assistant entry commit in onDone
            streamAccRef.current = ''
            cancelStreamFlush()
            setStreamText('')
            setIsStreaming(false)
            setSendError(`Interviewer: ${data}`)
            tts.cancel()
            controller.abort()
          }
        },
      )
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return // unmount, no UI update needed
      console.error(err)
      // Revert the optimistic user-message append so the transcript doesn't
      // show an orphaned user turn with no interviewer response.
      setInterview(prev => prev ? {
        ...prev,
        transcript: (prev.transcript || []).filter(t => t !== userEntry),
      } : prev)
      setMessage(userMsg) // restore input so user can retry
      // Distinguish error classes so the banner gives an actionable message
      // instead of a generic "Send failed". Mid-stream drops are NOT
      // auto-retried — the server-side turn may have partially committed.
      if (err instanceof SSEDropError) {
        setSendError('Connection lost mid-response. Your message was sent. Wait a moment, then retry.')
      } else if (err instanceof SSEConnectError) {
        setSendError(`Could not reach the interviewer: ${err.message}`)
      } else {
        setSendError('Send failed. Please try again.')
      }
      setIsStreaming(false)
      cancelStreamFlush()
      setStreamText('')
      tts.cancel()
    }
  }, [session, interview, isStreaming, tts, problem, refreshSession, cancelStreamFlush])

  // requestNudge — UNIQUE: stuck-mode hint, available only in 'practice' mode.
  // Sends a hint-request as a normal turn so the interviewer reads it as such.
  // Increments nudgesUsed so the End screen can disclose "you took N nudges"
  // and explain how the verdict accounts for it. The cost is intentional —
  // we don't want practice mode to feel free.
  const requestNudge = useCallback(() => {
    if (trainingMode !== 'practice' || isStreaming) return
    setNudgesUsed(n => n + 1)
    // Pass isNudge=true so the backend tags this transcript turn and biases
    // the interviewer prompt into mentor-mode for this single response.
    sendWithText(
      "I'm a bit stuck. Could you give me a small nudge in the right direction, without giving away the answer?",
      true,
    )
  }, [trainingMode, isStreaming, sendWithText])

  const sr = useSpeechRecognition({
    onTranscript:      (text) => { setEditorMode('text'); setMessage(text) },
    onFinalTranscript: (text) => { setMessage(''); sendWithText(text) },
    silenceMs: 2500,
  })

  // Voice-mode: always-on conversational loop. When ON, mic auto-engages
  // whenever Claude isn't speaking. Toggle in top bar lets user disable
  // it (e.g. open-plan office) and fall back to manual click-to-talk.
  const [voiceMode, setVoiceMode] = useState(true)

  // Camera-mode: user-only self-view tile. Default OFF — must be explicit
  // opt-in. Stream is local-only (see UserCameraTile PRIVACY CONTRACT).
  // Preference persisted across sessions so users who like the feeling
  // don't have to re-enable every time.
  const [cameraMode, setCameraMode] = useState(false)
  useEffect(() => {
    try {
      if (localStorage.getItem('agentcode:camera-on') === '1') setCameraMode(true)
    } catch { /* private browsing */ }
  }, [])
  const toggleCameraMode = useCallback((next: boolean) => {
    setCameraMode(next)
    try { localStorage.setItem('agentcode:camera-on', next ? '1' : '0') }
    catch { /* private browsing */ }
  }, [])

  // Hydrate phase state from the server-persisted session on load. Prevents
  // a browser refresh from "rewinding" the interview to the time-based phase
  // (the desync bug) and restores the exact phase clock via phase_entered_at.
  // Keyed on interview.id so it only re-runs when a different session loads,
  // not on every transcript append.
  useEffect(() => {
    if (!interview?.id) return
    // current_phase is authoritative even when it's 'clarification' — a long
    // clarification phase must not be overridden by the time-ladder. Setting
    // the override unconditionally (not just for non-clarification) is the
    // fix for the slow-conversation desync.
    if (interview.current_phase) {
      setPhaseOverride(interview.current_phase)
    }
    if (interview.phase_entered_at) {
      setPhaseEnteredAt(interview.phase_entered_at)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interview?.id])

  // Hydrate the coverage tracker from localStorage on session load, so a
  // refresh restores which rubric axes the candidate has already touched.
  useEffect(() => {
    if (!interview?.id) return
    try {
      const raw = localStorage.getItem(`agentcode:interview:${interview.id}:axes`)
      if (raw) {
        const arr = JSON.parse(raw) as string[]
        if (Array.isArray(arr) && arr.length) setAxesTouched(new Set(arr))
      }
    } catch { /* private browsing / malformed — start empty */ }
    coverageHydratedRef.current = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interview?.id])

  // Persist coverage on every change, but only after hydration has run so the
  // initial empty Set can't overwrite a stored value on first mount.
  useEffect(() => {
    if (!interview?.id || !coverageHydratedRef.current) return
    try {
      localStorage.setItem(
        `agentcode:interview:${interview.id}:axes`,
        JSON.stringify(Array.from(axesTouched)),
      )
    } catch { /* quota / private browsing — non-fatal */ }
  }, [axesTouched, interview?.id])

  // The conversational state machine that makes voice-mode feel like a
  // phone call, not a chat:
  //   1. Interview becomes active → if voiceMode, start mic.
  //   2. Claude streams response → TTS starts speaking → stop mic so it
  //      doesn't pick up the interviewer's own audio (feedback loop).
  //   3. TTS finishes → mic re-engages so the candidate can answer.
  //   4. User toggles voiceMode off → mic stays off until they re-enable.
  //
  // sr is referenced via ref-style access: we read state but call methods
  // through the latest hook closure. Deps are scalar so this doesn't loop.
  const srRef = useRef(sr)
  useEffect(() => { srRef.current = sr }, [sr])

  // Speak the OPENING message aloud. This is the first interviewer turn,
  // delivered in the Start response (not streamed back via SSE), so it
  // never went through tts.speakChunk. Without this, the interview "starts
  // in silence" — the candidate has to read the greeting themselves, which
  // breaks the conversation feel. Fires once when the transcript first
  // appears with a single interviewer entry.
  const openingSpokenRef = useRef(false)
  useEffect(() => {
    if (openingSpokenRef.current) return
    if (stage !== 'active' || !interview?.transcript) return
    if (interview.transcript.length !== 1) return
    const first = interview.transcript[0]
    if (first.role !== 'interviewer' || !first.content) return
    openingSpokenRef.current = true
    tts.speak(first.content)
  }, [stage, interview?.transcript, tts])
  useEffect(() => {
    if (srRef.current.state === 'unsupported') return
    const ttsBusy = tts.state === 'speaking'
    const sending = isStreaming
    const wantMic = voiceMode && stage === 'active' && !ttsBusy && !sending && !interview?.completed
    if (wantMic && srRef.current.state === 'idle') {
      srRef.current.start()
    } else if (!wantMic && srRef.current.state === 'listening') {
      srRef.current.stop()
    }
  }, [voiceMode, stage, tts.state, isStreaming, interview?.completed, sr.state])

  const [loadError, setLoadError] = useState<string | null>(null)

  // Step 1: load problem → reading phase
  const loadProblem = useCallback(async () => {
    if (!session?.accessToken) return
    setLoadingProblem(true)
    setLoadError(null)
    try {
      const prob = await problems.get(slug, session.accessToken)
      setProblem(prob)
      setStage('reading')
    } catch (err) {
      console.error(err)
      const msg = err instanceof Error ? err.message : 'Failed to load problem'
      setLoadError(msg.includes('403') || msg.includes('402')
        ? 'This problem requires a Pro subscription.'
        : 'Could not load this problem. Check your connection and try again.')
    } finally {
      setLoadingProblem(false)
    }
  }, [session, slug])

  // Step 2: begin session after reading
  const beginInterview = useCallback(async () => {
    if (!session?.accessToken || !problem) return
    setStage('starting')
    setLoadError(null)
    try {
      const sess = await interviews.start({ problem_id: problem.id, mode: 'practice' }, session.accessToken)
      setInterview(sess)
      setStage('active')
    } catch (err) {
      console.error(err)
      setLoadError('Could not start the interview session. Please try again.')
      setStage('reading')
    }
  }, [session, problem])

  // confirmEndOpen drives the destructive-action confirm modal. Ending a
  // session is one-click-irreversible (verdict locks in immediately), so a
  // confirm step prevents misclicks at panic moments — particularly because
  // the End button sits at the top of the screen near the timer.
  const [confirmEndOpen, setConfirmEndOpen] = useState(false)
  // Scratchpad open state. When true, the whiteboard component overlays the
  // right pane. Excalidraw chunk is dynamic-imported so it only loads on first
  // open — interview page initial paint stays fast.
  const [scratchpadOpen, setScratchpadOpen] = useState(false)

  // True from the moment End fires until the verdict is loaded into state.
  // Shows a full-pane grading overlay so the user sees feedback during the
  // 5-15s Claude verdict generation.
  const [isFinalizing, setIsFinalizing] = useState(false)

  const endInterview = useCallback(async () => {
    if (!session?.accessToken || !interview) return
    sr.stop(); tts.cancel()
    setConfirmEndOpen(false)
    setIsFinalizing(true)
    try {
      const result = await interviews.end(interview.id, session.accessToken)
      setInterview(result)
      // Session is over — drop the persisted coverage hint so completed
      // interviews don't accumulate stale localStorage keys.
      try { localStorage.removeItem(`agentcode:interview:${interview.id}:axes`) }
      catch { /* private browsing — nothing to clean */ }
    } catch (err) {
      console.error(err)
      setLoadError('Could not finalize your interview. Please try again.')
    } finally {
      setIsFinalizing(false)
    }
  }, [session, interview, sr, tts])

  // Auto-end when the timer hits zero. Placed after endInterview so the const
  // is in scope. Also fixes stage check: active stage is 'active', not 'interview'.
  const autoEndFiredRef = useRef(false)
  useEffect(() => {
    if (
      stage === 'active' &&
      !interview?.completed &&
      timer.totalRemaining === 0 &&
      !autoEndFiredRef.current
    ) {
      autoEndFiredRef.current = true
      endInterview()
    }
  }, [stage, interview?.completed, timer.totalRemaining, endInterview])

  // Mirror live timer values into a ref so sendWithText doesn't get rebuilt
  // every second. Without this, the useCallback closure captures timer.totalElapsed
  // and re-creates on every tick, cascading into useSpeechRecognition rebuild and
  // a full second-by-second re-render of the entire interview pane.
  const timerRef = useRef({ phaseId: timer.phase.id, totalElapsed: timer.totalElapsed })
  useEffect(() => {
    timerRef.current = { phaseId: timer.phase.id, totalElapsed: timer.totalElapsed }
  }, [timer.phase.id, timer.totalElapsed])

  // ── Not signed in ──────────────────────────────────────────────────────────
  if (!session) {
    return (
      <div className="page flex items-center justify-center" style={{ minHeight: 'calc(100vh - 49px)' }}>
        <a href="/login" className="btn-primary">Sign in to access interview mode</a>
      </div>
    )
  }

  // ── Idle — compact launch card (modal-style, replaces the old full-page preview) ──
  if (stage === 'idle') {
    const slugPersona = (() => {
      const s = slug.toLowerCase()
      if (s.includes('anthropic')) return { name: 'Jordan', co: 'Anthropic' }
      if (s.includes('openai') || s.includes('gpt')) return { name: 'Riley', co: 'OpenAI' }
      if (s.includes('google') || s.includes('deepmind')) return { name: 'Sam', co: 'Google DeepMind' }
      return { name: 'Alex', co: 'Senior AI Engineer' }
    })()

    const PHASES_PREVIEW = [
      { label: 'Clarification', time: '3m'  },
      { label: 'Core Answer',   time: '20m' },
      { label: 'Deep Dive',     time: '15m' },
      { label: 'Wrap-up',       time: '5m'  },
    ]

    return (
      <div
        className="flex items-center justify-center bg-[var(--surface)] px-4"
        style={{ minHeight: 'calc(100vh - 49px)' }}
      >
        {/* Compact launch card — modal-style, no extra page chrome */}
        <div className="w-full max-w-md bg-[var(--surface-1)] border border-[var(--border)] rounded-md shadow-lg overflow-hidden">
          {/* Header */}
          <div className="px-5 py-4 border-b border-[var(--border)] flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-[var(--text)] text-[var(--surface)] flex items-center justify-center text-sm font-semibold shrink-0">
              {slugPersona.name[0]}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-[var(--text)]">{slugPersona.name}</div>
              <div className="text-xs text-[var(--text-3)]">{slugPersona.co} · Senior AI Engineer</div>
            </div>
            <span className="text-xs text-[var(--green)] border border-[var(--green-border)] bg-[var(--green-dim)] px-2 py-1 rounded-sm font-medium">
              Ready
            </span>
          </div>

          {/* Problem title */}
          <div className="px-5 py-3 border-b border-[var(--border)] bg-[var(--surface-2)]">
            <div className="text-xs uppercase tracking-wider text-[var(--text-3)] mb-1">Problem</div>
            <div className="text-sm font-medium text-[var(--text)] capitalize">
              {slug.replace(/-/g, ' ')}
            </div>
          </div>

          {/* Phase mini-strip */}
          <div className="px-5 py-4 border-b border-[var(--border)]">
            <div className="text-xs uppercase tracking-wider text-[var(--text-3)] mb-2.5">
              Session · 43 min
            </div>
            <div className="grid grid-cols-4 gap-2">
              {PHASES_PREVIEW.map((p, i) => (
                <div key={p.label} className="text-center px-2 py-2 border border-[var(--border)] bg-[var(--surface)] rounded-sm">
                  <div className="text-xs font-semibold text-[var(--text)]">{p.time}</div>
                  <div className="text-xs text-[var(--text-3)] mt-0.5 truncate">{p.label}</div>
                  {i < PHASES_PREVIEW.length - 1 && (
                    <div className="hidden" aria-hidden />
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* CTA */}
          <div className="px-5 py-4 space-y-3">
            {loadError && (
              <div role="alert" className="text-xs px-3 py-2 border border-[var(--red-border)] bg-[var(--red-dim)] text-[var(--red)] rounded-sm">
                {loadError}
              </div>
            )}
            <button
              onClick={loadProblem}
              disabled={loadingProblem}
              className="w-full inline-flex items-center justify-center gap-2 text-sm font-semibold px-4 py-2.5 bg-[var(--brand)] text-[var(--brand-fg)] hover:bg-[var(--brand-hover)] rounded-sm transition-colors disabled:opacity-40 shadow-sm"
            >
              {loadingProblem
                ? <><span className="spinner" /> Loading…</>
                : loadError ? 'Try again' : <>Start interview <span aria-hidden>→</span></>}
            </button>
            <p className="text-xs text-[var(--text-3)] text-center">
              45 minutes · 2 min to read · clock starts when you begin
            </p>
          </div>
        </div>
      </div>
    )
  }

  // ── Reading phase — focused single-column problem view ────────────────────
  if (stage === 'reading' || (stage === 'starting' && !interview)) {
    const readingDone = readingElapsed >= READING_SOFT_SECS
    const readingProgress = Math.min(100, (readingElapsed / READING_SOFT_SECS) * 100)
    const persona = getPersona(problem?.company_tags)
    return (
      <div className="bg-[var(--surface)] relative" style={{ minHeight: 'calc(100vh - 49px)' }}>

        {/* Sticky top bar — problem identity + reading progress */}
        <div className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--surface-1)]/95 backdrop-blur-sm">
          <div className="max-w-3xl mx-auto px-6 py-3 flex items-center gap-4">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ background: DIFF_COLOR[problem?.difficulty ?? 'easy'] ?? 'var(--text-3)' }}
              />
              <h1 className="text-sm font-semibold text-[var(--text)] truncate">
                {problem?.title ?? slug.replace(/-/g, ' ')}
              </h1>
              {problem?.difficulty && (
                <span className="text-xs font-medium uppercase tracking-wide border border-[var(--border)] px-2 py-0.5 rounded-sm text-[var(--text-3)] shrink-0">
                  {problem.difficulty}
                </span>
              )}
            </div>
            {readingDone ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--green)] border border-[var(--green-border)] bg-[var(--green-dim)] px-2.5 py-1 rounded-sm shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--green)]" />
                Ready to begin
              </span>
            ) : (
              <span className="text-xs text-[var(--text-3)] tabular-nums shrink-0">
                {formatTime(Math.max(0, READING_SOFT_SECS - readingElapsed))} suggested
              </span>
            )}
          </div>
          {/* Reading progress bar — subtle, only visible while reading */}
          {!readingDone && (
            <div className="h-0.5 bg-[var(--surface-2)]">
              <div
                className="h-full bg-[var(--brand)] transition-all duration-1000 ease-linear"
                style={{ width: `${readingProgress}%` }}
              />
            </div>
          )}
        </div>

        {/* Main content — centered single column for focused reading */}
        <article className="max-w-3xl mx-auto px-6 py-8 pb-32">
          {/* Metadata bar */}
          {(problem?.category || (problem?.company_tags && problem.company_tags.length > 0)) && (
            <div className="flex items-center gap-2 mb-6 flex-wrap">
              {problem?.category && (
                <span className="text-xs font-medium text-[var(--text-2)] bg-[var(--surface-1)] border border-[var(--border)] px-2.5 py-1 rounded-sm capitalize">
                  {problem.category.replace(/_/g, ' ')}
                </span>
              )}
              {problem?.company_tags?.map(tag => (
                <span key={tag} className="text-xs font-medium text-[var(--text-3)] bg-[var(--surface-1)] border border-[var(--border)] px-2.5 py-1 rounded-sm capitalize">
                  {tag}
                </span>
              ))}
              <span className="text-xs text-[var(--text-3)] ml-auto">
                Interviewer: <span className="text-[var(--text)] font-medium">{persona.name}</span> · {persona.co}
              </span>
            </div>
          )}

          {/* Problem description — generous typography for comfortable reading */}
          <div className="prose-interview text-[15px] text-[var(--text)] leading-relaxed">
            <MarkdownText text={problem?.description ?? ''} />
          </div>

          {/* Rubric — what gets scored, presented as a clean info card */}
          {problem?.eval_rubric && problem.eval_rubric.length > 0 && (
            <div className="mt-8 border border-[var(--border)] bg-[var(--surface-1)] rounded-md overflow-hidden">
              <div className="px-5 py-3 border-b border-[var(--border)] bg-[var(--surface-2)] flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-2)]">
                  How you'll be scored
                </span>
                <span className="text-xs text-[var(--text-3)]">{problem.eval_rubric.length} criteria</span>
              </div>
              <ul className="divide-y divide-[var(--border)]">
                {problem.eval_rubric.slice(0, 6).map(r => {
                  const label = r.criterion.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
                  return (
                    <li key={r.criterion} className="flex items-center gap-3 px-5 py-3">
                      <span className="text-sm text-[var(--text)] font-medium flex-1">{label}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="w-20 h-1.5 bg-[var(--surface-3)] rounded-sm overflow-hidden">
                          <div className="h-full bg-[var(--brand)] rounded-sm" style={{ width: `${Math.min(100, r.weight * 4)}%` }} />
                        </div>
                        <span className="text-xs font-mono tabular-nums text-[var(--text-2)] w-10 text-right">{r.weight}%</span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </article>

        {/* Floating Begin CTA — anchored bottom, always visible while reading */}
        <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-[var(--border)] bg-[var(--surface-1)]/95 backdrop-blur-sm">
          <div className="max-w-3xl mx-auto px-6 py-3 flex items-center justify-between gap-4">
            <div className="text-xs text-[var(--text-3)] min-w-0">
              {readingDone
                ? <span className="text-[var(--text-2)]">Take your time. The clock starts when you begin.</span>
                : <>Suggested reading: <span className="font-mono tabular-nums text-[var(--text)]">{Math.ceil((READING_SOFT_SECS - readingElapsed) / 60)}m</span> remaining. You can begin anytime.</>}
            </div>
            <button
              onClick={beginInterview}
              disabled={stage === 'starting'}
              className="inline-flex items-center gap-2 text-sm font-semibold px-5 py-2 bg-[var(--brand)] text-[var(--brand-fg)] hover:bg-[var(--brand-hover)] rounded-sm transition-colors disabled:opacity-40 shadow-sm shrink-0"
            >
              {stage === 'starting'
                ? <><span className="spinner" /> Starting…</>
                : <>Begin interview <span aria-hidden>→</span></>}
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ── Verdict ────────────────────────────────────────────────────────────────
  if (interview?.completed) {
    return (
      <div className="page">
        <div className="max-w-2xl mx-auto px-6 py-8">
          <VerdictCard session={interview} />
        </div>
      </div>
    )
  }

  if (!interview) return null

  // ── Active interview — split-screen workspace ──────────────────────────────
  const persona     = getPersona(problem?.company_tags)
  const listening   = sr.state === 'listening'
  const speaking    = tts.state === 'speaking'
  const userTurns   = interview.transcript?.filter(t => t.role === 'user').length ?? 0
  const isFirstTurn = userTurns === 0

  const isClarification = timer.phase.id === 'clarification'
  const clarQsLeft = Math.max(0, 3 - userTurns)

  // The active solution content (text or code editor)
  const solutionContent = editorMode === 'code' ? codeValue : message

  // Send whatever is in the active editor
  function handleSend() {
    const content = solutionContent.trim()
    if (!content || isStreaming) return
    sendWithText(content)
    // Clear after send
    if (editorMode === 'text') setMessage('')
    else setCodeValue('')
  }

  // Text placeholder varies by phase
  const placeholder = listening
    ? 'Listening… speak your answer'
    : isClarification && isFirstTurn
    ? 'Ask a clarifying question about the problem…'
    : isClarification
    ? `Ask clarifying question (${clarQsLeft} left)…`
    : isFirstTurn
    ? 'Walk me through your approach: structure, trade-offs, implementation…'
    : 'Continue your answer…'

  return (
    <div className="flex bg-[var(--surface)]" style={{ height: 'calc(100vh - 49px)' }}>

      {/* Mobile guard — the interview workspace is desktop-first by design
          (Monaco editor + chat + problem panel + scratchpad won't fit at
          phone widths without losing one of them). Show a friendly notice
          rather than ship a broken UI. */}
      <div className="lg:hidden flex-1 flex items-center justify-center px-6 text-center">
        <div className="max-w-sm">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-[var(--brand-soft)] text-[var(--brand)] border border-[var(--brand-border)] mb-4">
            💻
          </div>
          <h1 className="text-xl font-semibold mb-2">Use a desktop or tablet</h1>
          <p className="text-sm text-[var(--text-2)] mb-6">
            The AI interview simulator combines a problem panel, code editor,
            and live chat — they don&rsquo;t fit on phone screens. Open this on a
            laptop or tablet to begin.
          </p>
          <a href="/interview" className="btn-secondary btn-sm">Back to interviews</a>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════
          LEFT PANEL — Problem statement always visible (like LeetCode)
          width: 42% on large screens, hidden on mobile
          ═══════════════════════════════════════════════════════════════ */}
      <div className="hidden lg:flex flex-col w-[42%] shrink-0 border-r border-[var(--border)] bg-[var(--surface)]">

        {/* Problem header bar */}
        <div className="flex items-center gap-3 px-5 py-3 border-b border-[var(--border)] bg-[var(--surface-1)] shrink-0">
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: DIFF_COLOR[problem?.difficulty ?? 'easy'] ?? 'var(--text-3)' }}
          />
          <span className="text-sm font-semibold text-[var(--text)] truncate flex-1">
            {problem?.title ?? slug.replace(/-/g, ' ')}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {problem?.difficulty && (
              <span className="text-xs font-medium uppercase tracking-wide border border-[var(--border)] px-2 py-0.5 rounded-sm text-[var(--text-3)]">
                {problem.difficulty}
              </span>
            )}
            {problem?.category && (
              <span className="text-xs font-medium border border-[var(--border)] px-2 py-0.5 rounded-sm text-[var(--text-3)] capitalize">
                {problem.category.replace(/_/g, ' ')}
              </span>
            )}
          </div>
        </div>

        {/* Problem body — scrollable */}
        <div className="flex-1 overflow-y-auto px-6 py-5 text-sm text-[var(--text)] leading-relaxed">
          {problem?.description
            ? <MarkdownText text={problem.description} />
            : <p className="text-[var(--text-3)]">Loading problem…</p>
          }
        </div>

      </div>

      {/* ═══════════════════════════════════════════════════════════════
          RIGHT PANEL — Top bar + solution editor + conversation history
          ═══════════════════════════════════════════════════════════════ */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">

        {/* Scratchpad — overlay on this pane only (problem panel stays visible).
            relative + z-30 above the editor/chat below. */}
        <Scratchpad open={scratchpadOpen} onClose={() => setScratchpadOpen(false)} />

        {/* ── Top bar — session control ── */}
        <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface-1)]">
          <div className="flex items-center gap-3 px-4 py-2 min-w-0">
            {/* Phase pipeline with labels on hover */}
            <div className="flex items-center gap-2 shrink-0" role="progressbar" aria-valuenow={timer.phaseIndex + 1} aria-valuemin={1} aria-valuemax={PHASES.length}>
              {PHASES.map((p, i) => {
                const isCurrent = i === timer.phaseIndex
                const isDone    = i < timer.phaseIndex
                return (
                  <React.Fragment key={p.id}>
                    <div
                      title={`${p.label} — ${isDone ? 'completed' : isCurrent ? 'in progress' : 'upcoming'}`}
                      className={`w-2 h-2 rounded-full transition-colors ${
                        isDone     ? 'bg-[var(--text)]'
                        : isCurrent ? 'bg-[var(--green)] ring-2 ring-[var(--green-border)]'
                        :             'bg-[var(--border-2)]'
                      }`}
                    />
                    {i < PHASES.length - 1 && (
                      <div className={`w-5 h-px ${isDone ? 'bg-[var(--text)]' : 'bg-[var(--border)]'}`} />
                    )}
                  </React.Fragment>
                )
              })}
            </div>

            <div className="flex items-baseline gap-2 shrink-0 whitespace-nowrap">
              <span className="text-sm font-semibold text-[var(--text)]">{timer.phase.label}</span>
              <span className="text-xs text-[var(--text-3)]">
                · Q{userTurns + (isStreaming ? 1 : 0)}{timer.phase.id === 'clarification' ? ' of ~3' : ''}
              </span>
            </div>

            <div className="flex-1 min-w-0" />

            {/* Unified voice state pill: one element that shows the actual
                current state instead of stacking Recording + Speaking + Voice
                on as three separate pills. The toggle action lives on the
                button itself; live state (listening/speaking) overrides the
                idle label so the user always sees what's happening NOW.

                State precedence (most informative first):
                  listening → "Listening" red
                  speaking  → "Speaking"  blue
                  voiceMode → "Voice on"  brand
                  default   → "Voice"     muted */}
            {sr.state !== 'unsupported' && (() => {
              const voiceState = listening
                ? { label: 'Listening', dot: 'bg-[var(--red)] animate-pulse',
                    cls: 'border-[var(--red-border)] text-[var(--red)] bg-[var(--red-dim)]' }
                : speaking
                ? { label: 'Speaking', dot: 'bg-[var(--blue)] animate-pulse',
                    cls: 'border-[var(--blue-border)] text-[var(--blue)] bg-[var(--blue-dim)]' }
                : voiceMode
                ? { label: 'Voice on', dot: 'bg-[var(--brand)] animate-pulse',
                    cls: 'border-[var(--brand-border)] text-[var(--brand)] bg-[var(--brand-soft)]' }
                : { label: 'Voice', dot: 'bg-[var(--text-3)]',
                    cls: 'border-[var(--border)] text-[var(--text-3)] hover:text-[var(--text)]' }
              return (
                <button
                  onClick={() => setVoiceMode(v => !v)}
                  className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 border rounded-md transition-colors tabular-nums shrink-0 whitespace-nowrap ${voiceState.cls}`}
                  aria-pressed={voiceMode}
                  aria-label={`Voice mode: ${voiceState.label}. Click to ${voiceMode ? 'turn off' : 'turn on'}`}
                  title={voiceMode
                    ? 'Voice mode on. Mic auto-engages between turns. Click to disable.'
                    : 'Voice mode off. Click to enable hands-free interview.'}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${voiceState.dot}`} />
                  {voiceState.label}
                </button>
              )
            })()}

            {/* Camera toggle — opt-in self-view, presence-only. Sits beside
                the Voice pill because they're the two "interview reality"
                affordances; users mentally group them. */}
            <button
              onClick={() => toggleCameraMode(!cameraMode)}
              className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 border rounded-md transition-colors shrink-0 whitespace-nowrap ${
                cameraMode
                  ? 'border-[var(--brand-border)] text-[var(--brand)] bg-[var(--brand-soft)]'
                  : 'border-[var(--border)] text-[var(--text-3)] hover:text-[var(--text)]'
              }`}
              aria-pressed={cameraMode}
              title={cameraMode
                ? 'Camera on. Local self-view only, never recorded. Click to turn off.'
                : 'Turn on your camera for a real-interview feel. Local-only. We never record or upload.'}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                <path d="M2 4a1.5 1.5 0 011.5-1.5h6A1.5 1.5 0 0111 4v1.382l2.553-1.276A1 1 0 0115 5v6a1 1 0 01-1.447.894L11 10.618V12a1.5 1.5 0 01-1.5 1.5h-6A1.5 1.5 0 012 12V4z" />
              </svg>
              {cameraMode ? 'Camera on' : 'Camera'}
            </button>

            {/* Mode toggle */}
            <div role="group" aria-label="Training mode" className="hidden md:inline-flex items-center border border-[var(--border)] rounded-md overflow-hidden bg-[var(--surface-1)] shrink-0">
              {(['interview', 'practice'] as const).map(m => (
                <button
                  key={m}
                  onClick={() => setTrainingMode(m)}
                  className={`text-xs font-medium px-2.5 py-1 capitalize transition-colors whitespace-nowrap ${
                    trainingMode === m
                      ? 'bg-[var(--brand)] text-[var(--brand-fg)]'
                      : 'text-[var(--text-3)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]'
                  }`}
                  aria-pressed={trainingMode === m}
                  title={m === 'interview' ? 'Real-stakes mode. No hints, full grading.' : 'Practice mode. Nudges allowed and recorded on verdict.'}
                >
                  {m}
                </button>
              ))}
            </div>

            {/* Timer block — clear hierarchy: small phase, bold total */}
            <div className="flex items-baseline gap-1.5 px-2.5 py-1 border border-[var(--border)] rounded-md bg-[var(--surface-2)] shrink-0 whitespace-nowrap">
              <span className={`text-xs tabular-nums ${timer.isPhaseEnding ? 'text-[var(--yellow)] font-semibold' : 'text-[var(--text-3)]'}`}>
                {formatTime(timer.phaseRemaining)}
              </span>
              <span className="text-[var(--border-2)] text-xs">/</span>
              <span className={`text-sm font-bold tabular-nums ${timer.totalRemaining < 300 ? 'text-[var(--red)]' : 'text-[var(--text)]'}`}>
                {formatTime(timer.totalRemaining)}
              </span>
            </div>

            <button
              onClick={() => setConfirmEndOpen(true)}
              className="text-xs font-medium px-2.5 py-1 border border-[var(--red-border)] text-[var(--red)] hover:bg-[var(--red-dim)] rounded-md transition-colors shrink-0"
              aria-label="End interview"
            >
              End
            </button>
          </div>

          {/* Phase-ending warning — proper banner treatment */}
          {timer.isPhaseEnding && (
            <div className="flex items-center gap-2 px-5 py-2 bg-[var(--yellow-dim)] border-t border-[var(--yellow-border)]">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--yellow)] animate-pulse" />
              <span className="text-xs font-semibold text-[var(--yellow)]">
                {timer.phase.label} ending in {formatTime(timer.phaseRemaining)}
              </span>
              {timer.phaseIndex < PHASES.length - 1 && (
                <span className="text-xs text-[var(--yellow)] opacity-80">· {PHASES[timer.phaseIndex + 1].label} next</span>
              )}
            </div>
          )}
        </div>

        {/* ═══════════════════════════════════════════════════════════
            CONVERSATION — fills all available space above the input.
            Chat grows upward; messages scroll inside; input stays put.
            ═══════════════════════════════════════════════════════════ */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">

          {/* Conversation header — persona identity + coverage tracker */}
          <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-5 py-3 flex items-center gap-4 flex-wrap">
            <div className="flex items-center gap-3">
              {/* Reactive presence indicator. Drives a real-time amplitude
                  visualization from the TTS audio buffer when speaking, so
                  the avatar pulses to the actual prosody Chirp 3 HD is
                  producing — not a fake 1.4s CSS sine wave. */}
              <InterviewAvatar
                name={persona.name}
                state={
                  speaking     ? 'speaking'  :
                  listening    ? 'listening' :
                  isStreaming  ? 'thinking'  :
                                 'idle'
                }
                getAmplitude={tts.getAmplitude}
                size={64}
              />
              <div className="flex flex-col">
                <span className="text-sm font-semibold text-[var(--text)] leading-tight">{persona.name}</span>
                <span className="text-xs text-[var(--text-3)] leading-tight">
                  {speaking ? <span className="text-[var(--brand)] font-medium">Speaking…</span> :
                   listening ? <span className="text-[var(--red)] font-medium">Listening…</span> :
                   isStreaming ? <span className="text-[var(--yellow)] font-medium">Thinking…</span> :
                   <>{persona.co} · Senior AI Engineer</>}
                </span>
              </div>

              {/* Self-view tile sits inline beside Jordan, mirroring a
                  real video-call layout (interviewer + you side-by-side).
                  Only rendered during the active interview so we don't
                  hold the camera open on verdict / completion screens. */}
              {stage === 'active' && !interview?.completed && (
                <UserCameraTile
                  enabled={cameraMode}
                  onToggle={toggleCameraMode}
                  inline
                />
              )}
            </div>

            {isClarification && (
              <span className="text-xs text-[var(--text-3)] border-l border-[var(--border)] pl-4">
                Clarifying question <span className="text-[var(--text)] font-semibold">{userTurns}</span> of 3
              </span>
            )}

            {problem?.eval_rubric && problem.eval_rubric.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap ml-auto">
                <span className="text-xs text-[var(--text-3)] uppercase tracking-wider font-medium">Coverage</span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {problem.eval_rubric.slice(0, 4).map(r => {
                    const covered = axesTouched.has(r.criterion)
                    const label = r.criterion.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
                    return (
                      <span
                        key={r.criterion}
                        className={`inline-flex items-center gap-1 text-xs px-2.5 py-1 border rounded-sm transition-all ${
                          covered
                            ? 'text-[var(--green)] border-[var(--green-border)] bg-[var(--green-dim)] font-medium'
                            : 'text-[var(--text-3)] border-[var(--border)] bg-[var(--surface-1)]'
                        }`}
                        title={covered ? 'Covered in your answers' : 'Not yet addressed'}
                      >
                        {covered && <span aria-hidden>✓</span>}
                        {label}
                      </span>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Messages — scrollable, grows to fill available space */}
          <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4 min-h-0 bg-[var(--surface)]">

            {/* Opening placeholder — shown only before the first message loads */}
            {(!interview.transcript || interview.transcript.length === 0) && !isStreaming && (
              <div className="flex items-start gap-3">
                <InterviewerAvatar name={persona.name} />
                <div className="flex-1 text-sm leading-relaxed px-4 py-3 bg-[var(--surface-1)] text-[var(--text-3)] border border-[var(--border)] rounded-md rounded-tl-sm shadow-sm flex items-center gap-2">
                  <span className="spinner" />
                  <span>Starting your session with {persona.name}…</span>
                </div>
              </div>
            )}

            {(interview.transcript || []).map((entry: TranscriptEntry, i: number) => (
              // Raw entry passed straight through (stable identity) so the memo
              // holds; content cleanup happens once inside MessageRow.
              <MessageRow key={i} entry={entry} isFirst={i === 0} personaName={persona.name} />
            ))}

            {/* Streaming response */}
            {(isStreaming || streamText) && (
              <div className="flex items-start gap-3">
                <InterviewerAvatar name={persona.name} isSpeaking={speaking} />
                <div className="flex-1 text-sm leading-relaxed px-4 py-3 bg-[var(--surface-1)] text-[var(--text)] border border-[var(--border)] rounded-md rounded-tl-sm shadow-sm">
                  {streamText
                    ? <><MarkdownText text={streamText} /><span className="inline-block w-0.5 h-[1em] bg-[var(--text)] ml-0.5 align-text-bottom animate-pulse" /></>
                    : (
                      <span className="flex items-center gap-1.5 py-1" aria-label="Interviewer is thinking">
                        {['animate-bounce [animation-delay:0ms]','animate-bounce [animation-delay:150ms]','animate-bounce [animation-delay:300ms]'].map((cls, idx) => (
                          <span key={idx} className={`w-2 h-2 rounded-full bg-[var(--text-3)] ${cls}`} />
                        ))}
                      </span>
                    )
                  }
                </div>
              </div>
            )}

            {sendError && (
              <div className="flex items-start gap-3" role="alert">
                <div className="w-8 h-8 rounded-sm bg-[var(--red-dim)] border border-[var(--red-border)] flex items-center justify-center text-[var(--red)] shrink-0 mt-0.5">!</div>
                <div className="flex-1 text-sm leading-relaxed px-4 py-3 bg-[var(--red-dim)] border border-[var(--red-border)] text-[var(--red)] flex items-center justify-between">
                  <span>{sendError}</span>
                  <button
                    onClick={() => setSendError(null)}
                    className="text-xs underline hover:no-underline ml-3 shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            <div ref={chatEndRef} />
          </div>
        </div>

        {/* ═══════════════════════════════════════════════════════════
            INPUT — anchored at the bottom, fixed height.
            Text mode: 220px. Code mode: 45% (editor + optional output).
            Submit is bottom-right — adjacent to where typing ends.
            ═══════════════════════════════════════════════════════════ */}
        <div
          className="shrink-0 flex flex-col border-t-2 border-[var(--border-2)]"
          style={{ height: editorMode === 'code' ? '45%' : '220px' }}
        >

          {/* Toolbar */}
          <div className="flex items-center gap-2 px-5 py-2.5 border-b border-[var(--border)] bg-[var(--surface-1)] shrink-0">
            <span className="text-xs font-semibold text-[var(--text-2)] uppercase tracking-wider">Your answer</span>

            {/* Text / Code toggle */}
            <div className="flex border border-[var(--border)] rounded-sm overflow-hidden ml-2 bg-[var(--surface-1)]">
              <button
                onClick={() => setEditorMode('text')}
                className={`text-xs font-medium px-3 py-1.5 transition-colors ${
                  editorMode === 'text'
                    ? 'bg-[var(--brand)] text-[var(--brand-fg)]'
                    : 'text-[var(--text-3)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]'
                }`}
              >
                Text
              </button>
              <button
                onClick={() => setEditorMode('code')}
                className={`text-xs font-medium px-3 py-1.5 border-l border-[var(--border)] transition-colors ${
                  editorMode === 'code'
                    ? 'bg-[var(--brand)] text-[var(--brand-fg)]'
                    : 'text-[var(--text-3)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]'
                }`}
              >
                Code
              </button>
            </div>

            {/* Language picker */}
            {editorMode === 'code' && (
              <select
                value={codeLang}
                onChange={e => { setCodeLang(e.target.value); setSbxOutput(''); setSbxError('') }}
                className="text-xs bg-[var(--surface-1)] border border-[var(--border)] rounded-sm text-[var(--text-2)] px-2 py-1.5 outline-none focus:border-[var(--brand)]"
              >
                {CODE_LANGS.map(l => (
                  <option key={l.id} value={l.id}>{l.label}</option>
                ))}
              </select>
            )}

            <div className="flex-1" />

            {/* Voice input — text mode only */}
            {editorMode === 'text' && sr.state !== 'unsupported' && (
              speaking ? (
                <button
                  onClick={tts.cancel}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--blue)] border border-[var(--blue-border)] bg-[var(--blue-dim)] px-3 py-1.5 rounded-sm hover:bg-[var(--surface-2)] transition-colors"
                >
                  Mute
                </button>
              ) : (
                <button
                  onClick={() => sr.toggle()}
                  disabled={isStreaming}
                  className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 border rounded-sm transition-colors disabled:opacity-30 ${
                    listening
                      ? 'text-[var(--red)] border-[var(--red-border)] bg-[var(--red-dim)]'
                      : 'text-[var(--text-2)] border-[var(--border)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]'
                  }`}
                >
                  <MicIcon />
                  {listening ? 'Stop' : 'Voice'}
                </button>
              )
            )}

            {/* Run button — code mode only */}
            {editorMode === 'code' && (
              <button
                onClick={handleRun}
                disabled={sbxRunning || !codeValue.trim()}
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 border rounded-sm transition-colors disabled:opacity-40 ${
                  sbxRunning
                    ? 'border-[var(--green-border)] text-[var(--green)] bg-[var(--green-dim)]'
                    : 'border-[var(--border)] text-[var(--text-2)] hover:border-[var(--green-border)] hover:text-[var(--green)] hover:bg-[var(--green-dim)]'
                }`}
              >
                {sbxRunning
                  ? <><span className="w-2 h-2 rounded-full bg-[var(--green)] animate-pulse" />Running…</>
                  : <><RunIcon />Run</>
                }
              </button>
            )}

            {/* Whiteboard toggle */}
            <button
              onClick={() => setScratchpadOpen(o => !o)}
              className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 border rounded-sm transition-colors ${
                scratchpadOpen
                  ? 'border-[var(--brand)] text-[var(--brand)] bg-[var(--brand-soft)]'
                  : 'border-[var(--border)] text-[var(--text-2)] hover:border-[var(--brand)] hover:text-[var(--brand)] hover:bg-[var(--brand-soft)]'
              }`}
              aria-pressed={scratchpadOpen}
              aria-label="Toggle whiteboard scratchpad"
              title="Sketch your system on a whiteboard"
            >
              <BoardIcon />
              {scratchpadOpen ? 'Close' : 'Whiteboard'}
            </button>

            {/* Nudge — practice mode only */}
            {trainingMode === 'practice' && (
              <button
                onClick={requestNudge}
                disabled={isStreaming}
                className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 border border-[var(--yellow-border)] text-[var(--yellow)] bg-[var(--yellow-dim)] rounded-sm hover:opacity-80 transition-opacity disabled:opacity-30"
                title="Ask for a small hint without giving away the answer (recorded on verdict)"
                aria-label="I'm stuck — request a nudge"
              >
                Stuck? Nudge me
                {nudgesUsed > 0 && (
                  <span className="font-mono tabular-nums opacity-70">({nudgesUsed})</span>
                )}
              </button>
            )}

            {/* Submit — primary CTA, visually dominant */}
            <button
              onClick={handleSend}
              disabled={isStreaming || !solutionContent.trim()}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-1.5 bg-[var(--brand)] text-[var(--brand-fg)] hover:bg-[var(--brand-hover)] rounded-sm transition-colors disabled:opacity-30 disabled:cursor-not-allowed shadow-sm"
            >
              {isStreaming ? <><span className="spinner" />Sending…</> : <>Submit <span aria-hidden>→</span></>}
            </button>
          </div>

          {/* Editor body */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className={`min-h-0 ${(sbxRunning || sbxOutput || sbxError) && editorMode === 'code' ? 'flex-[3]' : 'flex-1'}`}>
              {editorMode === 'code' ? (
                <MonacoEditor
                  height="100%"
                  language={codeLang === 'cpp' ? 'cpp' : codeLang}
                  value={codeValue}
                  onChange={v => setCodeValue(v ?? '')}
                  options={{
                    fontSize: 12,
                    fontFamily: '"JetBrains Mono", "Fira Code", "Cascadia Code", monospace',
                    minimap: { enabled: false },
                    lineNumbers: 'on',
                    scrollBeyondLastLine: false,
                    wordWrap: 'on',
                    padding: { top: 12, bottom: 8 },
                    renderLineHighlight: 'gutter',
                    overviewRulerLanes: 0,
                    folding: false,
                    tabSize: 2,
                    readOnly: isStreaming || sbxRunning,
                    suggestOnTriggerCharacters: true,
                    quickSuggestions: true,
                  }}
                  theme="vs-dark"
                />
              ) : (
                <textarea
                  value={message}
                  onChange={e => setMessage(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault()
                      handleSend()
                    }
                  }}
                  placeholder={placeholder}
                  disabled={isStreaming}
                  className={`w-full h-full bg-[var(--surface-1)] text-sm px-5 py-4 resize-none outline-none leading-relaxed placeholder:text-[var(--text-3)] focus:bg-[var(--surface)] transition-colors ${
                    listening ? 'text-[var(--text-3)] italic' : 'text-[var(--text)]'
                  }`}
                />
              )}
            </div>

            {/* Output panel — code mode only */}
            {editorMode === 'code' && (sbxRunning || sbxOutput || sbxError) && (
              <div className="flex-[2] min-h-0 border-t border-[var(--border)] overflow-y-auto">
                <SandboxOutput
                  output={sbxOutput}
                  error={sbxError}
                  durationMs={sbxDuration}
                  runtime={sbxRuntime}
                  runtimeVersion={sbxRuntimeVersion}
                  isRunning={sbxRunning}
                />
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="shrink-0 px-5 py-2 border-t border-[var(--border)] bg-[var(--surface-1)] flex items-center justify-between">
            <span className="text-xs text-[var(--text-3)]">
              {editorMode === 'code'
                ? (sbxRuntime === 'e2b' ? 'E2B microVM — run before submitting' : 'Run to verify, then submit')
                : (listening
                    ? <span className="text-[var(--red)] font-medium">Voice active — auto-sends after 2.5s silence</span>
                    : <>Press <kbd className="text-[10px] font-mono px-1.5 py-0.5 border border-[var(--border)] bg-[var(--surface-2)] rounded-sm">⌘ ↵</kbd> to submit</>)
              }
            </span>
            {solutionContent.length > 0 && (
              <span className="text-xs text-[var(--text-3)] tabular-nums font-mono">{solutionContent.length.toLocaleString()} chars</span>
            )}
          </div>
        </div>

      </div>

      {/* Grading overlay — shown while Claude generates the verdict.
          Minimal, performance-oriented: centered card with an animated
          phase indicator (Reviewing → Scoring → Verdict). No spinner gymnastics. */}
      {isFinalizing && <FinalizingOverlay />}

      {/* End-interview confirm modal — destructive action gate. */}
      {confirmEndOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="end-confirm-title"
          className="fixed inset-0 z-[100] flex items-center justify-center px-4"
          onKeyDown={(e) => { if (e.key === 'Escape') setConfirmEndOpen(false) }}
        >
          <div
            className="absolute inset-0 bg-black/40"
            onClick={() => setConfirmEndOpen(false)}
            aria-hidden="true"
          />
          <div className="relative card shadow-lg max-w-sm w-full">
            <div className="card-body">
              <h2 id="end-confirm-title" className="text-lg font-semibold mb-2">End interview now?</h2>
              <p className="text-sm text-[var(--text-2)] mb-1">
                Your verdict will be locked in based on the answers you&rsquo;ve given so far.
                {timer.totalRemaining > 0 && (
                  <> You still have <strong className="font-mono">{formatTime(timer.totalRemaining)}</strong> on the clock.</>
                )}
              </p>
              {nudgesUsed > 0 && (
                <p className="text-xs text-[var(--text-3)] mt-2">
                  This session used <strong>{nudgesUsed}</strong> nudge{nudgesUsed === 1 ? '' : 's'} — they&rsquo;ll be reflected in the verdict.
                </p>
              )}
              <div className="flex justify-end gap-2 mt-5">
                <button
                  onClick={() => setConfirmEndOpen(false)}
                  className="btn-secondary btn-sm"
                  autoFocus
                >
                  Keep going
                </button>
                <button
                  onClick={endInterview}
                  className="btn-danger btn-sm"
                >
                  End and grade
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Sub-components ───────────────────────────────────────────────────────────

function InterviewerAvatar({ name, isSpeaking }: { name: string; isSpeaking?: boolean }) {
  return (
    <div
      className={`w-9 h-9 rounded-full bg-[var(--text)] text-[var(--surface)] flex items-center justify-center text-sm font-semibold shrink-0 mt-0.5 transition-all ${
        isSpeaking ? 'ring-2 ring-[var(--brand)] ring-offset-2 ring-offset-[var(--surface)]' : ''
      }`}
    >
      {name[0]}
    </div>
  )
}

// Memoised: transcript entries are append-only (stable object identity), so
// once rendered, a message never re-renders — even while a new response
// streams in at up to 60 state updates/second. Without memo, every SSE chunk
// re-ran MarkdownText's regex parsing for the ENTIRE transcript (40+ turns ×
// 200 chunks per response = tens of thousands of redundant parses per turn).
const MessageRow = React.memo(function MessageRow({ entry, isFirst, personaName }: {
  entry: TranscriptEntry
  isFirst: boolean
  personaName: string
}) {
  // Legacy-content cleanup lives INSIDE the memoised component so it runs once
  // per message, not once per message per parent render.
  const content = React.useMemo(() => {
    let c = entry.content
    if (entry.role !== 'interviewer') return c
    // Legacy sessions have the full problem description injected into the
    // first interviewer message. Since the left panel already shows it,
    // trim that content so only the closing question is shown.
    if (isFirst) {
      const cutMarkers = [
        '\n\nSCENARIO\n', '\n\nProblem:', 'SCENARIO\n', '## Scenario',
        '\n\nA fintech', '\n\nYou are', '\n\nThe system',
      ]
      for (const marker of cutMarkers) {
        if (c.indexOf(marker) !== -1) {
          // Keep only the last paragraph (the actual first question)
          c = c.split('\n\n').filter(Boolean).pop() ?? c
          break
        }
      }
    }
    // Strip em / en dashes from legacy interviewer messages. The prompt
    // forbids them now, but older transcripts still have them.
    return c.replace(/[–—]\s*/g, '. ')
  }, [entry, isFirst])

  if (entry.role === 'user') {
    return (
      <div className="flex items-start gap-3 flex-row-reverse">
        <div className="w-9 h-9 rounded-full bg-[var(--brand-soft)] border border-[var(--brand-border)] flex items-center justify-center text-xs font-semibold text-[var(--brand)] shrink-0 mt-0.5">
          You
        </div>
        <div className="max-w-[78%] text-sm leading-relaxed px-4 py-3 bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--text)] rounded-md rounded-tr-sm shadow-sm">
          <p className="whitespace-pre-wrap">{entry.content}</p>
        </div>
      </div>
    )
  }
  return (
    <div className="flex items-start gap-3">
      <InterviewerAvatar name={personaName} />
      <div className="flex-1 text-sm leading-relaxed px-4 py-3 bg-[var(--surface-1)] text-[var(--text)] border border-[var(--border)] rounded-md rounded-tl-sm shadow-sm">
        <MarkdownText text={content} />
      </div>
    </div>
  )
})

function MicIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6" stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinecap="round" />
    </svg>
  )
}

function RunIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <polygon points="5,3 19,12 5,21" />
    </svg>
  )
}

function BoardIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <rect x="3" y="4" width="18" height="14" rx="1.5" />
      <path d="M8 22l2-4M16 22l-2-4" strokeLinecap="round" />
    </svg>
  )
}

// FinalizingOverlay — shown while Claude generates the verdict (5-15s).
// Walks through three labelled stages so the user sees progress instead of
// a static spinner. Stage advances are time-based (no real backend signal —
// the overlay disappears the moment the verdict actually returns).
function FinalizingOverlay() {
  const [stageIdx, setStageIdx] = useState(0)
  const STAGES = [
    'Reviewing your transcript',
    'Scoring against rubric criteria',
    'Generating verdict and feedback',
  ]
  useEffect(() => {
    const t1 = setTimeout(() => setStageIdx(1), 2500)
    const t2 = setTimeout(() => setStageIdx(2), 6000)
    return () => { clearTimeout(t1); clearTimeout(t2) }
  }, [])
  return (
    <div role="status" aria-live="polite" className="fixed inset-0 z-[110] flex items-center justify-center px-4 bg-[var(--surface)]/80 backdrop-blur-sm">
      <div className="w-full max-w-sm bg-[var(--surface-1)] border border-[var(--border)] rounded-md shadow-lg p-6">
        <div className="flex items-center gap-2.5 mb-4">
          <span className="w-2 h-2 rounded-full bg-[var(--brand)] animate-pulse" />
          <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-3)]">
            Grading in progress
          </span>
        </div>
        <h2 className="text-base font-semibold text-[var(--text)] mb-1">Locking in your verdict</h2>
        <p className="text-sm text-[var(--text-3)] mb-5">This usually takes 5–15 seconds.</p>
        <ol className="space-y-2.5">
          {STAGES.map((label, i) => {
            const isDone    = i < stageIdx
            const isCurrent = i === stageIdx
            return (
              <li key={i} className="flex items-center gap-3 text-sm">
                <span className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 text-xs ${
                  isDone     ? 'bg-[var(--brand)] text-[var(--brand-fg)]'
                  : isCurrent ? 'border-2 border-[var(--brand)] text-[var(--brand)]'
                  :             'border border-[var(--border)] text-[var(--text-3)]'
                }`}>
                  {isDone ? '✓' : isCurrent ? <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand)] animate-pulse" /> : i + 1}
                </span>
                <span className={isDone ? 'text-[var(--text-3)] line-through' : isCurrent ? 'text-[var(--text)] font-medium' : 'text-[var(--text-3)]'}>
                  {label}
                </span>
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}
