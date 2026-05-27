import { memo } from 'react'

// Per-company chip tokens. Brand-recognisable colours mapped onto the existing
// design-system palette — every value is a CSS var, so dark mode flips
// automatically. `text` is foreground, `bg` is the soft surface, `border` is
// the chip outline. Unknown companies fall back to a neutral gray.
const COMPANY_TOKENS: Record<string, { text: string; bg: string; border: string }> = {
  anthropic: { text: 'var(--brand)',  bg: 'var(--brand-soft)',  border: 'var(--brand-border)'  },
  openai:    { text: 'var(--green)',  bg: 'var(--green-dim)',   border: 'var(--green-border)'  },
  google:    { text: 'var(--blue)',   bg: 'var(--blue-dim)',    border: 'var(--blue-border)'   },
  microsoft: { text: 'var(--blue)',   bg: 'var(--blue-dim)',    border: 'var(--blue-border)'   },
  meta:      { text: 'var(--purple)', bg: 'var(--purple-dim)',  border: 'var(--purple-border)' },
  amazon:    { text: 'var(--yellow)', bg: 'var(--yellow-dim)',  border: 'var(--yellow-border)' },
  cohere:    { text: 'var(--purple)', bg: 'var(--purple-dim)',  border: 'var(--purple-border)' },
}

interface Props {
  name: string
  /** Optional size — `xs` for inline lists, `sm` for headers/cards. */
  size?: 'xs' | 'sm'
}

const CompanyChip = memo(function CompanyChip({ name, size = 'xs' }: Props) {
  const t = COMPANY_TOKENS[name.toLowerCase()] ?? {
    text: 'var(--text-3)', bg: 'var(--surface-1)', border: 'var(--border)',
  }
  const sizeCls = size === 'sm'
    ? 'text-[10px] px-2 py-0.5'
    : 'text-[9px] px-1.5 py-px'
  return (
    <span
      className={`font-medium uppercase tracking-wider border rounded-sm flex-shrink-0 ${sizeCls}`}
      style={{ color: t.text, background: t.bg, borderColor: t.border }}
    >
      {name}
    </span>
  )
})

export default CompanyChip
