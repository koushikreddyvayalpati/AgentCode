import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'

const TTS_ENDPOINT =
  'https://texttospeech.googleapis.com/v1beta1/text:synthesize'

// Chirp 3 HD voice — natural, expressive, ideal for interview simulation.
// Full list: https://cloud.google.com/text-to-speech/docs/chirp3-hd
const VOICE_NAME = process.env.GOOGLE_TTS_VOICE ?? 'en-US-Chirp3-HD-Aoede'
const LANGUAGE_CODE = 'en-US'

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user || !session.accessToken || session.error) {
    return NextResponse.json({ error: 'Sign in to use interview voice' }, { status: 401 })
  }
  if (session.user.tier !== 'pro' && session.user.tier !== 'team') {
    return NextResponse.json({ error: 'Interview voice requires Pro' }, { status: 402 })
  }
  const origin = new URL(process.env.NEXTAUTH_URL ?? req.url).origin
  if (req.headers.get('origin') !== origin) {
    return NextResponse.json({ error: 'Invalid request origin' }, { status: 403 })
  }
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return NextResponse.json({ error: 'Expected JSON' }, { status: 415 })
  }

  let text: string
  const reader = req.body?.getReader()
  if (!reader) return NextResponse.json({ error: 'Missing body' }, { status: 400 })
  try {
    const decoder = new TextDecoder()
    let raw = ''
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 8192) {
        void reader.cancel().catch(() => {})
        return NextResponse.json({ error: 'Request too large' }, { status: 413 })
      }
      raw += decoder.decode(value, { stream: true })
    }
    const body = JSON.parse(raw + decoder.decode())
    text = typeof body?.text === 'string' ? body.text.trim() : ''
  } catch {
    return NextResponse.json({ error: 'invalid body' }, { status: 400 })
  } finally {
    reader.releaseLock()
  }

  if (!text) {
    return NextResponse.json({ error: 'text is required' }, { status: 400 })
  }

  // Hard cap to avoid runaway cost — matches backend 6k-char rule
  if (text.length > 1000) {
    text = text.slice(0, 1000)
  }

  const apiKey = process.env.GOOGLE_TTS_API_KEY
  if (!apiKey) {
    return NextResponse.json({ error: 'TTS not configured' }, { status: 503 })
  }

  const res = await fetch(`${TTS_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: LANGUAGE_CODE, name: VOICE_NAME },
      audioConfig: { audioEncoding: 'MP3', speakingRate: 0.95 },
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)

  if (!res?.ok) {
    console.error('Google TTS upstream failure', res?.status)
    return NextResponse.json({ error: 'TTS upstream error' }, { status: 502 })
  }

  const data = await res.json().catch(() => null) as { audioContent?: string } | null
  if (!data?.audioContent) {
    return NextResponse.json({ error: 'empty audio' }, { status: 502 })
  }

  // Return raw MP3 bytes so the client can decode with Web Audio API
  const mp3 = Buffer.from(data.audioContent, 'base64')
  return new NextResponse(mp3, {
    status: 200,
    headers: {
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'no-store',
    },
  })
}
