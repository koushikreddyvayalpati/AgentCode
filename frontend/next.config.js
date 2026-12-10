/** @type {import('next').NextConfig} */
const nextConfig = {
  turbopack: {
    resolveAlias: {
      // Monaco 0.58 embeds a separate DOMPurify copy in its ESM bundle.
      './dompurify/dompurify.js': './components/editor/monacoSanitizer.ts',
    },
  },
  images: {
    remotePatterns: [
      // GitHub avatars (existing OAuth provider)
      { protocol: 'https', hostname: 'avatars.githubusercontent.com', pathname: '/**' },
      { protocol: 'https', hostname: 'github.com',                    pathname: '/**' },
      // Google profile pictures — served from lh3.googleusercontent.com
      // (CDN region rotates between lh3/lh4/lh5/lh6 so allow them all).
      { protocol: 'https', hostname: 'lh3.googleusercontent.com',     pathname: '/**' },
      { protocol: 'https', hostname: 'lh4.googleusercontent.com',     pathname: '/**' },
      { protocol: 'https', hostname: 'lh5.googleusercontent.com',     pathname: '/**' },
      { protocol: 'https', hostname: 'lh6.googleusercontent.com',     pathname: '/**' },
    ],
  },
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080',
  },
  // Tree-shake barrel imports — smaller client bundles for icon + chart libs.
  experimental: {
    optimizePackageImports: ['lucide-react', 'recharts'],
  },
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production' ? { exclude: ['error', 'warn'] } : false,
  },
  // Production-safety headers — applied to every response. Cloudflare in
  // front of Vercel will inherit these. Numbers are SaaS-conservative:
  //   HSTS 6 months (Vercel/Fly auto-redirect HTTP→HTTPS so this is safe)
  //   X-Content-Type-Options + frame-ancestors block sniffing and framing
  //   referrer policy = strict-origin-when-cross-origin matches Chrome default
  // Skip for /_next/* assets — they're already cached and headers add bytes.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Strict-Transport-Security', value: 'max-age=15552000; includeSubDomains' },
          { key: 'X-Content-Type-Options',    value: 'nosniff' },
          { key: 'X-Frame-Options',           value: 'DENY' },
          { key: 'Content-Security-Policy',   value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
          { key: 'Referrer-Policy',           value: 'strict-origin-when-cross-origin' },
          // camera=(self): the interview self-view tile uses getUserMedia for
          //   local presence (UserCameraTile). Stream is local-only; see the
          //   PRIVACY CONTRACT comment in that component for the guarantees.
          // microphone=(self): voice-mode speech recognition.
          // geolocation / interest-cohort stay denied — we never use them.
          { key: 'Permissions-Policy',        value: 'camera=(self), microphone=(self), geolocation=(), interest-cohort=()' },
        ],
      },
    ]
  },
}

module.exports = nextConfig
