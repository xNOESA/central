// Central's small component kit. Styling lives in styles/global.css.
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, X } from 'lucide-react'
import type { SessionState } from '../lib/types'

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'quiet' | 'danger' | 'default'
  size?: 'sm' | 'md'
  icon?: ReactNode
  iconOnly?: boolean
  busy?: boolean
}

export function Button({ variant = 'default', size = 'md', icon, iconOnly, busy, children, className = '', ...rest }: BtnProps) {
  const cls = ['btn', variant !== 'default' && variant, size === 'sm' && 'sm', iconOnly && 'icon', className].filter(Boolean).join(' ')
  return (
    <button type="button" className={cls} disabled={busy || rest.disabled} {...rest}>
      {busy ? <Loader2 size={size === 'sm' ? 13 : 15} className="spin" /> : icon}
      {!iconOnly && children}
    </button>
  )
}

export function StateDot({ state, title }: { state: SessionState | string; title?: string }) {
  return <span className={`dot ${state}`} title={title} aria-label={title} />
}

export function Meter({ pct, level = 0, tone, label }: { pct: number | null; level?: number; tone?: 'lavender'; label?: string }) {
  const p = Math.max(0, Math.min(100, pct ?? 0))
  return (
    <div className={`meter l${level} ${tone || ''}`} role="meter" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <span style={{ width: `${p}%` }} />
    </div>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return <button type="button" className="toggle" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[] }) {
  return (
    <div className="tabs" role="tablist">
      {items.map((i) => (
        <button key={i.value} type="button" role="tab" className="tab" aria-selected={i.value === value} onClick={() => onChange(i.value)}>
          {i.label}
        </button>
      ))}
    </div>
  )
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </div>
  )
}

export function Panel({
  title,
  sub,
  actions,
  children,
  className = '',
  bodyClass = 'panel-body',
}: {
  title?: ReactNode
  sub?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  bodyClass?: string
}) {
  return (
    <section className={`panel ${className}`}>
      {(title || actions) && (
        <header className="panel-head">
          <h3 className="panel-title">
            {title}
            {sub && <span className="sub">{sub}</span>}
          </h3>
          {actions && <div className="row">{actions}</div>}
        </header>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  )
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}

export function Modal({
  title,
  sub,
  onClose,
  children,
  footer,
  wide,
}: {
  title: ReactNode
  sub?: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Callers often pass a new onClose each render; keep the latest without
  // re-running the effects below (which would steal focus on every keystroke).
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])
  // Focus the first field once, when the dialog opens.
  useEffect(() => {
    if (ref.current?.contains(document.activeElement)) return
    ref.current?.querySelector<HTMLElement>('input, textarea, select')?.focus()
  }, [])
  // Portal to <body>: a backdrop-filter on an ancestor would trap position: fixed.
  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" ref={ref}>
        <div className="modal-head row" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          <Button variant="quiet" size="sm" iconOnly icon={<X size={15} />} onClick={onClose} aria-label="Close" />
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <Loader2 size={size} className="spin" style={{ color: 'var(--ink-3)' }} />
}

/** A confirm dialog that resolves to true/false. */
export function Confirm({
  title,
  body,
  confirm = 'Continue',
  danger,
  onDone,
}: {
  title: string
  body?: ReactNode
  confirm?: string
  danger?: boolean
  onDone: (ok: boolean) => void
}) {
  return (
    <Modal
      title={title}
      onClose={() => onDone(false)}
      footer={
        <>
          <Button variant="quiet" onClick={() => onDone(false)}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={() => onDone(true)} autoFocus>
            {confirm}
          </Button>
        </>
      }
    >
      {body && <div className="small" style={{ color: 'var(--ink-2)' }}>{body}</div>}
    </Modal>
  )
}
