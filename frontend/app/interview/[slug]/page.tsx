'use client'

import React, { useState, useCallback, useRef, useEffect, use } from 'react'
import { useSession } from 'next-auth/react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { APIError, interviews, problems, sandbox, TRACK_CATEGORIES, type InterviewSession, type TranscriptEntry, type Problem } from '@/lib/api'
import { fetchSSE, SSEDropError } from '@/lib/sse'
import VerdictCard from '@/components/interview/VerdictCard'
import InterviewAvatar from '@/components/interview/InterviewAvatar'
import UserCameraTile from '@/components/interview/UserCameraTile'
import SandboxOutput from '@/components/sandbox/SandboxOutput'
import Scratchpad from '@/components/interview/Scratchpad'
import { useSpeechRecognition } from '@/hooks/useSpeechRecognition'
import { useSpeechSynthesis } from '@/hooks/useSpeechSynthesis'
import { useInterviewTimer, PHASES, formatTime } from '@/hooks/useInterviewTimer'

const ProblemMarkdown = dynamic(() => import('@/components/markdown/ProblemMarkdown'))
const MonacoEditor = dynamic(() => import('@/components/editor/MonacoEditor'), { ssr: false })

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
  return <InterviewWorkspace key={slug} slug={slug} />
}

type PendingTurn = { id: string; text: string; isNudge: boolean }

