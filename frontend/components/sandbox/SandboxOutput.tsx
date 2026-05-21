'use client'

import { memo } from 'react'

interface Props {
  output: string
  error: string
  durationMs?: number
  runtime: 'pyodide' | 'e2b' | null
  runtimeVersion?: string // e.g. "Go 1.21", "Python 3.11"
  isRunning: boolean
}

const SandboxOutput = memo(function SandboxOutput({ output, error, durationMs, runtime, runtimeVersion, isRunning }: Props) {
  if (isRunning) {
    return (
      <div className="bg-[#0d1117] px-4 py-3 flex items-center gap-2">
        <span className="inline-block w-2 h-2 rounded-full bg-[var(--green)] animate-pulse" />
        <span className="text-[11px] text-[#6e7681]">
          {runtime === 'e2b' ? 'Running in E2B sandbox...' : 'Running in browser...'}
        </span>
      </div>
    )
  }

  if (!output && !error) return null

  const runtimeLabel = runtimeVersion
    ? runtimeVersion
    : runtime === 'e2b' ? 'E2B microVM' : 'Pyodide/WASM'

  return (
    <div className="bg-[#0d1117] text-[11px]">
      <div className="flex items-center justify-between px-4 py-2 border-b border-[#21262d]">
        <div className="flex items-center gap-2">
          <span className={`w-1.5 h-1.5 rounded-full ${error ? 'bg-[var(--red)]' : 'bg-[var(--green)]'}`} />
          <span className="text-[#8b949e]">{error ? 'error' : 'output'}</span>
          <span className="text-[#3d444d] text-[10px]">{runtimeLabel}</span>
        </div>
        {durationMs !== undefined && (
          <span className="text-[#3d444d] text-[10px] tabular-nums">{durationMs}ms</span>
        )}
      </div>
      <div className="px-4 py-3 overflow-x-auto max-h-48 overflow-y-auto">
        {output && (
          <pre className="text-[#e6edf3] leading-[1.6] whitespace-pre-wrap break-words">{output}</pre>
        )}
        {error && (
          <pre className="text-[#f85149] leading-[1.6] whitespace-pre-wrap break-words">{error}</pre>
        )}
      </div>
    </div>
  )
})

export default SandboxOutput
