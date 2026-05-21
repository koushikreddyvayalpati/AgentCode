import type { Config } from 'tailwindcss'

const config: Config = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        // sans is now Inter — flips default font for every Tailwind class
        // that doesn't explicitly opt into `font-mono`. Components that want
        // terminal styling must add `font-mono` rather than getting it for free.
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      borderRadius: {
        // Token-driven radius scale. Cards/buttons → DEFAULT (8px),
        // inputs → sm (6px), modals/avatars → lg (12px) or full.
        sm: 'var(--r-sm)',
        DEFAULT: 'var(--r-md)',
        md: 'var(--r-md)',
        lg: 'var(--r-lg)',
      },
      colors: {
        surface:  'var(--surface)',
        's1':     'var(--surface-1)',
        's2':     'var(--surface-2)',
        's3':     'var(--surface-3)',
        border:   { DEFAULT: 'var(--border)', strong: 'var(--border-2)' },
        tx:       { DEFAULT: 'var(--text)', '2': 'var(--text-2)', '3': 'var(--text-3)' },
        ink:      'var(--black)',
        brand:    {
          DEFAULT: 'var(--brand)',
          hover:   'var(--brand-hover)',
          soft:    'var(--brand-soft)',
          border:  'var(--brand-border)',
          fg:      'var(--brand-fg)',
        },
        pass:     'var(--green)',
        fail:     'var(--red)',
        warn:     'var(--yellow)',
        info:     'var(--blue)',
        accent:   'var(--purple)',
      },
      boxShadow: {
        sm: 'var(--shadow-sm)',
        DEFAULT: 'var(--shadow)',
        md: 'var(--shadow)',
        lg: 'var(--shadow-lg)',
      },
    },
  },
  plugins: [],
}

export default config
