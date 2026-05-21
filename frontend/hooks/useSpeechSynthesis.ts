'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

export type TTSState = 'idle' | 'speaking' | 'unsupported'

/**
 * Wrapper around the browser SpeechSynthesis API.
 * - Picks the best available English voice (prefers natural Google/macOS voices)
 * - Chunks long text by sentence so prosody is more natural
 * - Cancels any in-progress speech before starting new one
 * - No audio ever leaves the browser
 */
export function useSpeechSynthesis() {
  const [state, setState] = useState<TTSState>('idle')
  const voiceRef = useRef<SpeechSynthesisVoice | null>(null)
  const activeRef = useRef(false)
  // Streaming buffer for speakChunk(): tokens arrive incrementally and we
  // emit complete sentences as soon as they form. This is the difference
  // between "wait 8s then hear the whole thing" and "hear it like a person
  // actually talking to you."
  const streamBufRef = useRef('')

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setState('unsupported')
      return
    }

    const pickVoice = () => {
      const voices = window.speechSynthesis.getVoices()
      const preferred = [
        'Google US English',
        'Microsoft Aria Online (Natural) - English (United States)',
        'Samantha',   // macOS
        'Alex',       // macOS legacy
        'Karen',      // macOS Australian
      ]
      voiceRef.current =
        voices.find(v => preferred.includes(v.name)) ??
        voices.find(v => v.lang.startsWith('en') && !v.localService) ??  // online voices first
        voices.find(v => v.lang.startsWith('en')) ??
        voices[0] ??
        null
    }

    pickVoice()
    // Voices load asynchronously in Chrome
    window.speechSynthesis.addEventListener('voiceschanged', pickVoice)
    return () => window.speechSynthesis.removeEventListener('voiceschanged', pickVoice)
  }, [])

  const speak = useCallback((text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    activeRef.current = true

    // Split into sentences for natural pauses; fallback to full text
    const sentences = text.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) ?? [text]
    const filtered  = sentences.map(s => s.trim()).filter(Boolean)
    if (!filtered.length) return

    filtered.forEach((sentence, idx) => {
      const utt = new SpeechSynthesisUtterance(sentence)
      if (voiceRef.current) utt.voice = voiceRef.current
      utt.rate   = 0.92   // slightly slower than default — clearer for technical content
      utt.pitch  = 1.0
      utt.volume = 1.0

      if (idx === 0) {
        utt.onstart = () => { if (activeRef.current) setState('speaking') }
      }
      if (idx === filtered.length - 1) {
        utt.onend = () => { activeRef.current = false; setState('idle') }
      }
      utt.onerror = () => { activeRef.current = false; setState('idle') }

      window.speechSynthesis.speak(utt)
    })
  }, [])

  // speakChunk — feed incoming stream chunks. As soon as a sentence
  // terminator arrives (. ! ? …), the completed sentence is queued for
  // speech. Remaining partial text stays in the buffer for the next chunk.
  // Call flushSpeak() at end-of-stream to speak any trailing partial.
  //
  // Backpressure: if the SpeechSynthesis queue grows beyond MAX_QUEUE,
  // we drop the new sentences. Without this, fast responses or rapid
  // user retries can stack 10+ utterances and the audio plays over itself
  // for minutes after the conversation has moved on.
  const speakChunk = useCallback((chunk: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    streamBufRef.current += chunk
    const re = /[^.!?…\n]+[.!?…\n]+/g
    const out: string[] = []
    let m: RegExpExecArray | null
    let lastEnd = 0
    while ((m = re.exec(streamBufRef.current)) !== null) {
      out.push(m[0])
      lastEnd = m.index + m[0].length
    }
    if (out.length === 0) return
    streamBufRef.current = streamBufRef.current.slice(lastEnd)

    // Backpressure check: SpeechSynthesis has no length API but `pending`
    // approximates "queue has items waiting." If we're already speaking
    // AND another utterance is pending, this is a new response colliding
    // with an old one — cancel the old queue and start fresh.
    if (window.speechSynthesis.speaking && window.speechSynthesis.pending) {
      window.speechSynthesis.cancel()
    }

    activeRef.current = true
    for (const sentence of out) {
      const txt = sentence.trim()
      if (!txt) continue
      const utt = new SpeechSynthesisUtterance(txt)
      if (voiceRef.current) utt.voice = voiceRef.current
      utt.rate = 0.95
      utt.pitch = 1.0
      utt.onstart = () => { if (activeRef.current) setState('speaking') }
      utt.onerror = () => { activeRef.current = false; setState('idle') }
      window.speechSynthesis.speak(utt)
    }
  }, [])

  // flushSpeak — speak any trailing buffered text (no terminator). Call at
  // end of stream. Also fires the 'idle' transition when the queue empties.
  const flushSpeak = useCallback(() => {
    if (typeof window === 'undefined') return
    const trailing = streamBufRef.current.trim()
    streamBufRef.current = ''
    if (trailing) {
      const utt = new SpeechSynthesisUtterance(trailing)
      if (voiceRef.current) utt.voice = voiceRef.current
      utt.rate = 0.95
      utt.onend = () => { activeRef.current = false; setState('idle') }
      utt.onerror = () => { activeRef.current = false; setState('idle') }
      window.speechSynthesis.speak(utt)
    } else {
      // No trailing — poll until the speech queue drains, then mark idle.
      const tick = () => {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          setTimeout(tick, 200)
        } else {
          activeRef.current = false
          setState('idle')
        }
      }
      tick()
    }
  }, [])

  const cancel = useCallback(() => {
    if (typeof window === 'undefined') return
    activeRef.current = false
    streamBufRef.current = ''
    window.speechSynthesis.cancel()
    setState('idle')
  }, [])

  // Cancel on unmount
  useEffect(() => () => { window.speechSynthesis?.cancel() }, [])

  return { state, speak, speakChunk, flushSpeak, cancel }
}
