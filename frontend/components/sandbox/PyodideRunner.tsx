'use client'

import { useState, useCallback, useRef } from 'react'
import SandboxOutput from './SandboxOutput'

interface PyodideRunnerProps {
  code: string
  problemId?: string
}

// Mock tool implementations that return realistic fake data.
// Free users learn the agent patterns correctly; Pro upsell is real execution.
const MOCK_TOOLS = `
import json, time, random

def web_search(query: str, num_results: int = 5):
    """Mock web search — returns realistic structured results."""
    results = [
        {
            "title": f"Result {i+1} for: {query}",
            "url": f"https://example.com/result-{i+1}",
            "snippet": f"This is a relevant snippet about {query}. Contains useful information for your agent task.",
        }
        for i in range(min(num_results, 5))
    ]
    time.sleep(0.1)  # simulate network latency
    return {"results": results, "total": len(results)}

def call_llm(prompt: str, model: str = "claude-3-sonnet", max_tokens: int = 500):
    """Mock LLM call — returns a plausible completion."""
    time.sleep(0.2)
    return {
        "content": f"[Mock LLM response to: {prompt[:80]}...] Based on the context, the answer involves careful analysis of the key factors at play. The primary consideration is accuracy vs latency tradeoff.",
        "model": model,
        "tokens_used": random.randint(100, max_tokens),
        "cost_usd": round(random.uniform(0.001, 0.005), 4),
    }

def execute_sql(query: str, database: str = "production"):
    """Mock SQL execution — returns realistic tabular data."""
    time.sleep(0.05)
    if "SELECT" in query.upper():
        return {
            "rows": [
                {"id": 1, "value": "example_a", "score": 0.92, "created_at": "2026-01-15"},
                {"id": 2, "value": "example_b", "score": 0.87, "created_at": "2026-01-16"},
                {"id": 3, "value": "example_c", "score": 0.79, "created_at": "2026-01-17"},
            ],
            "row_count": 3,
            "execution_ms": random.randint(5, 50),
        }
    return {"affected_rows": random.randint(1, 10), "execution_ms": random.randint(5, 30)}

def read_file(path: str):
    """Mock file read."""
    return {"content": f"# Mock file content for {path}\\nline 1\\nline 2\\nline 3", "bytes": 512}

def http_request(url: str, method: str = "GET", body: dict = None):
    """Mock HTTP request."""
    time.sleep(0.1)
    return {
        "status": 200,
        "body": {"message": "ok", "data": {"url": url, "method": method}},
        "headers": {"content-type": "application/json"},
        "latency_ms": random.randint(50, 300),
    }
`

declare global {
  interface Window {
    loadPyodide?: (config: { indexURL: string }) => Promise<{
      runPythonAsync: (code: string) => Promise<unknown>
      loadPackage: (packages: string[]) => Promise<void>
    }>
    _pyodideInstance?: Awaited<ReturnType<NonNullable<Window['loadPyodide']>>>
  }
}

async function getPyodide() {
  if (window._pyodideInstance) return window._pyodideInstance

  // Load Pyodide from CDN if not already loaded
  if (!window.loadPyodide) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://cdn.jsdelivr.net/pyodide/v0.25.0/full/pyodide.js'
      script.onload = () => resolve()
      script.onerror = () => reject(new Error('Failed to load Pyodide'))
      document.head.appendChild(script)
    })
  }

  const pyodide = await window.loadPyodide!({
    indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.25.0/full/',
  })
  window._pyodideInstance = pyodide
  return pyodide
}

