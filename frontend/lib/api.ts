const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080'

export class APIError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

interface FetchOptions extends RequestInit {
  token?: string
  /** Next.js App Router cache (server Components only — stripped client-side). */
  next?: { revalidate?: number; tags?: string[] }
  /**
   * Override retry behaviour. Default: idempotent methods (GET/HEAD) retry up to
   * 3 attempts; non-idempotent methods retry only if an X-Idempotency-Key is set.
   * Set `retry: false` to disable, or `retry: { attempts: N }` to override.
   */
  retry?: false | { attempts?: number }
}

/** Strips any character outside printable ASCII (0x20–0x7E) so values are safe as HTTP header strings. */
function toHeaderSafe(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[^\x20-\x7E]/g, '')
}

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504])

/**
 * Sleep that respects an AbortSignal. Resolves on timeout, rejects on abort.
 * Without this, retry backoff would block unmounts / user cancels for seconds.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Parse Retry-After. Spec allows seconds-as-int OR HTTP-date. */
function parseRetryAfter(header: string | null): number | null {
  if (!header) return null
  const secs = Number(header)
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000
  const ts = Date.parse(header)
  if (!Number.isNaN(ts)) return Math.max(0, ts - Date.now())
  return null
}

/**
 * Exponential backoff with full jitter. AWS Architecture Blog patterns —
 * full jitter avoids retry storms when many clients hit a 503 simultaneously.
 * Capped at 10s so a runaway retry can't block a unmount-pending React tree.
 */
function backoffMs(attempt: number): number {
  const base = Math.min(10_000, 300 * 2 ** attempt)
  return Math.floor(Math.random() * base)
}

async function apiFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { token, next, retry, ...fetchOptions } = options

  const rawHeaders = (fetchOptions.headers as Record<string, string> | undefined) ?? {}
  // Sanitise every header value — guards against user-supplied data (e.g. idempotency keys)
  // containing non-ISO-8859-1 characters which browser fetch() rejects outright.
  const safeExtra: Record<string, string> = {}
  for (const [k, v] of Object.entries(rawHeaders)) {
    safeExtra[k] = toHeaderSafe(v)
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...safeExtra,
  }

  if (token) {
    headers['Authorization'] = `Bearer ${toHeaderSafe(token)}`
  }

  const method = (fetchOptions.method ?? 'GET').toUpperCase()
  const hasIdempotencyKey = Object.keys(safeExtra).some(
    k => k.toLowerCase() === 'x-idempotency-key',
  )
  // Retry decision:
  //   - retry: false        → never
  //   - GET/HEAD/OPTIONS    → safe to retry on transient failures
  //   - non-idempotent + Idempotency-Key → safe (server dedupes via key)
  //   - everything else     → don't (could double-create resources)
  const retryEnabled =
    retry !== false &&
    (IDEMPOTENT_METHODS.has(method) || hasIdempotencyKey)
  const maxAttempts =
    typeof retry === 'object' && retry.attempts ? retry.attempts : retryEnabled ? 3 : 1

  const isServer = typeof window === 'undefined'

  let lastErr: unknown
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(`${API_URL}${path}`, {
        ...fetchOptions,
        ...(isServer && next ? { next } : {}),
        headers,
        credentials: 'include',
      })

      if (res.ok) {
        // 204 / 205 / HEAD have no body. Return undefined cast — callers
        // already type these as `void`.
        if (res.status === 204 || res.status === 205 || method === 'HEAD') {
          return undefined as T
        }
        return res.json()
      }

      // Retryable status? If so, honour Retry-After (429/503) before backoff.
      if (retryEnabled && RETRYABLE_STATUS.has(res.status) && attempt < maxAttempts - 1) {
        const ra = parseRetryAfter(res.headers.get('Retry-After'))
        await sleep(ra ?? backoffMs(attempt), fetchOptions.signal as AbortSignal | undefined)
        continue
      }

      const error = await res.json().catch(() => ({ error: 'Request failed' }))
      throw new APIError(error.error || `HTTP ${res.status}`, res.status)
    } catch (err) {
      // AbortError bubbles up immediately — never retry a user-cancelled request.
      if ((err as Error)?.name === 'AbortError') throw err

      lastErr = err

      // Network errors (DNS, TCP reset, offline) surface as TypeError. Retry
      // those for idempotent methods; otherwise rethrow.
      const isNetworkError = err instanceof TypeError
      if (retryEnabled && isNetworkError && attempt < maxAttempts - 1) {
        await sleep(backoffMs(attempt), fetchOptions.signal as AbortSignal | undefined)
        continue
      }
      throw err
    }
  }
  // Exhausted attempts on a retryable status — surface the last error.
  throw lastErr instanceof Error ? lastErr : new Error('Request failed after retries')
}

