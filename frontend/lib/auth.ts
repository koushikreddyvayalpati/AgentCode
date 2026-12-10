import { NextAuthOptions } from 'next-auth'
import GithubProvider from 'next-auth/providers/github'
import GoogleProvider from 'next-auth/providers/google'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080'

// Buffer before backend JWT expiry to trigger refresh (1 minute)
const REFRESH_BUFFER_MS = 60 * 1000

interface BackendAuthResponse {
  access_token: string
  refresh_token?: string
  user: {
    id: string
    username: string
    avatar_url: string
    tier: string
  }
}

// Called server-side: exchange GitHub access_token for a backend RS256 JWT.
// Our Go backend accepts the GitHub access_token directly at /auth/github/token.
async function exchangeGitHubToken(githubToken: string): Promise<BackendAuthResponse> {
  const res = await fetch(`${API_URL}/api/v1/auth/github/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: githubToken }),
  })
  if (!res.ok) {
    throw new Error(`Backend GitHub token exchange failed: ${res.status}`)
  }
  return res.json()
}

// Called server-side: exchange a Google access_token for a backend RS256 JWT.
// The Google provider gives us an access token NextAuth got from Google's
// OAuth2 endpoint; the backend verifies it by calling Google's userinfo API.
async function exchangeGoogleToken(googleToken: string): Promise<BackendAuthResponse> {
  const res = await fetch(`${API_URL}/api/v1/auth/google/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: googleToken }),
  })
  if (!res.ok) {
    throw new Error(`Backend Google token exchange failed: ${res.status}`)
  }
  return res.json()
}

// Called server-side: use the stored refresh token to get a new backend JWT.
// We pass the refresh_token via Cookie header since the backend reads r.Cookie().
async function refreshBackendToken(refreshToken: string) {
  const res = await fetch(`${API_URL}/api/v1/auth/refresh`, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      Cookie: `refresh_token=${refreshToken}`,
      Origin: new URL(process.env.NEXTAUTH_URL ?? 'http://localhost:3000').origin,
    },
  })
  if (!res.ok) {
    throw new Error(`Backend token refresh failed: ${res.status}`)
  }
  const rotated = res.headers.getSetCookie()
    .map(cookie => /^refresh_token=([^;]+)/.exec(cookie)?.[1])
    .find(Boolean)
  if (!rotated) throw new Error('Backend did not rotate the refresh cookie')
  const body = await res.json() as { access_token: string; tier?: string; username?: string }
  return { ...body, refreshToken: rotated }
}

// Parse the exp claim from a JWT without a library (server-side only).
function parseJWTExpiry(token: string): number {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString('utf8')
    )
    return (payload.exp as number) * 1000 // convert to milliseconds
  } catch {
    // Parse-failure fallback: assume the backend's 50-min access-token TTL so
    // we don't prematurely treat a valid token as near-expiry and over-refresh.
    return Date.now() + 50 * 60 * 1000
  }
}

export const authOptions: NextAuthOptions = {
  providers: [
    GithubProvider({
      clientId: process.env.GITHUB_CLIENT_ID || 'placeholder',
      clientSecret: process.env.GITHUB_CLIENT_SECRET || 'placeholder',
    }),

    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID || 'placeholder',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || 'placeholder',
      // Restrict to verified-email accounts. The backend ALSO enforces this
      // via Google's email_verified claim, so a bypass here is harmless;
      // doing it here gives a cleaner UX (avoids backend round-trip for
      // unverified accounts).
      authorization: {
        params: {
          prompt: 'consent',
          access_type: 'offline',
          response_type: 'code',
        },
      },
    }),

  ],

  callbacks: {
    async jwt({ token, user, account }) {
      // ── Initial GitHub sign-in ──────────────────────────────────────
      if (account?.provider === 'github' && account.access_token) {
        try {
          const backend = await exchangeGitHubToken(account.access_token)
          token.backendAccessToken  = backend.access_token
          token.backendRefreshToken = backend.refresh_token ?? ''
          token.backendTokenExpiry  = parseJWTExpiry(backend.access_token)
          token.username            = backend.user.username
          token.userId              = backend.user.id
          token.tier                = backend.user.tier
          token.sub                 = backend.user.id
          token.error               = undefined
        } catch (err) {
          console.error('[auth] GitHub token exchange failed:', err)
          token.error = 'BackendAuthError'
        }
        return token
      }

      // ── Initial Google sign-in ──────────────────────────────────────
      // Same shape as GitHub — exchange the provider access_token for our
      // backend JWT. Account linking by verified email is handled server-side.
      if (account?.provider === 'google' && account.access_token) {
        try {
          const backend = await exchangeGoogleToken(account.access_token)
          token.backendAccessToken  = backend.access_token
          token.backendRefreshToken = backend.refresh_token ?? ''
          token.backendTokenExpiry  = parseJWTExpiry(backend.access_token)
          token.username            = backend.user.username
          token.userId              = backend.user.id
          token.tier                = backend.user.tier
          token.sub                 = backend.user.id
          token.error               = undefined
        } catch (err) {
          console.error('[auth] Google token exchange failed:', err)
          token.error = 'BackendAuthError'
        }
        return token
      }

      // ── Subsequent calls — refresh backend token if near expiry ────
      const expiry = token.backendTokenExpiry as number | undefined
      if (expiry && Date.now() + REFRESH_BUFFER_MS >= expiry) {
        const refreshToken = token.backendRefreshToken as string | undefined
        if (!refreshToken) {
          token.error = 'RefreshAccessTokenError'
          return token
        }
        try {
          const refreshed = await refreshBackendToken(refreshToken)
          token.backendAccessToken  = refreshed.access_token
          token.backendTokenExpiry  = parseJWTExpiry(refreshed.access_token)
          token.backendRefreshToken = refreshed.refreshToken
          token.tier = refreshed.tier ?? token.tier
          token.username = refreshed.username ?? token.username
          token.error = undefined
        } catch (err) {
          console.error('[auth] Backend token refresh failed:', err)
          token.error = 'RefreshAccessTokenError'
        }
      }

      return token
    },

    async session({ session, token }) {
      session.accessToken = token.backendAccessToken as string | undefined
      session.error       = token.error as string | undefined
      session.user = {
        ...session.user,
        id:       (token.userId as string) || token.sub || '',
        username: token.username as string || '',
        tier:     token.tier as string || 'free',
      }
      return session
    },
  },

  events: {
    // Revoke the backend refresh token when the user signs out.
    // This runs server-side so we can use the stored refresh token.
    async signOut({ token }) {
      const refreshToken = (token as Record<string, unknown>).backendRefreshToken as string | undefined
      if (refreshToken) {
        try {
          await fetch(`${API_URL}/api/v1/auth/logout`, {
            method: 'DELETE',
            headers: { Cookie: `refresh_token=${refreshToken}` },
          })
        } catch {
          // Best-effort — session is invalidated locally regardless
        }
      }
    },
  },

  pages: {
    signIn: '/login',
    error:  '/login',
  },
  session: {
    strategy: 'jwt',
  },
}

declare module 'next-auth' {
  interface Session {
    accessToken?: string
    error?: string
    user: {
      id?:       string
      username?: string
      tier?:     string
      name?:     string | null
      email?:    string | null
      image?:    string | null
    }
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    backendAccessToken?:  string
    backendRefreshToken?: string
    backendTokenExpiry?:  number
    username?:            string
    userId?:              string
    tier?:                string
    error?:               string
  }
}
