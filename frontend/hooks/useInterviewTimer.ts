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
  // Server-driven override. When the interviewer's advance_phase tool succeeds,
  // this is set to the new phase id; the hook then forces the phase indicator
  // forward, ignoring the time-based calculation. Time keeps ticking for the
  // total countdown — only the phase label and remaining-time are overridden.
  phaseOverride?: string | null,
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

  // Default: time-based phase computation
  let phaseStartSecs = 0
  let phaseIndex = PHASES.length - 1
  for (let i = 0; i < PHASES.length; i++) {
    const end = phaseStartSecs + PHASES[i].durationSecs
    if (totalElapsed < end) {
      phaseIndex = i
      break
    }
    if (i < PHASES.length - 1) phaseStartSecs += PHASES[i].durationSecs
  }

  // If the server has advanced the phase, snap forward (never backward).
  if (phaseOverride) {
    const overrideIdx = PHASES.findIndex(p => p.id === phaseOverride)
    if (overrideIdx > phaseIndex) {
      phaseIndex = overrideIdx
      // Recompute phaseStartSecs for the new index so the phase remaining
      // displays correctly (using the configured duration as a budget).
      phaseStartSecs = 0
      for (let i = 0; i < overrideIdx; i++) phaseStartSecs += PHASES[i].durationSecs
    }
  }

  const phase = PHASES[phaseIndex]
  const phaseElapsed   = totalElapsed - phaseStartSecs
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
