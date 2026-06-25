import { ImageResponse } from 'next/og'

// iOS / iPadOS home-screen bookmark icon. Apple ignores transparency and
// applies its own rounded mask, so we render an opaque 180×180 with the
// same wordmark as favicon.tsx but scaled up. Keeping it in lockstep with
// app/icon.tsx is intentional — divergent favicons across surfaces is a
// classic "shipped on a Friday" bug.

export const runtime = 'edge'
export const size = { width: 180, height: 180 }
export const contentType = 'image/png'

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          background: '#0A0908',
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: 'system-ui, sans-serif',
          fontWeight: 700,
          fontSize: 124,
          color: '#F8F6F0',
          letterSpacing: '-0.04em',
        }}
      >
        <span>a</span>
        <span style={{ color: '#D97706' }}>.</span>
      </div>
    ),
    { ...size },
  )
}