function InterviewWorkspace({ slug }: { slug: string }) {
  const router = useRouter()
  const { data: session, status: authStatus, update: refreshSession } = useSession()
  const accessToken = session?.accessToken
  const ownerID = session?.user?.id
  const tokenRef = useRef(accessToken)
  useEffect(() => { tokenRef.current = accessToken }, [accessToken])
  const [resumeStatus, setResumeStatus] = useState<'checking' | 'ready' | 'failed'>('checking')
  const [resumeAttempt, setResumeAttempt] = useState(0)
  const [pendingTurn, setPendingTurn] = useState<PendingTurn | null>(null)
  const [draftReadyKey, setDraftReadyKey] = useState<string | null>(null)
  const [needsSync, setNeedsSync] = useState(false)
  const [endError, setEndError] = useState<string | null>(null)
  const hasToken = Boolean(accessToken)
  const getAccessToken = useCallback(async (token: string) => {
    const expires = jwtExp(token)
    if (expires === null || Date.now() + 90_000 < expires) return token
    const refreshed = await refreshSession()
    return refreshed?.accessToken ?? token
  }, [refreshSession])
  const hasPro = session?.user?.tier === 'pro' || session?.user?.tier === 'team'
  const [interview, setInterview]     = useState<InterviewSession | null>(null)
  const [problem,   setProblem]       = useState<Problem | null>(null)
  // stage: idle → loading problem → reading → starting session → active
  const [stage, setStage]             = useState<'idle' | 'reading' | 'starting' | 'active'>('idle')
  const [message,   setMessage]       = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamText,  setStreamText] = useState('')
  const conversationRef  = useRef<HTMLDivElement>(null)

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
  const nudgesUsed = interview?.transcript?.filter(turn => turn.is_nudge && turn.role === 'user').length ?? 0
  // Pacing hints derived from committed answers. The server owns grading.
  const [axesTouched, setAxesTouched] = useState<Set<string>>(new Set())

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
    const conversation = conversationRef.current
    conversation?.scrollTo({ top: conversation.scrollHeight, behavior: isStreaming ? 'auto' : 'smooth' })
  }, [interview?.transcript, streamText, isStreaming])

  const tts = useSpeechSynthesis()

  // Reading timer (counts up; after 120 s the Begin button highlights)
  const readingElapsed = useReadingTimer(stage === 'reading')
  const READING_SOFT_SECS = 120

  // Interview phase timer — must be declared before any useEffect that reads it
  const timer = useInterviewTimer(
    interview?.started_at ?? null,
    interview?.time_limit_secs ?? 2700,
    interview?.current_phase,
    interview?.phase_entered_at,
  )


  const sessionID = interview?.id
  const draftKey = ownerID && sessionID ? `agentcode:interview-draft:${ownerID}:${sessionID}` : null

  useEffect(() => {
    if (!draftKey) return
    setPendingTurn(null)
    setMessage('')
    setCodeValue('')
    setEditorMode('text')
    try {
      const raw = sessionStorage.getItem(draftKey)
      if (raw) {
        const draft = JSON.parse(raw)
        if (typeof draft.message === 'string') setMessage(draft.message)
        if (typeof draft.code === 'string') setCodeValue(draft.code)
        if (draft.mode === 'code') setEditorMode('code')
        if (CODE_LANGS.some(language => language.id === draft.language)) setCodeLang(draft.language)
        if (draft.pending && typeof draft.pending.id === 'string' && typeof draft.pending.text === 'string') {
          setPendingTurn(draft.pending)
        }
      }
    } catch { /* drafts are best effort */ }
    setDraftReadyKey(draftKey)
  }, [draftKey])

  useEffect(() => {
    if (!draftKey || draftReadyKey !== draftKey) return
    try {
      if (interview?.completed) sessionStorage.removeItem(draftKey)
      else sessionStorage.setItem(draftKey, JSON.stringify({ message, code: codeValue, mode: editorMode, language: codeLang, pending: pendingTurn }))
    } catch { /* storage can be unavailable */ }
  }, [draftKey, draftReadyKey, interview?.completed, message, codeValue, editorMode, codeLang, pendingTurn])

  const committedTurn = pendingTurn && interview?.transcript?.some(turn => turn.turn_id === pendingTurn.id)
  useEffect(() => {
    if (!committedTurn || !pendingTurn) return
    setMessage(value => value.trim() === pendingTurn.text ? '' : value)
    setCodeValue(value => value.trim() === pendingTurn.text ? '' : value)
    setPendingTurn(null)
    setSendError(null)
  }, [committedTurn, pendingTurn])

  const syncInterview = useCallback(async (id: string, token: string, signal?: AbortSignal) => {
    const current = await interviews.get(id, token, signal)
    if (!signal?.aborted) setInterview(current)
    return current
  }, [])

  const processing = Boolean(interview?.processing || needsSync)
  useEffect(() => {
    if (!processing || !sessionID || !hasToken || isStreaming) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      const token = tokenRef.current
      if (!token || controller.signal.aborted) return
      try {
        const latest = await syncInterview(sessionID!, token, controller.signal)
        if (!latest.processing) {
          setNeedsSync(false)
          return
        }
      } catch { /* retry read-only recovery while this session is open */ }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2500)
    }
    timer = setTimeout(poll, 1500)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [processing, sessionID, hasToken, isStreaming, syncInterview])

  const sendWithText = useCallback(async (text: string, isNudge = false) => {
    const userMsg = text.trim()
    if (!accessToken || !sessionID || !userMsg || sendAbortRef.current || processing || timer.totalRemaining === 0) return

    // Restrict the convenience command to explicit requests so quoted text
    // or code containing the phrase is still sent as an interview answer.
    if (/^(?:please )?(?:end (?:the|this) interview|stop the interview)[.!]?$/i.test(userMsg)) {
      setConfirmEndOpen(true)
      return
    }

    const attempt = pendingTurn?.text === userMsg && pendingTurn.isNudge === isNudge
      ? pendingTurn
      : { id: crypto.randomUUID(), text: userMsg, isNudge }
    const controller = new AbortController()
    sendAbortRef.current = controller
    setPendingTurn(attempt)
    setIsStreaming(true)
    setStreamText('')
    setSendError(null)
    tts.cancel()
    streamAccRef.current = ''

    let token = accessToken
    try {
      token = await getAccessToken(token)
      let done = false
      let streamError: string | undefined
      const onChunk = (chunk: string) => {
        streamAccRef.current += chunk
        if (streamRafRef.current == null) {
          streamRafRef.current = requestAnimationFrame(() => {
            streamRafRef.current = null
            setStreamText(streamAccRef.current)
          })
        }
        if (hasPro) tts.speakChunk(chunk.replace(/[–—]\s*/g, '. '))
      }
      await fetchSSE(
        `/api/v1/interviews/${sessionID}/respond`, token, onChunk, () => { done = true },
        { message: userMsg, turn_id: attempt.id, is_nudge: isNudge }, controller.signal,
        (name, data) => {
          if (name === 'delta') {
            const chunk = JSON.parse(data)
            if (typeof chunk === 'string') onChunk(chunk)
          } else if (name === 'error') {
            streamError = data
          }
        },
      )
      if (streamError) throw new Error(streamError)
      if (!done) throw new SSEDropError('The reply did not finish.')
      if (hasPro) tts.flushSpeak()
      await syncInterview(sessionID, token, controller.signal)
    } catch (err) {
      if (controller.signal.aborted) return
      tts.cancel()
      setNeedsSync(true)
      setSendError(err instanceof SSEDropError
        ? 'Connection interrupted. Checking what was saved before you retry.'
        : err instanceof Error ? err.message : 'Could not send your answer.')
    } finally {
      if (!controller.signal.aborted) {
        setIsStreaming(false)
        cancelStreamFlush()
        setStreamText('')
      }
      sendAbortRef.current = null
    }
  }, [accessToken, sessionID, processing, timer.totalRemaining, pendingTurn, tts, getAccessToken, hasPro, syncInterview, cancelStreamFlush])

  const requestNudge = useCallback(() => {
    if (trainingMode !== 'practice') return
    void sendWithText("I'm a bit stuck. Could you give me a small nudge in the right direction, without giving away the answer?", true)
  }, [trainingMode, sendWithText])

  const sr = useSpeechRecognition({
    onTranscript:      (text) => { setEditorMode('text'); setMessage(text) },
    onFinalTranscript: (text) => { void sendWithText(text) },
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

  useEffect(() => {
    const answer = interview?.transcript?.filter(turn => turn.role === 'user').map(turn => turn.content).join(' ').toLowerCase() ?? ''
    const covered = (problem?.eval_rubric ?? []).filter(axis => {
      const keyword = axis.criterion.toLowerCase().split(/[\s_-]/).find(word => word.length > 3)
      return keyword && answer.includes(keyword)
    })
    setAxesTouched(new Set(covered.map(axis => axis.criterion)))
  }, [interview?.transcript, problem?.eval_rubric])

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
    if (!hasPro || openingSpokenRef.current) return
    if (stage !== 'active' || !interview?.transcript) return
    if (interview.transcript.length !== 1) return
    const first = interview.transcript[0]
    if (first.role !== 'interviewer' || !first.content) return
    openingSpokenRef.current = true
    tts.speak(first.content)
  }, [stage, interview?.transcript, tts, hasPro])
  useEffect(() => {
    if (srRef.current.state === 'unsupported') return
    const ttsBusy = tts.state === 'speaking'
    const sending = isStreaming
    const wantMic = hasPro && voiceMode && stage === 'active' && !ttsBusy && !sending && !processing && timer.totalRemaining > 0 && !interview?.completed
    if (wantMic && srRef.current.state === 'idle') {
      srRef.current.start()
    } else if (!wantMic && srRef.current.state === 'listening') {
      srRef.current.stop()
    }
  }, [hasPro, voiceMode, stage, tts.state, isStreaming, interview?.completed, sr.state, processing, timer.totalRemaining])

  const [loadError, setLoadError] = useState<string | null>(null)
  const [showUpgrade, setShowUpgrade] = useState(false)

  const useSessionURL = useCallback((id?: string) => {
    const target = new URL(window.location.href)
    if (id) target.searchParams.set('session', id)
    else target.searchParams.delete('session')
    window.history.replaceState(window.history.state, '', target)
  }, [])

  useEffect(() => {
    const token = tokenRef.current
    if (!hasToken || !token) return
    const controller = new AbortController()
    setResumeStatus('checking')
    setInterview(null)
    setProblem(null)
    setStage('idle')
    setNeedsSync(false)
    const requested = new URLSearchParams(window.location.search).get('session')
    async function resume(token: string) {
      try {
        const [candidate, catalogQuestion] = requested
          ? [await interviews.get(requested, token, controller.signal), null]
          : await Promise.all([
            interviews.active(slug, token, controller.signal),
            problems.get(slug, token, controller.signal).catch((err: unknown) => {
              if (err instanceof APIError && err.status === 404) return null
              throw err
            }),
          ])
        if (candidate?.problem_slug && candidate.problem_slug !== slug) throw new APIError('Session belongs to another problem.', 404)
        const savedQuestion = requested && !candidate?.completed
          ? await problems.get(slug, token, controller.signal).catch((err: unknown) => {
            if (err instanceof APIError && err.status === 404) return null
            throw err
          }) : catalogQuestion
        if (controller.signal.aborted) return
        if (!candidate && !savedQuestion) throw new APIError('Question not found.', 404)
        setProblem(savedQuestion)
        if (candidate) {
          setInterview(candidate)
          setStage('active')
          useSessionURL(candidate.id)
        }
        setResumeStatus('ready')
      } catch (err) {
        if (controller.signal.aborted) return
        setLoadError(err instanceof APIError && err.status === 404
          ? (requested ? 'This saved interview could not be found.' : 'This interview question could not be found.')
          : 'Could not load this question or check for saved progress. Please try again.')
        setResumeStatus('failed')
      }
    }
    void resume(token)
    return () => controller.abort()
  }, [slug, ownerID, hasToken, resumeAttempt, useSessionURL])

  // Step 2: begin session after reading
  const beginInterview = useCallback(async () => {
    if (!session?.accessToken || !problem) return
    setStage('starting')
    setLoadError(null)
    setShowUpgrade(false)
    try {
      const sess = await interviews.start({ problem_id: problem.id, mode: 'practice' }, session.accessToken)
      setInterview(sess)
      useSessionURL(sess.id)
      setStage('active')
    } catch (err) {
      if (err instanceof APIError && err.status === 402) {
        setLoadError(err.message)
        setShowUpgrade(!hasPro)
      } else {
        setLoadError('Could not start the interview session. Please try again.')
      }
      setStage('reading')
    }
  }, [session, problem, hasPro, useSessionURL])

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
    if (!accessToken || !sessionID || isStreaming || isFinalizing || processing) return
    sr.stop()
    tts.cancel()
    setConfirmEndOpen(false)
    setEndError(null)
    setIsFinalizing(true)
    try {
      const result = await interviews.end(sessionID, await getAccessToken(accessToken))
      setInterview(result)
      router.refresh()
    } catch (err) {
      setNeedsSync(true)
      setEndError(err instanceof APIError && err.status === 409
        ? err.message
        : 'Could not finalize your interview. Try again after the session finishes syncing.')
    } finally {
      setIsFinalizing(false)
    }
  }, [accessToken, sessionID, isStreaming, isFinalizing, processing, sr, tts, router, getAccessToken])

  const countdownSession = useRef<string | null>(null)
  useEffect(() => {
    if (stage !== 'active' || !sessionID || interview?.completed) return
    if (timer.totalRemaining > 0) {
      countdownSession.current = sessionID
    } else if (countdownSession.current === sessionID && !isStreaming && !isFinalizing && !processing) {
      countdownSession.current = null
      void endInterview()
    }
  }, [stage, sessionID, interview?.completed, timer.totalRemaining, isStreaming, isFinalizing, processing, endInterview])

  function returnToLaunch() {
    useSessionURL()
    if (interview?.completed && !problem) {
      setResumeStatus('checking')
      setResumeAttempt(value => value + 1)
      return
    }
    setInterview(null)
    setStage(problem ? 'reading' : 'idle')
    setEndError(null)
    setSendError(null)
    setNeedsSync(false)
  }

  if (authStatus === 'loading' || (hasToken && !session?.error && resumeStatus === 'checking')) {
    return <div className="page p-6 text-center" role="status">Checking for your saved interview…</div>
  }
  if (resumeStatus === 'failed' && hasToken) {
    return <div className="page mx-auto max-w-md space-y-3 p-6 text-center">
      <p role="alert">{loadError}</p>
      <button type="button" className="btn-primary" onClick={() => setResumeAttempt(value => value + 1)}>Try again</button>
      <Link className="btn-secondary ml-2" href="/interview">Back to interviews</Link>
    </div>
  }

  // ── Not signed in ──────────────────────────────────────────────────────────
  if (!hasToken || session?.error) {
    return (
      <div className="page flex items-center justify-center" style={{ minHeight: 'calc(100vh - 49px)' }}>
        <Link
          href={`/login?callbackUrl=${encodeURIComponent(`/interview/${slug}`)}`}
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            router.push(`/login?callbackUrl=${encodeURIComponent(window.location.pathname + window.location.search)}`)
          }}
          className="btn-primary"
        >Sign in to access interview mode</Link>
      </div>
    )
  }

  if (stage === 'idle') {
    const locked = Boolean(problem && !problem.description && !hasPro && problem.tier_required !== 'free')
    const persona = getPersona(problem?.company_tags)
    const topic = TRACK_CATEGORIES.find(category => category.value === problem?.category)?.label
    return (
      <div className="page bg-[var(--surface)]">
        <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
          <Link href="/interview" className="text-sm font-medium text-[var(--text-2)] underline underline-offset-4">← Interview questions</Link>
          <section className="mt-5 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-sm">
            <div className="p-5 sm:p-7">
              <div className="mb-3 flex flex-wrap gap-2 text-xs font-medium text-[var(--text-2)]">
                {problem?.difficulty && <span className="rounded border border-[var(--border)] px-2 py-1 capitalize">{problem.difficulty}</span>}
                {problem?.problem_type && <span className="rounded border border-[var(--border)] px-2 py-1 capitalize">{problem.problem_type}</span>}
                {topic && <span className="rounded border border-[var(--border)] px-2 py-1">{topic}</span>}
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)] sm:text-3xl">{problem?.title ?? slug.replace(/-/g, ' ')}</h1>
              <p className="mt-2 text-sm text-[var(--text-2)]">45 minutes · Simulated interviewer {persona.name}</p>
              {problem?.company_tags?.length ? <p className="mt-3 text-sm capitalize text-[var(--text-2)]">{problem.company_tags.join(' · ')}</p> : null}
            </div>
            <ol className="grid grid-cols-2 gap-3 border-y border-[var(--border)] bg-[var(--surface)] px-5 py-4 sm:grid-cols-4 sm:px-7" aria-label="Interview phases">
              {PHASES.map(phase => (
                <li key={phase.id} className="min-w-0 text-sm font-medium text-[var(--text)]">{phase.label}<span className="block text-xs font-normal text-[var(--text-2)]">{Math.round(phase.durationSecs / 60)} min</span></li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center justify-between gap-4 p-5 sm:px-7">
              <p className="text-sm text-[var(--text-2)]">{locked ? 'This question requires Pro.' : 'Read the prompt before starting the timer.'}</p>
              {locked ? <Link href="/pricing" className="btn-primary">See Pro plans</Link>
                : <button type="button" disabled={!problem} onClick={() => { setLoadError(null); setShowUpgrade(false); setStage('reading') }} className="btn-primary">Read question →</button>}
            </div>
          </section>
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
              {problem?.problem_type && (
                <span className="rounded-sm border border-[var(--border)] bg-[var(--surface-1)] px-2.5 py-1 text-xs font-medium capitalize text-[var(--text-2)]">
                  {problem.problem_type}
                </span>
              )}
              <span className="rounded-sm border border-[var(--border)] bg-[var(--surface-1)] px-2.5 py-1 text-xs text-[var(--text-2)]">45 min interview</span>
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
          <div className="max-w-prose">
            <ProblemMarkdown src={problem?.description ?? ''} />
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
                {problem.eval_rubric.map(r => {
                  const label = r.criterion.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
                  return (
                    <li key={r.criterion} className="flex items-center gap-3 px-5 py-3">
                      <span className="text-sm text-[var(--text)] font-medium flex-1">{label}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="w-20 h-1.5 bg-[var(--surface-3)] rounded-sm overflow-hidden">
                          <div className="h-full bg-[var(--brand)] rounded-sm" style={{ width: `${Math.max(0, Math.min(100, r.weight))}%` }} />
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
              {loadError ? <p role="alert" className="text-[var(--red)]">{loadError}</p> : readingDone
                ? <span className="text-[var(--text-2)]">Take your time. The clock starts when you begin.</span>
                : <>Suggested reading: <span className="font-mono tabular-nums text-[var(--text)]">{Math.ceil((READING_SOFT_SECS - readingElapsed) / 60)}m</span> remaining. You can begin anytime.</>}
            </div>
            {showUpgrade ? (
              <Link href="/pricing" className="btn-primary shrink-0">See Pro plans</Link>
            ) : <button
              onClick={beginInterview}
              disabled={stage === 'starting'}
              className="inline-flex items-center gap-2 text-sm font-semibold px-5 py-2 bg-[var(--brand)] text-[var(--brand-fg)] hover:bg-[var(--brand-hover)] rounded-sm transition-colors disabled:opacity-40 shadow-sm shrink-0"
            >
              {stage === 'starting'
                ? <><span className="spinner" /> Starting…</>
                : <>Begin interview <span aria-hidden>→</span></>}
            </button>}
          </div>
        </div>
      </div>
    )
  }

  // ── Verdict ────────────────────────────────────────────────────────────────
  if (interview?.completed) {
    return (
      <div className="page">
        <div className="mx-auto max-w-[84rem] px-4 pb-10 pt-5 sm:px-6 lg:px-8">
          <VerdictCard session={interview} onRetake={returnToLaunch} />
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

  // The active solution content (text or code editor)
  const solutionContent = editorMode === 'code' ? codeValue : message

  // Send whatever is in the active editor
  function handleSend() {
    const content = solutionContent.trim()
    if (!content || isStreaming || processing || timer.totalRemaining === 0) return
    void sendWithText(content)
  }

  // Text placeholder varies by phase
  const placeholder = listening
    ? 'Listening… speak your answer'
    : isClarification && isFirstTurn
    ? 'Ask a clarifying question about the problem…'
    : isClarification
    ? 'Type your next question or start your answer…'
    : isFirstTurn
    ? 'Describe your approach and the trade-offs you considered…'
    : 'Continue your answer…'

  return (
    <div className="flex h-[calc(100dvh-49px)] min-h-[32rem] bg-[var(--surface)]">

      <section aria-labelledby="interview-question-title" className="hidden min-w-0 w-[42%] shrink-0 flex-col border-r border-[var(--border)] lg:flex">
        <header className="shrink-0 border-b border-[var(--border)] bg-[var(--surface-1)] px-6 py-4">
          <h1 id="interview-question-title" className="text-lg font-semibold leading-snug">
            {problem?.title ?? interview.problem?.title ?? slug.replace(/-/g, ' ')}
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {problem?.difficulty && (
              <span className="font-medium capitalize" style={{ color: DIFF_COLOR[problem.difficulty] }}>
                {problem.difficulty}
              </span>
            )}
            {problem?.category && (
              <span className="capitalize text-[var(--text-2)]">{problem.category.replace(/_/g, ' ')}</span>
            )}
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5" tabIndex={0} role="region" aria-label="Problem statement">
          {problem?.description
            ? <ProblemMarkdown src={problem.description} />
            : <p className="text-sm text-[var(--text-3)]">Problem statement unavailable.</p>}
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════
          RIGHT PANEL — Top bar + solution editor + conversation history
          ═══════════════════════════════════════════════════════════════ */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">

        {/* Scratchpad — overlay on this pane only (problem panel stays visible).
            relative + z-30 above the editor/chat below. */}
        <Scratchpad open={scratchpadOpen} onClose={() => setScratchpadOpen(false)} />

        {/* ── Top bar — session control ── */}
        <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface-1)]">
          {problem?.description && (
            <details className="border-b border-[var(--border)] px-4 py-2 lg:hidden">
              <summary className="cursor-pointer text-sm font-medium">Problem statement <span className="ml-1 text-[var(--text-2)]">· {problem.title}</span></summary>
              <div className="max-h-[min(12rem,24dvh)] overflow-y-auto py-3"><ProblemMarkdown src={problem.description} /></div>
            </details>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 min-w-0">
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
            {hasPro && sr.state !== 'unsupported' && (() => {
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
              disabled={isStreaming || processing || isFinalizing}
              className="disabled:opacity-50 text-xs font-medium px-2.5 py-1 border border-[var(--red-border)] text-[var(--red)] hover:bg-[var(--red-dim)] rounded-md transition-colors shrink-0"
              aria-label="End interview"
            >
              End
            </button>
          </div>

          {processing && <p role="status" className="px-4 py-2 text-xs">Checking saved interview progress…</p>}
          {endError && <p role="alert" className="px-4 py-2 text-xs text-[var(--red)]">{endError}</p>}
          {timer.totalRemaining === 0 && (
            <div className="flex flex-wrap items-center gap-3 px-4 py-2 text-xs">
              <span>Time is up. You can still get a verdict for your saved answers.</span>
              <button type="button" className="btn-secondary btn-sm" onClick={returnToLaunch} disabled={processing || isFinalizing || isStreaming}>Start another interview</button>
            </div>
          )}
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
                size={40}
              />
              <div className="flex flex-col">
                <span className="text-sm font-semibold text-[var(--text)] leading-tight">{persona.name}</span>
                <span className="text-xs text-[var(--text-3)] leading-tight">
                  {speaking ? <span className="text-[var(--brand)] font-medium">Speaking…</span> :
                   listening ? <span className="text-[var(--red)] font-medium">Listening…</span> :
                   isStreaming ? <span className="text-[var(--yellow)] font-medium">Thinking…</span> :
                   persona.co}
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
          <div ref={conversationRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain bg-[var(--surface)] px-3 py-4 sm:px-5" role="region" aria-label="Interview conversation" tabIndex={0}>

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
              <MessageRow key={i} entry={entry} openingProblem={i === 0 ? problem?.description : undefined} personaName={persona.name} />
            ))}

            {isStreaming && pendingTurn && (
              <p className="ml-auto max-w-[85%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-[var(--surface-2)] px-3 py-2 text-sm">{pendingTurn.text}</p>
            )}
            {/* Streaming response */}
            {(isStreaming || streamText) && (
              <div className="flex items-start gap-3">
                <InterviewerAvatar name={persona.name} isSpeaking={speaking} />
                <div className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-4 py-3">
                  {streamText
                    ? <ProblemMarkdown src={streamText} generated />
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

          </div>
        </div>

        <section aria-labelledby="answer-heading" className={`flex shrink-0 flex-col border-t border-[var(--border-2)] bg-[var(--surface-1)] ${
          editorMode === 'code' ? 'h-[clamp(14rem,45%,32rem)]' : 'h-[clamp(11rem,30%,16rem)]'
        }`}>
          {/* Toolbar */}
          <div className="flex flex-wrap items-center gap-2 px-3 sm:px-5 py-2.5 border-b border-[var(--border)] bg-[var(--surface-1)] shrink-0">
            <h2 id="answer-heading" className="text-sm font-semibold">Your answer</h2>

            {/* Text / Code toggle */}
            <div role="group" aria-label="Answer format" className="inline-flex rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5">
              <button
                onClick={() => setEditorMode('text')}
                aria-pressed={editorMode === 'text'}
                className={`rounded text-xs font-medium px-3 py-1.5 transition-colors ${
                  editorMode === 'text'
                    ? 'bg-[var(--brand)] text-[var(--brand-fg)]'
                    : 'text-[var(--text-3)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]'
                }`}
              >
                Text
              </button>
              <button
                onClick={() => setEditorMode('code')}
                aria-pressed={editorMode === 'code'}
                className={`rounded text-xs font-medium px-3 py-1.5 transition-colors ${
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
                aria-label="Programming language"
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
            {hasPro && editorMode === 'text' && sr.state !== 'unsupported' && (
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
                    ariaLabel: 'Your code answer',
                    fontSize: 13,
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
                  aria-labelledby="answer-heading"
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
                  className={`h-full w-full resize-none bg-[var(--surface)] px-4 py-3 text-sm leading-6 outline-none placeholder:text-[var(--text-3)] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--brand)] sm:px-5 ${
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
          <div className="flex shrink-0 items-center gap-3 border-t border-[var(--border)] px-3 py-2 sm:px-5">
            <span className="mr-auto text-xs text-[var(--text-3)]">
              {editorMode === 'code'
                ? (sbxRuntime === 'e2b' ? 'E2B sandbox' : 'Run your code before submitting')
                : (listening
                    ? <span className="text-[var(--red)] font-medium">Voice active — auto-sends after 2.5s silence</span>
                    : <span className="hidden sm:inline"><kbd>Ctrl / ⌘ + Enter</kbd> to send</span>)
              }
            </span>
            {solutionContent.length > 0 && (
              <span className="hidden shrink-0 text-xs tabular-nums text-[var(--text-3)] sm:inline">{solutionContent.length.toLocaleString()} chars</span>
            )}
            <button
              type="button"
              onClick={handleSend}
              disabled={isStreaming || processing || timer.totalRemaining === 0 || !solutionContent.trim()}
              className="btn-primary btn-sm ml-auto shrink-0"
            >
              {isStreaming ? 'Sending…' : 'Send answer'}
            </button>
          </div>
        </section>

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

// Keep saved turns stable while a new reply streams.
const MessageRow = React.memo(function MessageRow({ entry, openingProblem, personaName }: {
  entry: TranscriptEntry
  openingProblem?: string
  personaName: string
}) {
  const content = openingProblem
    ? entry.content.replace(openingProblem.trim(), '').trim() || entry.content
    : entry.content

  if (entry.role === 'user') {
    return (
      <div className="flex items-start gap-3 flex-row-reverse">
        <div className="w-9 h-9 rounded-full bg-[var(--brand-soft)] border border-[var(--brand-border)] flex items-center justify-center text-xs font-semibold text-[var(--brand)] shrink-0 mt-0.5">
          You
        </div>
        <div className="max-w-[78%] text-sm leading-relaxed px-4 py-3 bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--text)] rounded-md rounded-tr-sm shadow-sm">
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{entry.content}</p>
        </div>
      </div>
    )
  }
  return (
    <div className="flex items-start gap-3">
      <InterviewerAvatar name={personaName} />
      <div className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-4 py-3">
        <ProblemMarkdown src={content} generated />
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
