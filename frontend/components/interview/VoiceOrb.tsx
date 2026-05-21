'use client'

import type { SRState } from '@/hooks/useSpeechRecognition'
import type { TTSState } from '@/hooks/useSpeechSynthesis'

interface Props {
  srState:      SRState
  ttsState:     TTSState
  voiceEnabled: boolean
  onToggleVoiceMode: () => void
  onToggleMic:  () => void
  onMuteTTS:    () => void
  disabled?:    boolean
}

/**
 * Minimal voice control strip for the interview input area.
 *
 * Shows three possible states:
 *  1. Voice mode OFF  → "voice" toggle button (subtle)
 *  2. Voice mode ON, idle/listening → mic button + listening state
 *  3. TTS speaking    → "mute" button + waveform
 */
export default function VoiceOrb({
  srState,
  ttsState,
  voiceEnabled,
  onToggleVoiceMode,
  onToggleMic,
  onMuteTTS,
  disabled,
}: Props) {
  // Don't render at all if the API isn't available
  if (srState === 'unsupported') return null

  // Claude is speaking — show mute control
  if (ttsState === 'speaking') {
    return (
      <button
        onClick={onMuteTTS}
        className="flex items-center gap-1.5 text-[11px] px-3 py-1.5 border border-[var(--blue-border)] text-[var(--blue)] bg-[var(--blue-dim)] transition-all shrink-0"
        title="Stop interviewer speaking"
      >
        <WaveformBars color="var(--blue)" />
        <span>mute</span>
      </button>
    )
  }

  // Voice mode OFF — subtle pill to enable it
  if (!voiceEnabled) {
    return (
      <button
        onClick={onToggleVoiceMode}
        className="flex items-center gap-1.5 text-[11px] px-3 py-1.5 border border-[var(--border)] text-[var(--text-3)] hover:text-[var(--text)] hover:border-[var(--border-2)] transition-all shrink-0"
        title="Enable voice mode"
      >
        <MicIcon />
        <span>voice</span>
      </button>
    )
  }

  // Voice mode ON — show mic toggle + optional disable button
  return (
    <div className="flex items-center gap-1 shrink-0">
      <button
        onClick={onToggleMic}
        disabled={disabled}
        className={`flex items-center gap-1.5 text-[11px] px-3 py-1.5 border transition-all disabled:opacity-30 ${
          srState === 'listening'
            ? 'border-[var(--red-border)] text-[var(--red)] bg-[var(--red-dim)]'
            : 'border-[var(--border)] text-[var(--text-2)] hover:text-[var(--black)] hover:border-[var(--border-2)]'
        }`}
        title={srState === 'listening' ? 'Stop recording' : 'Start voice input'}
      >
        {srState === 'listening' ? (
          <WaveformBars color="var(--red)" />
        ) : (
          <MicIcon />
        )}
        <span>{srState === 'listening' ? 'listening…' : 'speak'}</span>
      </button>

      {/* Dim the voice mode off */}
      <button
        onClick={onToggleVoiceMode}
        className="text-[10px] text-[var(--text-3)] hover:text-[var(--text)] transition-colors px-1"
        title="Disable voice mode"
      >
        ×
      </button>
    </div>
  )
}

function MicIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" />
    </svg>
  )
}

function WaveformBars({ color }: { color: string }) {
  return (
    <span className="flex items-end gap-px" style={{ height: 12 }} aria-hidden>
      {[3, 6, 9, 7, 4, 8, 5].map((h, i) => (
        <span
          key={i}
          className="w-px rounded-full animate-pulse"
          style={{
            height: h,
            background: color,
            animationDelay: `${i * 80}ms`,
            animationDuration: '600ms',
          }}
        />
      ))}
    </span>
  )
}