export default function PyodideRunner({ code, problemId: _problemId }: PyodideRunnerProps) {
  const [output, setOutput] = useState('')
  const [error, setError] = useState('')
  const [isRunning, setIsRunning] = useState(false)
  const [durationMs, setDurationMs] = useState<number | undefined>()
  const [pyodideLoading, setPyodideLoading] = useState(false)
  const hasRun = useRef(false)

  const runCode = useCallback(async () => {
    if (!code.trim()) return
    setIsRunning(true)
    setOutput('')
    setError('')
    setDurationMs(undefined)
    setPyodideLoading(!hasRun.current)

    const start = Date.now()

    // Hoisted so the catch block can recover partial stdout. Assigned inside
    // try so a load failure is still caught.
    let pyodide: Awaited<ReturnType<typeof getPyodide>> | undefined

    try {
      pyodide = await getPyodide()
      hasRun.current = true
      setPyodideLoading(false)

      // Capture stdout/stderr by redirecting sys.stdout
      const captureSetup = `
import sys
import io
_stdout_capture = io.StringIO()
_stderr_capture = io.StringIO()
sys.stdout = _stdout_capture
sys.stderr = _stderr_capture
`
      // Read stdout + stderr as two separate Python string expressions.
      // Returning a tuple from runPythonAsync gives a PyProxy that JS can't
      // destructure cleanly without an explicit .toJs() call — three string
      // returns is simpler and Pyodide auto-converts each to a JS string.
      const restoreStreams = `
sys.stdout = sys.__stdout__
sys.stderr = sys.__stderr__
`
      const readStdout = '_stdout_capture.getvalue()'
      const readStderr = '_stderr_capture.getvalue()'

      await pyodide.runPythonAsync(MOCK_TOOLS + captureSetup)
      await pyodide.runPythonAsync(code)
      const stdout = String(await pyodide.runPythonAsync(readStdout) ?? '')
      const stderr = String(await pyodide.runPythonAsync(readStderr) ?? '')
      await pyodide.runPythonAsync(restoreStreams)

      const elapsed = Date.now() - start
      setDurationMs(elapsed)

      if (stdout) setOutput(stdout)
      if (stderr) setError(stderr)
      if (!stdout && !stderr) setOutput('(no output)')
    } catch (err) {
      const elapsed = Date.now() - start
      setDurationMs(elapsed)
      setPyodideLoading(false)
      // Recover any stdout the user's code emitted BEFORE it threw — useful
      // for debugging. Failure here is non-fatal; we still surface the
      // original error.
      if (pyodide) {
        try {
          const partial = String(await pyodide.runPythonAsync('_stdout_capture.getvalue()') ?? '')
          if (partial) setOutput(partial)
          await pyodide.runPythonAsync('sys.stdout = sys.__stdout__; sys.stderr = sys.__stderr__')
        } catch { /* streams already restored or capture never set — ignore */ }
      }
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setIsRunning(false)
    }
  }, [code])

  return (
    <div className="border-t border-[var(--border)]">
      <div className="flex items-center justify-between px-4 py-2 bg-[var(--surface-1)] border-b border-[var(--border)]">
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-[var(--text-3)]">sandbox</span>
          <span className="text-[9px] text-[var(--text-3)] border border-[var(--border)] px-1.5 py-px">
            browser · pyodide
          </span>
          <span className="text-[9px] text-[var(--text-3)] hidden sm:inline">
            mock tools injected
          </span>
        </div>
        <button
          onClick={runCode}
          disabled={isRunning || !code.trim()}
          className={`text-[10px] px-3 py-1.5 border transition-colors ${
            isRunning || !code.trim()
              ? 'border-[var(--border)] text-[var(--text-3)] cursor-not-allowed'
              : 'border-[var(--green-border)] text-[var(--green)] hover:bg-[var(--green-dim)] cursor-pointer'
          }`}
        >
          {pyodideLoading ? 'Loading Python...' : isRunning ? 'Running...' : '▶ Run'}
        </button>
      </div>

      <SandboxOutput
        output={output}
        error={error}
        durationMs={durationMs}
        runtime="pyodide"
        isRunning={isRunning}
      />

      {!isRunning && !output && !error && (
        <div className="px-4 py-2.5 text-xs text-[var(--text-3)] bg-[var(--surface-1)]">
          Write code above, then click Run to execute in your browser.
        </div>
      )}
    </div>
  )
}
