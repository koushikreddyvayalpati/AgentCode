import { NextRequest, NextResponse } from 'next/server'

const TTS_ENDPOINT =
  'https://texttospeech.googleapis.com/v1beta1/text:synthesize'

// Chirp 3 HD voice — natural, expressive, ideal for interview simulation.
// Full list: https://cloud.google.com/text-to-speech/docs/chirp3-hd
const VOICE_NAME = process.env.GOOGLE_TTS_VOICE ?? 'en-US-Chirp3-HD-Aoede'
const LANGUAGE_CODE = 'en-US'

export async function POST(req: NextRequest) {
  const apiKey = process.env.GOOGLE_TTS_API_KEY
  if (!apiKey) {
    return NextResponse.json({ error: 'TTS not configured' }, { status: 503 })
  }

  let text: string
  try {
    const body = await req.json()
    text = String(body.text ?? '').trim()
  } catch {
    return NextResponse.json({ error: 'invalid body' }, { status: 400 })
  }

  if (!text) {
    return NextResponse.json({ error: 'text is required' }, { status: 400 })
  }

  // Hard cap to avoid runaway cost — matches backend 6k-char rule
  if (text.length > 1000) {
    text = text.slice(0, 1000)
  }

  const res = await fetch(`${TTS_ENDPOINT}?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: LANGUAGE_CODE, name: VOICE_NAME },
      audioConfig: { audioEncoding: 'MP3', speakingRate: 0.95 },
    }),
  })

  if (!res.ok) {
    const detail = await res.text()
    console.error('Google TTS error', res.status, detail)
    return NextResponse.json({ error: 'TTS upstream error' }, { status: 502 })
  }

  const data = (await res.json()) as { audioContent?: string }
  if (!data.audioContent) {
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
