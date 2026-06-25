'use client'

import { useEffect, useState } from 'react'

export type InterviewPhase = 'clarification' | 'answering' | 'deep_dive' | 'wrap_up'

export interface PhaseConfig {
  id: InterviewPhase
  label: string
  durationSecs: number
  hint: string
}

/** Total = 43 min — leaves 2 min buffer inside the 45-min limit */
export const PHASES: PhaseConfig[] = [
  { id: 'clarification', label: 'Clarification', durationSecs: 180,  hint: 'Ask about anything unclear in the problem' },
  { id: 'answering',     label: 'Core Answer',   durationSecs: 1200, hint: 'Walk through your full solution approach' },
  { id: 'deep_dive',     label: 'Deep Dive',     durationSecs: 900,  hint: 'Probing follow-ups — edge cases & scale' },
  { id: 'wrap_up',       label: 'Wrap-up',       durationSecs: 300,  hint: 'Summarise key decisions & open questions' },
]

export interface InterviewTimerState {
  phase: PhaseConfig
  phaseIndex: number
  /** Seconds elapsed in the current phase */
  phaseElapsed: number
  /** Seconds remaining in the current phase */
  phaseRemaining: number
  totalElapsed: number
  totalRemaining: number
  /** True when ≤ 30 s left in the current phase */
  isPhaseEnding: boolean
}

export function useInterviewTimer(
  startedAt: string | null,
  limitSecs: number,
  // Server-driven phase. The interviewer advances phases conversationally via
  // the advance_phase tool, NOT on a wall-clock schedule — so this, not the
  // time-ladder, is the source of truth for which phase the session is in.
  // Hydrated from the persisted current_phase on mount and updated live when
  // a phase_change SSE event fires. When null/unknown, we fall back to the
  // time-ladder estimate (only relevant before the first advance).
  phaseOverride?: string | null,
  // When the current phase began (ISO8601). Lets us compute phase-elapsed as
  // (now − phaseEnteredAt), which survives a refresh exactly. Without it we
  // approximate from the time-ladder boundary, which desyncs whenever the
  // conversation pace differs from the configured phase budget.
  phaseEnteredAt?: string | null,
): InterviewTimerState {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const totalElapsed = startedAt
    ? Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000))
    : 0
  const totalRemaining = Math.max(0, limitSecs - totalElapsed)

  // Time-ladder estimate — the cumulative phase position implied by elapsed
  // time. Used only as a fallback when the server hasn't told us the phase yet.
  let ladderStartSecs = 0
  let ladderIdx = PHASES.length - 1
  for (let i = 0; i < PHASES.length; i++) {
    const end = ladderStartSecs + PHASES[i].durationSecs
    if (totalElapsed < end) {
      ladderIdx = i
      break
    }
    if (i < PHASES.length - 1) ladderStartSecs += PHASES[i].durationSecs
  }

  // Resolve the authoritative phase index. Server phase wins outright when
  // present and valid; otherwise the time-ladder estimate stands in.
  const overrideIdx = phaseOverride ? PHASES.findIndex(p => p.id === phaseOverride) : -1
  const phaseIndex = overrideIdx >= 0 ? overrideIdx : ladderIdx
  const phase = PHASES[phaseIndex]

  // Phase-elapsed: prefer the exact (now − phaseEnteredAt) when we have a
  // server timestamp. This is what makes a refresh resume the phase clock
  // precisely. Fall back to the ladder boundary only when the timestamp is
  // missing (e.g. a stale cached session payload, or before hydration).
  let phaseElapsed: number
  if (phaseEnteredAt) {
    phaseElapsed = Math.max(0, Math.floor((now - new Date(phaseEnteredAt).getTime()) / 1000))
  } else if (overrideIdx >= 0) {
    // Server phase known but no entry timestamp: anchor to that phase's
    // ladder start so remaining is at least computed against the right budget.
    let s = 0
    for (let i = 0; i < overrideIdx; i++) s += PHASES[i].durationSecs
    phaseElapsed = Math.max(0, totalElapsed - s)
  } else {
    phaseElapsed = Math.max(0, totalElapsed - ladderStartSecs)
  }

  const phaseRemaining = Math.max(0, phase.durationSecs - phaseElapsed)
  const isPhaseEnding  = phaseRemaining > 0 && phaseRemaining <= 30

  return { phase, phaseIndex, phaseElapsed, phaseRemaining, totalElapsed, totalRemaining, isPhaseEnding }
}

/** Format seconds as m:ss */
export function formatTime(secs: number): string {
  const m = Math.floor(secs / 60)
  const s = secs % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}
