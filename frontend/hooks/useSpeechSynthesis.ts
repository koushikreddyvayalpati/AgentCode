'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

export type TTSState = 'idle' | 'speaking' | 'unsupported'

// Clause-level boundaries (comma/semicolon/colon as well as sentence ends).
// Chirp 3 HD has ~500ms first-audio latency, so waiting for a full sentence
// makes streamed responses feel laggy. Splitting on clause boundaries means
// audio starts as soon as the first comma arrives — close to real-time feel.
const SENTENCE_RE = /[^.!?…,;:\n]+[.!?…,;:\n]+/g

// Minimum chars before we'll send a fragment to TTS — avoids firing one
// API call for "Hi," then another for "I" then another for ", let's...".
// Below this threshold we keep buffering even past a clause boundary.
const MIN_CHUNK_CHARS = 8

async function fetchAudio(text: string): Promise<AudioBuffer | null> {
  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    if (!res.ok) return null
    const mp3 = await res.arrayBuffer()
    const ctx = new AudioContext()
    return await ctx.decodeAudioData(mp3)
  } catch {
    return null
  }
}

/**
 * Google Cloud TTS (Chirp 3 HD) drop-in replacement for browser SpeechSynthesis.
 *
 * Public API is identical to the old hook:
 *   speak(text)        — speak a complete string
 *   speakChunk(chunk)  — feed streaming tokens; sentences are spoken as they form
 *   flushSpeak()       — drain any trailing buffered text at end of stream
 *   cancel()           — stop immediately
 *   state              — 'idle' | 'speaking' | 'unsupported'
 */
export function useSpeechSynthesis() {
  const [state, setState] = useState<TTSState>('idle')

  // Serial playback queue — AudioBuffers decoded ahead of time, played one-by-one
  const queueRef = useRef<AudioBuffer[]>([])
  const playingRef = useRef(false)
  const cancelledRef = useRef(false)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const sourceRef = useRef<AudioBufferSourceNode | null>(null)

  // Streaming sentence accumulator
  const streamBufRef = useRef('')

  // Lazy AudioContext (must be created after a user gesture)
  const getCtx = useCallback((): AudioContext => {
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioContext()
    }
    return audioCtxRef.current
  }, [])

  const playNext = useCallback(() => {
    if (cancelledRef.current || queueRef.current.length === 0) {
      if (!cancelledRef.current) setState('idle')
      playingRef.current = false
      return
    }

    playingRef.current = true
    setState('speaking')
    const buf = queueRef.current.shift()!
    const ctx = getCtx()
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.connect(ctx.destination)
    sourceRef.current = src
    src.onended = () => {
      if (!cancelledRef.current) playNext()
    }
    src.start()
  }, [getCtx])

  // Enqueue one sentence: fetch audio then push to queue and start playing
  // if nothing is playing yet.
  const enqueue = useCallback(async (text: string) => {
    const t = text.trim()
    if (!t) return
    const buf = await fetchAudio(t)
    if (!buf || cancelledRef.current) return
    queueRef.current.push(buf)
    if (!playingRef.current) playNext()
  }, [playNext])

  const speak = useCallback((text: string) => {
    cancelledRef.current = false
    queueRef.current = []
    sourceRef.current?.stop()

    const sentences = text.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) ?? [text]
    sentences.forEach(s => enqueue(s))
  }, [enqueue])

  const speakChunk = useCallback((chunk: string) => {
    streamBufRef.current += chunk
    const out: string[] = []
    let m: RegExpExecArray | null
    let lastEnd = 0
    SENTENCE_RE.lastIndex = 0
    while ((m = SENTENCE_RE.exec(streamBufRef.current)) !== null) {
      // Skip fragments that are too short — wait for more text
      if (m[0].trim().length < MIN_CHUNK_CHARS) continue
      out.push(m[0])
      lastEnd = m.index + m[0].length
    }
    if (out.length === 0) return
    streamBufRef.current = streamBufRef.current.slice(lastEnd)
    cancelledRef.current = false
    out.forEach(s => enqueue(s))
  }, [enqueue])

  const flushSpeak = useCallback(() => {
    const trailing = streamBufRef.current.trim()
    streamBufRef.current = ''
    if (trailing) enqueue(trailing)
  }, [enqueue])

  const cancel = useCallback(() => {
    cancelledRef.current = true
    playingRef.current = false
    queueRef.current = []
    streamBufRef.current = ''
    try { sourceRef.current?.stop() } catch { /* already stopped */ }
    setState('idle')
  }, [])

  // Cleanup on unmount
  useEffect(() => () => {
    cancelledRef.current = true
    try { sourceRef.current?.stop() } catch { /* ok */ }
    audioCtxRef.current?.close()
  }, [])

  return { state, speak, speakChunk, flushSpeak, cancel }
}
