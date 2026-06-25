import { ImageResponse } from 'next/og'

// Default Open Graph image (1200×630). Used by Twitter, Slack, iMessage,
// LinkedIn, and every other unfurl service when someone shares an
// agentcode.io link. Overridden by route-level opengraph-image.tsx files
// for problem detail pages so a shared problem URL shows the problem title.
//
// Design philosophy:
//   - One bold sentence that explains the product in 4 seconds.
//   - Brand wordmark as anchor in the corner.
//   - Saffron accent stays small. Light "paper" background reads as a
//     premium publication rather than a SaaS landing screenshot.
//
// Implementation note: @vercel/og uses satori under the hood, which has
// strict flexbox requirements — every <div> with more than one child node
// must declare `display: flex` (or `display: none`). Plain block layout
// is not supported. Every multi-child div here therefore sets it
// explicitly, even when a single column of children would visually work
// without flex.

export const runtime = 'edge'
export const alt = 'AgentCode — Practice agentic AI interviews'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

export default async function OG() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          background: '#F8F6F0',         // light --surface
          display: 'flex',
          flexDirection: 'column',
          padding: '72px',
          fontFamily: 'system-ui, sans-serif',
          color: '#0A0908',              // light --black
        }}
      >
        {/* Wordmark + tagline strip at the top */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              background: '#0A0908',
              width: 56,
              height: 56,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
              fontSize: 36,
              color: '#F8F6F0',
              letterSpacing: '-0.04em',
              borderRadius: 10,
            }}
          >
            <span>a</span>
            <span style={{ color: '#D97706' }}>.</span>
          </div>
          <div style={{ display: 'flex', fontSize: 28, fontWeight: 600, letterSpacing: '-0.02em' }}>
            <span>Agent</span>
            <span style={{ color: '#D97706' }}>Code</span>
          </div>
        </div>

        {/* Hero copy */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            justifyContent: 'center',
            gap: 28,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              fontSize: 84,
              fontWeight: 700,
              lineHeight: 1.05,
              letterSpacing: '-0.035em',
              maxWidth: 1000,
            }}
          >
            <span>Practice the AI engineer</span>
            <span>
              interview. <span style={{ color: '#D97706' }}>Don&apos;t just read about it.</span>
            </span>
          </div>

          <div
            style={{
              fontSize: 28,
              color: '#3A3933',         // light --text-2
              fontWeight: 400,
              lineHeight: 1.4,
              maxWidth: 900,
            }}
          >
            60+ production-grade problems. AI-graded against expert rubrics. Mock interviews with hire/no-hire verdicts.
          </div>
        </div>

        {/* Footer strip — small URL anchor */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 22,
            color: '#7A7568',           // light --text-3
            borderTop: '1px solid #E5E0D2',
            paddingTop: 24,
          }}
        >
          <div style={{ display: 'flex' }}>agentcode.io</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 5,
                background: '#D97706',
              }}
            />
            <span>Now in early access</span>
          </div>
        </div>
      </div>
    ),
    { ...size },
  )
}
