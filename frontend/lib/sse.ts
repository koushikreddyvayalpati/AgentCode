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
 * @param signal     Abort to stop polling (unmount / navigation). Without it
 *                   a backgrounded fallback poll keeps fetching every 2s for
 *                   the full 5 minutes after the user has left the page.
 */
export async function pollSubmission(
  id: string,
  token: string,
  onChunk: (data: string) => void,
  onDone?: () => void,
  intervalMs = 2_000,
  maxWaitMs  = 5 * 60 * 1_000,
  signal?: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + maxWaitMs

  while (Date.now() < deadline) {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'))
        return
      }
      const t = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, intervalMs)
      const onAbort = () => {
        clearTimeout(t)
        reject(new DOMException('Aborted', 'AbortError'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    })

    const res = await fetch(`${API_URL}/api/v1/submissions/${id}`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      credentials: 'include',
      signal,
    })

    if (!res.ok) {
      // 408/429 are transient throttles — keep polling. Any other 4xx is
      // fatal (401 expired token, 404 bad id): polling for 5 more minutes
      // cannot succeed and just hammers the API.
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
        throw new Error(`poll failed: HTTP ${res.status}`)
      }
      continue // 5xx / throttle — transient, keep polling
    }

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
  let res: Response
  try {
    res = await fetch(`${API_URL}${path}`, {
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
  } catch (err) {
    // Connection refused / DNS failure / offline before headers arrive.
    // Distinguish from mid-stream drops so callers can show a precise message.
    if ((err as Error)?.name === 'AbortError') throw err
    throw new SSEConnectError('Could not reach the server. Check your connection.')
  }

  if (!res.ok || !res.body) {
    // Try to surface the structured error body if the backend sent one.
    let detail = `HTTP ${res.status}`
    try {
      const txt = await res.text()
      const parsed = JSON.parse(txt)
      if (parsed?.error) detail = parsed.error
    } catch { /* non-JSON body — keep status-based message */ }
    throw new SSEConnectError(detail)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  // Idle watchdog. The backend heartbeats every 10s (": ping" comments), so
  // a healthy stream always delivers bytes well within this window. If the
  // network dies silently (mobile handoff, NAT drop with no FIN), reader.read()
  // would otherwise hang forever with no error and no UI feedback. Four missed
  // heartbeats = the connection is dead; cancel the read so the loop exits and
  // we surface a drop the caller can act on.
  const IDLE_TIMEOUT_MS = 45_000
  let idleDropped = false
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const armIdleWatchdog = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleDropped = true
      reader.cancel().catch(() => {})
    }, IDLE_TIMEOUT_MS)
  }

  // Named-event tracking — hoisted OUTSIDE the read loop so an `event:`
  // line and its paired `data:` line can survive chunk boundaries.
  let pendingEvent: string | null = null

  // Track whether we ever received a `done` event OR an error event from
  // the server. If the stream closes without either, we treat it as a
  // mid-stream drop (network blip, server restart, proxy timeout) and
  // raise a distinct error so the UI can show "connection lost" instead
  // of silently committing whatever partial content arrived.
  //
  // NOTE: We intentionally do NOT auto-reconnect. The interview backend
  // has already committed the user message and may have streamed partial
  // output — resending would double-bill Claude and duplicate the turn.
  // Graceful degradation = surface the drop and let the user retry.
  let receivedTerminator = false
  let chunkCount = 0

  try {
    armIdleWatchdog()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      armIdleWatchdog()

      buffer += decoder.decode(value, { stream: true })

      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        if (line.startsWith('event: ')) {
          const name = line.slice(7).trim()
          if (name === 'done') {
            receivedTerminator = true
            onDone?.()
            return
          }
          // `error` is also a terminator — server won't send more after it.
          if (name === 'error') receivedTerminator = true
          pendingEvent = name
          continue
        }
        if (line.startsWith('data: ')) {
          const data = line.slice(6)
          if (data === 'done' || data === '[DONE]') {
            receivedTerminator = true
            onDone?.()
            return
          }
          if (pendingEvent) {
            onEvent?.(pendingEvent, data)
            pendingEvent = null
          } else {
            chunkCount++
            onChunk(data)
          }
        }
      }
    }
    // Watchdog fired: no bytes (not even heartbeats) for the full idle
    // window — the socket is dead regardless of whether content arrived.
    if (idleDropped) {
      throw new SSEDropError('Connection lost — no data received. Please retry.')
    }
    // Stream closed cleanly without a terminator — treat as a drop if we
    // were mid-response. Empty stream (no chunks AT ALL) might just be a
    // successful POST with no body to return; let those finish as onDone.
    if (!receivedTerminator && chunkCount > 0) {
      throw new SSEDropError('Connection lost mid-response — please retry.')
    }
    onDone?.()
  } finally {
    clearTimeout(idleTimer)
    reader.cancel().catch(() => {})
  }
}

/**
 * Thrown when the SSE connection couldn't be established (DNS, TCP, HTTP error
 * before/at headers). Caller can show a "couldn't reach server" message.
 */
export class SSEConnectError extends Error {
  constructor(msg: string) { super(msg); this.name = 'SSEConnectError' }
}

/**
 * Thrown when the connection drops AFTER the server began streaming. Distinct
 * from SSEConnectError because the server-side state has likely already
 * committed (e.g. interview turn persisted to DB) — retrying the request would
 * double-execute the operation.
 */
export class SSEDropError extends Error {
  constructor(msg: string) { super(msg); this.name = 'SSEDropError' }
}
