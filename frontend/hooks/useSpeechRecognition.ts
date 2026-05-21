'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

export type SRState = 'idle' | 'listening' | 'unsupported'

interface Options {
  /** Called on every interim+final result — use to update the textarea live */
  onTranscript: (text: string) => void
  /** Called after `silenceMs` of silence — use to auto-submit */
  onFinalTranscript: (text: string) => void
  /** Milliseconds of silence before onFinalTranscript fires (default 2500) */
  silenceMs?: number
  language?: string
}

/**
 * Thin wrapper around the browser Web Speech API.
 * - Zero server cost — everything runs in the browser
 * - Callbacks are stored in refs to avoid stale-closure bugs on fast re-renders
 * - Returns 'unsupported' state when the API is unavailable (Firefox, older Safari)
 */
export function useSpeechRecognition({
  onTranscript,
  onFinalTranscript,
  silenceMs = 2500,
  language = 'en-US',
}: Options) {
  const [state, setState] = useState<SRState>('idle')
  const supported = useRef(false)

  // Check support once on mount (SSR-safe)
  useEffect(() => {
    supported.current =
      typeof window !== 'undefined' &&
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ('SpeechRecognition' in window || 'webkitSpeechRecognition' in (window as any))
    if (!supported.current) setState('unsupported')
  }, [])

  // Keep callbacks in refs so the recognition event handlers never capture stale values
  const onTranscriptRef     = useRef(onTranscript)
  const onFinalTranscriptRef = useRef(onFinalTranscript)
  useEffect(() => { onTranscriptRef.current     = onTranscript     }, [onTranscript])
  useEffect(() => { onFinalTranscriptRef.current = onFinalTranscript }, [onFinalTranscript])

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recogRef        = useRef<any>(null)
  const silenceTimer    = useRef<ReturnType<typeof setTimeout> | null>(null)
  const accumulatedRef  = useRef('')  // confirmed final segments this session
  const interimRef      = useRef('')  // current unconfirmed interim

  const clearTimer = useCallback(() => {
    if (silenceTimer.current) { clearTimeout(silenceTimer.current); silenceTimer.current = null }
  }, [])

  const stop = useCallback((fireCallback = false) => {
    clearTimer()
    recogRef.current?.stop()
    recogRef.current = null
    setState('idle')
    if (fireCallback) {
      const full = (accumulatedRef.current + interimRef.current).trim()
      if (full) onFinalTranscriptRef.current(full)
    }
  }, [clearTimer])

  const start = useCallback(() => {
    if (!supported.current) return
    // Already listening — toggle off
    if (recogRef.current) { stop(false); return }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const SR: any =
      (window as any).SpeechRecognition ??
      (window as any).webkitSpeechRecognition

    if (!SR) return

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const recog: any = new SR()
    recog.continuous      = true
    recog.interimResults  = true
    recog.lang            = language
    recog.maxAlternatives = 1

    accumulatedRef.current = ''
    interimRef.current     = ''

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    recog.onresult = (event: any) => {
      clearTimer()
      let interim = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i]
        if (r.isFinal) {
          accumulatedRef.current += r[0].transcript + ' '
        } else {
          interim += r[0].transcript
        }
      }
      interimRef.current = interim
      onTranscriptRef.current((accumulatedRef.current + interim).trim())

      // Silence detection — fires onFinalTranscript after the user pauses
      silenceTimer.current = setTimeout(() => {
        stop(true)
      }, silenceMs)
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    recog.onerror = (e: any) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') {
        console.warn('SpeechRecognition error:', e.error)
      }
      stop(false)
    }

    recog.onend = () => {
      // Fires when browser ends the session (e.g. network drop, tab blur)
      // Our explicit stop() already sets state, so only clean up if still listed
      setState(prev => (prev === 'listening' ? 'idle' : prev))
    }

    recogRef.current = recog
    recog.start()
    setState('listening')
  }, [language, silenceMs, stop, clearTimer])

  const toggle = useCallback(() => {
    if (state === 'listening') stop(false)
    else start()
  }, [state, start, stop])

  // Cleanup on unmount
  useEffect(() => () => { clearTimer(); recogRef.current?.stop() }, [clearTimer])

  return { state, toggle, start, stop: () => stop(false) }
}
