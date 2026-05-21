const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080'

/**
 * Poll GET /api/v1/submissions/:id until status is terminal.
 * Used as a fallback when SSE is unavailable (e.g., network error,
 * proxy that doesn't support streaming, or Safari limitations).
 *
 * Resolves with the final submission JSON string (same shape as the SSE
 * `data:` frame so callers can reuse the same onChunk/onDone handlers).
 *
 * @param id         Submission UUID
 * @param token      Bearer token
 * @param onChunk    Called once with the final JSON string
 * @param onDone     Called after onChunk — signals completion
 * @param intervalMs Poll interval (default 2 000 ms)
 * @param maxWaitMs  Give up after this many ms (default 5 min)
 */
export async function pollSubmission(
  id: string,
  token: string,
  onChunk: (data: string) => void,
  onDone?: () => void,
  intervalMs = 2_000,
  maxWaitMs  = 5 * 60 * 1_000,
): Promise<void> {
  const deadline = Date.now() + maxWaitMs

  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, intervalMs))

    const res = await fetch(`${API_URL}/api/v1/submissions/${id}`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      credentials: 'include',
    })

    if (!res.ok) continue // transient error — keep polling

    const sub = await res.json()
    if (sub.status === 'pass' || sub.status === 'fail' || sub.status === 'error') {
      onChunk(JSON.stringify(sub))
      onDone?.()
      return
    }
  }

  // Deadline exceeded — surface as error so caller can update UI
  throw new Error('poll timeout: submission not evaluated within 5 minutes')
}

export interface SSEOptions {
  token: string
  onMessage: (data: string) => void
  onError?: (err: Event) => void
  onDone?: () => void
}

// connectSSE is intentionally unsupported: EventSource cannot send an
// Authorization header, so any JWT-protected stream would silently 401.
// Use fetchSSE instead.
export function connectSSE(_path: string, _options: SSEOptions): () => void {
  throw new Error(
    'connectSSE is unsupported: EventSource cannot send Authorization headers. Use fetchSSE instead.',
  )
}

// Fetch-based SSE for endpoints that need Authorization header.
// Pass an AbortSignal to cancel the stream (e.g. on component unmount or navigation).
//
// onChunk receives default data: lines (no `event:` prefix).
// onEvent receives named events (e.g. `event: phase_change\ndata: {...}`).
export async function fetchSSE(
  path: string,
  token: string,
  onChunk: (chunk: string) => void,
  onDone?: () => void,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
  onEvent?: (name: string, data: string) => void,
): Promise<void> {
  const res = await fetch(`${API_URL}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
    },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'include',
    signal,
  })

  if (!res.ok || !res.body) {
    throw new Error(`SSE connection failed: ${res.status}`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  // Named-event tracking — hoisted OUTSIDE the read loop so an `event:`
  // line and its paired `data:` line can survive chunk boundaries.
  let pendingEvent: string | null = null

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })

      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        if (line.startsWith('event: ')) {
          const name = line.slice(7).trim()
          if (name === 'done') { onDone?.(); return }
          pendingEvent = name
          continue
        }
        if (line.startsWith('data: ')) {
          const data = line.slice(6)
          if (data === 'done' || data === '[DONE]') {
            onDone?.()
            return
          }
          if (pendingEvent) {
            onEvent?.(pendingEvent, data)
            pendingEvent = null
          } else {
            onChunk(data)
          }
        }
      }
    }
    onDone?.()
  } finally {
    reader.cancel().catch(() => {})
  }
}
