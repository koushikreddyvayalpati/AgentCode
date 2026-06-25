import type { Metadata, Viewport } from 'next'
import { Inter, JetBrains_Mono } from 'next/font/google'
import './globals.css'
import { Providers } from './providers'
import CookieBanner from '@/components/legal/CookieBanner'
import Footer from '@/components/ui/Footer'

// Inter handles body, headings, navigation, CTAs — anything readable prose.
// Single sans family carries 90 % of the UI; the mono is reserved for
// code, IDs, timestamps, and small ALL-CAPS meta labels.
const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
  display: 'swap',
})

// JetBrains Mono is now used only where monospaced glyphs are *meaningful*:
// the editor, terminal panels, status badges, ID strings. Wide use of mono
// across the whole UI was reading as "raw CLI output" rather than a product.
const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-mono',
  display: 'swap',
})

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://agentcode.io'

export const metadata: Metadata = {
  // metadataBase resolves all relative URLs in og:image, alternates,
  // twitter:image etc. Without this Next logs a warning every build.
  metadataBase: new URL(SITE_URL),
  title: {
    default: 'AgentCode — Practice Agentic AI Interviews',
    template: '%s · AgentCode',
  },
  description:
    'The only platform where AI engineers practice real agentic AI interview problems. 30+ problems across 10 topics. AI evaluation, mock interviews with verdict, skill radar.',
  keywords: [
    'agentic AI', 'AI interviews', 'LLM agents', 'AI engineer interview',
    'ReAct agent', 'prompt engineering', 'multi-agent systems',
    'Claude API', 'OpenAI interview', 'mock technical interview',
  ],
  authors: [{ name: 'AgentCode' }],
  robots: { index: true, follow: true },
  alternates: {
    canonical: '/',
  },
  openGraph: {
    title: 'AgentCode — Practice Agentic AI Interviews',
    description: 'Practice real agentic AI interview problems with AI evaluation. 20 mock interviews/month for $19. Not just reading — actually practicing.',
    type: 'website',
    siteName: 'AgentCode',
    url: SITE_URL,
    locale: 'en_US',
    // og:image is auto-detected from app/opengraph-image.tsx by Next 14.
    // Declaring it here too creates a duplicate, lower-priority entry that
    // some unfurl services (Slack, LinkedIn) cache instead of the dynamic one.
  },
  twitter: {
    card: 'summary_large_image',
    title: 'AgentCode — Practice Agentic AI Interviews',
    description: 'Practice real agentic AI interview problems with AI evaluation. 20 mock interviews/month for $19.',
    // twitter:image is auto-detected from app/twitter-image.tsx.
  },
}

// viewport must be a separate export in Next 14+ (was previously inside metadata).
// initialScale=1 + width=device-width is the WCAG 1.4.10 reflow requirement.
// We do NOT set maximum-scale or user-scalable=no — those break pinch-zoom and
// fail Lighthouse a11y / WCAG §1.4.4.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    // Match the light/dark --surface tokens so the mobile browser chrome
    // blends seamlessly with the page background instead of cutting a hard
    // white line above the viewport.
    { media: '(prefers-color-scheme: light)', color: '#fcfcfd' },
    { media: '(prefers-color-scheme: dark)',  color: '#0b0b0c' },
  ],
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable}`} suppressHydrationWarning>
      {/*
        Inline script runs synchronously before the first paint so there is
        no flash-of-wrong-theme (FOWT). It reads localStorage, falls back
        to the OS preference, and sets data-theme on <html> immediately.
        dangerouslySetInnerHTML is intentional — no user input touches this.
      */}
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('theme');if(t==='dark'||t==='light'){document.documentElement.dataset.theme=t;}else if(window.matchMedia('(prefers-color-scheme: dark)').matches){document.documentElement.dataset.theme='dark';}}catch(e){}})();`,
          }}
        />
      </head>
      <body className="antialiased">
        {/* Skip-link: keyboard-only users press Tab once on page load and
            this link becomes visible, allowing them to bypass the navigation
            and jump straight to <main>. WCAG 2.1 §2.4.1 (Bypass Blocks). */}
        <a href="#main-content" className="skip-link">Skip to main content</a>
        {/* Landmark <main> wraps every page so screen readers, browsers'
            reader mode, and SEO crawlers know which region is the primary
            content. Pages must NOT add their own <main> element — it would
            create duplicate landmarks (axe-core / Lighthouse violation). */}
        <main id="main-content">
          <Providers>
            {children}
            <Footer />
          </Providers>
        </main>
        {/* Cookie consent banner — renders client-side only; checks localStorage
            and hides itself once the user has decided. Required under EU
            ePrivacy / GDPR for any traffic from those regions. */}
        <CookieBanner />
      </body>
    </html>
  )
}
