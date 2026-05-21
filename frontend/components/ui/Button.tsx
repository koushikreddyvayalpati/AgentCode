'use client'

import { ButtonHTMLAttributes, forwardRef, ReactNode } from 'react'

/**
 * Button — single source of truth for clickable actions.
 *
 * Variants are mapped to globals.css classes (.btn-primary etc.) so the look
 * is owned by the design tokens, not by every consumer. This eliminates the
 * "every button is slightly different" problem the audit flagged.
 *
 * Use:
 *   <Button>Save</Button>                     // primary
 *   <Button variant="secondary">Cancel</Button>
 *   <Button variant="ghost" leftIcon={<X/>}>Close</Button>
 *   <Button variant="danger" loading>Delete</Button>
 */

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
type Size = 'sm' | 'md' | 'lg'

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  leftIcon?: ReactNode
  rightIcon?: ReactNode
  loading?: boolean
  fullWidth?: boolean
}

const variantClass: Record<Variant, string> = {
  primary:   'btn-primary',
  secondary: 'btn-secondary',
  ghost:     'btn-ghost',
  danger:    'btn-danger',
}

const sizeClass: Record<Size, string> = {
  sm: 'btn-sm',
  md: '',
  lg: 'btn-lg',
}

export const Button = forwardRef<HTMLButtonElement, Props>(function Button(
  { variant = 'primary', size = 'md', leftIcon, rightIcon, loading, fullWidth, disabled, className = '', children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      // Disable when explicitly disabled OR while loading — prevents
      // double-submission, which is the #1 cause of duplicate writes.
      disabled={disabled || loading}
      // aria-busy communicates async state to screen readers (WCAG 4.1.3).
      aria-busy={loading || undefined}
      className={`${variantClass[variant]} ${sizeClass[size]} ${fullWidth ? 'w-full' : ''} ${className}`}
      {...rest}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="inline-block w-3.5 h-3.5 border-2 border-current border-r-transparent rounded-full animate-spin"
        />
      ) : leftIcon}
      {children}
      {!loading && rightIcon}
    </button>
  )
})