// Auth
export const auth = {
  githubCallback: (code: string) =>
    apiFetch<{ access_token: string; user: User }>(`/api/v1/auth/github?code=${code}`),
  refresh: () =>
    apiFetch<{ access_token: string }>('/api/v1/auth/refresh', { method: 'POST' }),
  logout: (token: string) =>
    apiFetch('/api/v1/auth/logout', { method: 'DELETE', token }),
}

// Problems
export const problems = {
  list: (params: ProblemListParams, token?: string, signal?: AbortSignal) => {
    const q = new URLSearchParams()
    if (params.difficulty) q.set('difficulty', params.difficulty)
    if (params.category) q.set('category', params.category)
    if (params.type) q.set('type', params.type)
    if (params.access) q.set('access', params.access)
    if (params.company) q.set('company', params.company)
    if (params.search) q.set('search', params.search)
    if (params.limit) q.set('limit', String(params.limit))
    if (params.offset) q.set('offset', String(params.offset))
    return apiFetch<{ problems: ProblemListItem[]; count: number }>(
      `/api/v1/problems?${q.toString()}`,
      {
        token,
        signal,
        // No Next.js fetch cache — the backend already has 2-layer caching
        // (in-process + Redis) so layering Next's cache on top causes:
        //   1. Stale search results when filters change rapidly
        //   2. Edge cache TTL drift vs. backend Cache-Control headers
        //   3. Hard-to-debug "did my filter change?" UX bugs
        // Backend returns Cache-Control headers for downstream CDNs to honour.
        cache: 'no-store',
      }
    )
  },
  get: (slug: string, token?: string, signal?: AbortSignal) =>
    apiFetch<Problem>(`/api/v1/problems/${encodeURIComponent(slug)}`, {
      token, signal,
      // Tier-aware when authenticated; safe to cache anonymous reads.
      ...(token ? {} : { next: { revalidate: 60 } }),
    }),
}

// Submissions
export const submissions = {
  submit: (data: SubmitRequest, token: string, idempotencyKey?: string) =>
    apiFetch<{ submission_id: string; status: string }>('/api/v1/submissions', {
      method: 'POST',
      body: JSON.stringify(data),
      token,
      headers: idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : undefined,
    }),
  get: (id: string, token: string) =>
    apiFetch<Submission>(`/api/v1/submissions/${id}`, { token }),
}

export const PRACTICE_UPDATED_EVENT = 'agentcode:practice-updated'

// Users
export const users = {
  me: (token: string, signal?: AbortSignal) =>
    apiFetch<UserProfile>('/api/v1/users/me', { token, signal, cache: 'no-store' }),
  getByUsername: (username: string, token?: string) =>
    apiFetch<UserProfile>(`/api/v1/users/${username}`, {
      token,
      cache: 'no-store',
    }),
  myCalendar: (token: string) =>
    apiFetch<CalendarResponse>('/api/v1/users/me/calendar', { token, cache: 'no-store' }),

  /** Current usage vs. tier-aware caps (interviews/month, submissions/day+month). */
  myUsage: (token: string, signal?: AbortSignal) =>
    apiFetch<UsageSnapshot>('/api/v1/users/me/usage', { token, signal, cache: 'no-store' }),
  calendarByUsername: (username: string, token?: string) =>
    apiFetch<CalendarResponse>(`/api/v1/users/${username}/calendar`, {
      token,
      // Always fresh — activity calendar must reflect a just-submitted problem
      // within seconds, not minutes. The Next.js fetch cache was caching empty
      // 401 responses from before the endpoint was made public; setting
      // cache: 'no-store' guarantees server-render hits the live API.
      cache: 'no-store',
    }),
  mySubmissions: (token: string, params?: { status?: string; limit?: number; offset?: number }) => {
    const q = new URLSearchParams()
    if (params?.status) q.set('status', params.status)
    if (params?.limit)  q.set('limit',  String(params.limit))
    if (params?.offset) q.set('offset', String(params.offset))
    const qs = q.toString()
    return apiFetch<SubmissionHistory>(`/api/v1/users/me/submissions${qs ? '?' + qs : ''}`, { token })
  },
  updateTrack: (token: string, track: string) =>
    apiFetch<{ selected_track: string }>('/api/v1/users/me/track', {
      method: 'PATCH',
      body: JSON.stringify({ track }),
      token,
    }),

  // GDPR right-to-portability: returns the full user dump as a binary blob
  // so the browser triggers a save-as dialog. Bypasses apiFetch's JSON
  // assumption because the export response is huge and meant for download.
  exportMe: async (token: string): Promise<Blob> => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080'
    const res = await fetch(`${base}/api/v1/users/me/export`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    })
    if (!res.ok) throw new Error(`export failed: ${res.status}`)
    return res.blob()
  },

  // GDPR right-to-erasure. Returns 204 (no body). Idempotent.
  deleteMe: (token: string) =>
    apiFetch<void>('/api/v1/users/me', { method: 'DELETE', token }),
}

