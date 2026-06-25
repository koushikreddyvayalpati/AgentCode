import { ImageResponse } from 'next/og'

// Favicon (32×32). Renders the AgentCode wordmark's "A" + saffron accent dot.
// Generated at request time, cached by Next + the CDN — see runtime + size.
//
// Why dynamic rather than a static PNG:
//   - One source of truth: brand colours come from the same hex constants as
//     the rest of the design system. Update the saffron once, every surface
//     (favicon, apple-icon, OG image, in-app wordmark) follows.
//   - No binary tracked in git; the bundle stays minimal.
//   - Next handles the edge cache + If-None-Match revalidation for free.

export const runtime = 'edge'
export const size = { width: 32, height: 32 }
export const contentType = 'image/png'

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          background: '#0A0908',          // brand foreground (matches light --black)
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: 'system-ui, sans-serif',
          fontWeight: 700,
          fontSize: 22,
          color: '#F8F6F0',               // warm-paper (light --text inverted)
          letterSpacing: '-0.04em',
          borderRadius: 6,
        }}
      >
        {/* satori (under @vercel/og) requires each multi-child div to
            declare display:flex. Splitting "a" and "." into spans keeps
            that contract — the visual result is identical. */}
        <span>a</span>
        <span style={{ color: '#D97706' }}>.</span>
      </div>
    ),
    { ...size },
  )
}
