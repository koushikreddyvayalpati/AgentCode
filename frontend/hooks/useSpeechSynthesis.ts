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

  // Live amplitude tap — fed by an AnalyserNode that sits between every
  // BufferSource and ctx.destination. The interview avatar reads this via
  // getAmplitude() at 60fps to drive a real-time visualization. Zero added
  // latency: AnalyserNode is a passive observer in the audio graph.
  //
  // Why a ref + getter instead of state: pushing 60 setState/sec would
  // re-render every consumer. The avatar reads the ref inside its own RAF
  // loop and only commits to React state when the value crosses thresholds.
  const analyserRef = useRef<AnalyserNode | null>(null)
  const amplitudeRef = useRef(0)
  // Backed by a plain ArrayBuffer (not the default ArrayBufferLike) so the
  // strict Web Audio overload of getByteTimeDomainData accepts it. Recreated
  // when the AudioContext is (re)created to match analyser.frequencyBinCount.
  const ampSampleBufRef = useRef<Uint8Array<ArrayBuffer> | null>(null)

  // Streaming sentence accumulator
  const streamBufRef = useRef('')

  // Lazy AudioContext (must be created after a user gesture). The analyser
  // is created lazily alongside it; fftSize=256 gives 128 freq bins which is
  // way more than we need for an amplitude indicator, but it's the smallest
  // standard size and CPU cost is negligible.
  const getCtx = useCallback((): AudioContext => {
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioContext()
      const ctx = audioCtxRef.current
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 256
      analyser.smoothingTimeConstant = 0.6 // smooth bouncy frames a bit
      analyser.connect(ctx.destination)
      analyserRef.current = analyser
      ampSampleBufRef.current = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
    }
    return audioCtxRef.current
  }, [])

  /**
   * Read the current normalized [0, 1] amplitude from the live TTS output.
   * Returns 0 when nothing is playing. Cheap — single pass over a 128-byte
   * buffer. Designed to be called inside a requestAnimationFrame loop.
   */
  const getAmplitude = useCallback((): number => {
    const an = analyserRef.current
    const buf = ampSampleBufRef.current
    if (!an || !buf) return 0
    an.getByteTimeDomainData(buf)
    // RMS over the time-domain window. Each byte is 0–255 centered at 128
    // (silence). Larger swings = louder audio. Map to [0, 1] roughly.
    let sumSq = 0
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128
      sumSq += v * v
    }
    const rms = Math.sqrt(sumSq / buf.length)
    amplitudeRef.current = Math.min(1, rms * 2) // *2 because speech rarely peaks
    return amplitudeRef.current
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
    // Route through the analyser so getAmplitude() sees the live waveform.
    // analyser → destination is connected once at ctx creation, so chaining
    // src → analyser is enough to make the audio audible AND observable.
    src.connect(analyserRef.current ?? ctx.destination)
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

  return { state, speak, speakChunk, flushSpeak, cancel, getAmplitude }
}