// Tier-aware usage snapshot — count-based (interviews/month, submissions/day,
// submissions/month). Drives the usage meter in /settings and any inline
// upgrade prompts. Count-based is the user-facing model; token caps remain
// as a silent backstop server-side and aren't surfaced here.
export interface UsageSnapshot {
  interviews_used: number
  interviews_limit: number
  submissions_today_used: number
  submissions_today_limit: number
  submissions_month_used: number
  submissions_month_limit: number
  tier: string
}

// Back-compat alias for existing imports of ClaudeUsage. New code should use
// UsageSnapshot directly.
export type ClaudeUsage = UsageSnapshot

// Leaderboard
export interface DailyChallenge {
  id: string
  problem_id: string
  challenge_date: string
  participants: number
  avg_score: number
  problem: {
    id: string
    slug: string
    title: string
    difficulty: string
    category: string
  }
}

export const leaderboard = {
  global: (token: string, limit = 100) =>
    apiFetch<{ leaderboard: LeaderboardEntry[]; count: number }>(
      `/api/v1/leaderboard?limit=${limit}`,
      { token }
    ),
  daily: (token: string) =>
    apiFetch<{ daily_leaderboard: DailyEntry[]; count: number }>('/api/v1/leaderboard/daily', { token }),
  nearby: (token: string, signal?: AbortSignal) =>
    apiFetch<NearbyRank>('/api/v1/leaderboard/me', { token, signal, cache: 'no-store' }),
  dailyChallenge: (token: string) =>
    apiFetch<DailyChallenge>('/api/v1/daily', { token }),
}

// Sandbox
export const sandbox = {
  run: (data: SandboxRunRequest, token: string) =>
    apiFetch<SandboxRunResponse>('/api/v1/sandbox/run', {
      method: 'POST',
      body: JSON.stringify(data),
      token,
    }),
}

// Interviews
export const interviews = {
  resumeSummary: (token: string, signal?: AbortSignal) =>
    apiFetch<InterviewResumeSummary | null>('/api/v1/interviews/resume', { token, signal, cache: 'no-store' }),
  active: (slug: string, token: string, signal?: AbortSignal) =>
    apiFetch<InterviewSession | null>(`/api/v1/interviews/active?slug=${encodeURIComponent(slug)}`, {
      token, signal, cache: 'no-store',
    }),
  start: (data: { problem_id: string; mode: string }, token: string) =>
    apiFetch<InterviewSession>('/api/v1/interviews/start', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(data),
      token,
    }),
  end: (id: string, token: string) =>
    apiFetch<InterviewSession>(`/api/v1/interviews/${id}/end`, {
      method: 'POST',
      token,
    }),
  get: (id: string, token: string, signal?: AbortSignal) =>
    apiFetch<InterviewSession>(`/api/v1/interviews/${encodeURIComponent(id)}`, { token, signal, cache: 'no-store' }),
}

// Billing
export const billing = {
  checkout: (plan: 'monthly' | 'annual', token: string) =>
    apiFetch<{ url: string }>('/api/v1/billing/checkout', {
      method: 'POST',
      body: JSON.stringify({ plan }),
      token,
    }),
  portal: (token: string) =>
    apiFetch<{ url: string }>('/api/v1/billing/portal', {
      method: 'POST',
      token,
    }),
}

// Types
export interface User {
  id: string
  username: string
  avatar_url: string
  tier: 'free' | 'pro' | 'team'
}

export interface UserProfile extends User {
  global_rank: number
  total_score: number
  problems_solved: number
  problems_attempted: number
  streak_days: number
  longest_streak: number
  last_active_at: string | null
  created_at: string
  skill_breakdown: SkillEntry[]
  selected_track: string | null
}

export interface SubmissionSummary {
  id: string
  problem_id: string
  problem_title: string
  problem_slug: string
  submission_type: 'text' | 'code' | 'pseudocode'
  status: 'pending' | 'evaluating' | 'pass' | 'fail' | 'error'
  score: number | null
  submitted_at: string
}

export interface SubmissionHistory {
  submissions: SubmissionSummary[]
  total: number
  limit: number
  offset: number
}

