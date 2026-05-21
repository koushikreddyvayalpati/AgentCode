'use client'

import { useEffect, useState } from 'react'

interface Props { startedAt: string; limitSecs: number }

export default function Timer({ startedAt, limitSecs }: Props) {
  const [remaining, setRemaining] = useState(0)

  useEffect(() => {
    const update = () => {
      const elapsed = (Date.now() - new Date(startedAt).getTime()) / 1000
      setRemaining(Math.max(0, limitSecs - elapsed))
    }
    update()
    const interval = setInterval(update, 1000)
    return () => clearInterval(interval)
  }, [startedAt, limitSecs])

  const mins  = Math.floor(remaining / 60)
  const secs  = Math.floor(remaining % 60)
  const isLow = remaining < 300

  return (
    <span className={`text-xs tabular-nums ${isLow ? 'text-[var(--red)]' : 'text-[var(--text-3)]'}`}>
      {String(mins).padStart(2, '0')}:{secs.toString().padStart(2, '0')}
    </span>
  )
}
