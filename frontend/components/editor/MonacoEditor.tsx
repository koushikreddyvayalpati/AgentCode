'use client'

import Editor, { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'

// Use the lockfile's Monaco and sanitizer in the browser, including in workers.
globalThis.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === 'typescript' || label === 'javascript') {
      return new Worker(new URL('monaco-editor/languages/features/typescript/ts.worker.js', import.meta.url), { type: 'module' })
    }
    return new Worker(new URL('monaco-editor/editor/editor.worker.js', import.meta.url), { type: 'module' })
  },
}

loader.config({ monaco })

export default Editor