export const TRACK_CATEGORIES = [
  { value: 'react_agent',       label: 'ReAct Agent' },
  { value: 'tool_use',          label: 'Tool Use' },
  { value: 'prompt_engineering',label: 'Prompt Engineering' },
  { value: 'memory_systems',    label: 'Memory Systems' },
  { value: 'multi_agent',       label: 'Multi-Agent' },
  { value: 'evaluation',        label: 'Evaluation' },
  { value: 'safety_guardrails', label: 'Safety & Guardrails' },
  { value: 'production_scaling',label: 'Production & Scaling' },
  { value: 'rag',               label: 'RAG' },
  { value: 'workflow_design',   label: 'Workflow Design' },
] as const

export const TRACK_COMPANIES = [
  { value: 'anthropic',  label: 'Anthropic' },
  { value: 'openai',     label: 'OpenAI' },
  { value: 'google',     label: 'Google' },
  { value: 'microsoft',  label: 'Microsoft' },
  { value: 'meta',       label: 'Meta' },
  { value: 'amazon',     label: 'Amazon' },
] as const

export interface SkillEntry {
  topic: string
  score: number
  solved: number
}

export interface ProblemListParams {
  difficulty?: string
  category?: string
  type?: string
  access?: 'free'
  company?: string
  search?: string
  limit?: number
  offset?: number
}

export interface ProblemListItem {
  id: string
  slug: string
  title: string
  difficulty: 'easy' | 'medium' | 'hard'
  category: string
  problem_type: string
  tier_required: string
  company_tags: string[]
  solve_count: number
  attempt_count: number
  avg_score: number
  solved?: boolean
  best_score?: number
}

export interface Problem extends ProblemListItem {
  description: string
  starter_code?: string
  broken_code?: string
  expected_behaviour?: string
  eval_rubric: RubricCriterion[]
  hints?: Hint[]
  solution?: string
  solution_code?: string
}

export interface RubricCriterion {
  criterion: string
  weight: number
  signals: string[]
}

export interface Hint {
  level: number
  text: string
}

export interface SubmitRequest {
  problem_id: string
  content: string
  submission_type: 'text' | 'code' | 'pseudocode'
}

export interface Submission {
  id: string
  user_id: string
  problem_id: string
  submission_type: string
  status: 'pending' | 'evaluating' | 'pass' | 'fail' | 'error'
  score?: number
  rubric_scores?: Record<string, number>
  feedback?: string
  strengths?: string[]
  gaps?: string[]
  model_comparison?: string
  tokens_used?: number
  eval_latency_ms?: number
  submitted_at: string
}

export interface LeaderboardEntry {
  rank: number
  username: string
  avatar_url: string
  tier: string
  total_score: number
  problems_solved: number
  streak_days: number
}

export interface DailyEntry {
  rank: number
  score: number
  username: string
  avatar_url: string
  tier: string
  submitted_at: string
}

export interface NearbyRank {
  me: LeaderboardEntry
  above: LeaderboardEntry[]
  below: LeaderboardEntry[]
}

export interface SandboxRunRequest {
  problem_id?: string
  code: string
  language: string
}

export interface SandboxRunResponse {
  runtime: 'pyodide' | 'e2b'
  runtime_version?: string // e.g. "Go 1.21", "Python 3.11"
  output?: string
  error?: string
  exit_code?: number
  duration_ms?: number
}

export interface InterviewSession {
  id: string
  user_id: string
  problem_id: string
  mode: string
  time_limit_secs: number
  time_used_secs?: number
  transcript: TranscriptEntry[]
  final_score?: number
  verdict?: 'strong_hire' | 'hire' | 'borderline' | 'no_hire'
  verdict_reason?: string
  dimension_scores?: Record<string, number>
  feedback?: {
    strengths?: string[]
    improvements?: string[]
    next_step?: string
  }
  completed: boolean
  problem_slug?: string
  problem?: {
    slug: string
    title: string
    difficulty: string
    category: string
    type: string
  }
  processing?: boolean
  started_at: string
  ended_at?: string
  current_phase: 'clarification' | 'answering' | 'deep_dive' | 'wrap_up'
  // When current_phase began (ISO8601). The interview timer uses this to
  // compute exact phase-elapsed across a page refresh. Optional so older
  // cached responses without it still typecheck.
  phase_entered_at?: string
}

export interface InterviewResumeSummary {
  id: string
  problem_slug: string
  problem_title: string
  started_at: string
  time_limit_secs: number
}

export interface TranscriptEntry {
  role: 'interviewer' | 'user'
  content: string
  ts: string
  turn_id?: string
  is_nudge?: boolean
}

export interface CalendarDay {
  date: string            // "2006-01-02"
  problems_solved: number
  score_earned: number
  interviews_completed?: number
  level: number           // 0–4 GitHub-style intensity
}

export interface CalendarResponse {
  calendar: CalendarDay[]
}
