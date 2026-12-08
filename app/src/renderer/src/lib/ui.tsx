import { useEffect, useState, type ReactNode } from 'react'
import { setToast } from './api'

export function Spinner() { return <span className="spin" role="status" aria-label="Loading" /> }
export function Loading({ rows = 4 }: { rows?: number }) { return <div style={{ display: 'grid', gap: 10, padding: 16 }} aria-busy="true">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ width: `${90 - i * 12}%` }} />)}</div> }
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="empty"><b>{title}</b>{children}</div>
export const ErrorBox = ({ message, retry }: { message: string; retry?: () => void }) => <div className="banner bad" role="alert">{message}{retry && <> <button className="btn sm" onClick={retry}>Retry</button></>}</div>
export const Banner = ({ kind, children }: { kind?: 'warn' | 'bad' | 'ok'; children: ReactNode }) => <div className={`banner ${kind ?? ''}`} role={kind === 'bad' ? 'alert' : undefined}>{children}</div>
export const Badge = ({ kind, children, title }: { kind?: 'ok' | 'warn' | 'bad' | 'info' | 'accent'; children: ReactNode; title?: string }) => <span className={`badge ${kind ?? ''}`} title={title}>{children}</span>

export function Button({ primary, danger, sm, ghost, busy, children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean; danger?: boolean; sm?: boolean; ghost?: boolean; busy?: boolean }) {
  return <button {...p} disabled={p.disabled || busy} className={`btn ${primary ? 'primary' : ''} ${danger ? 'danger' : ''} ${sm ? 'sm' : ''} ${ghost ? 'ghost' : ''} ${p.className ?? ''}`}>{busy && <Spinner />}{children}</button>
}
export function Field({ label, hint, children, id }: { label: string; hint?: string; children: ReactNode; id?: string }) {
  return <div className="field"><label htmlFor={id}>{label}</label>{children}{hint && <span className="hint">{hint}</span>}</div>
}
export function Card({ title, actions, children, pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; pad?: boolean }) {
  return <section className="card">{(title || actions) && <header><h2>{title}</h2><span className="right row">{actions}</span></header>}<div className={pad ? 'body' : ''}>{children}</div></section>
}
export function Stat({ label, value, sub, onClick }: { label: string; value: ReactNode; sub?: string; onClick?: () => void }) {
  return <div className="card stat" style={onClick ? { cursor: 'pointer' } : undefined} onClick={onClick}><div className="l">{label}</div><div className="v">{value}</div>{sub && <div className="s">{sub}</div>}</div>
}
export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: string }[]; value: string; onChange: (id: string) => void }) {
  return <div className="tabs" role="tablist">{tabs.map((t) => <button key={t.id} role="tab" aria-selected={value === t.id} className="tab" onClick={() => onChange(t.id)}>{t.label}</button>)}</div>
}
export function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h) }, [onClose])
  return <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className="modal" role="dialog" aria-modal="true" aria-label={title}><header>{title}</header><div className="body">{children}</div>{footer && <footer>{footer}</footer>}</div></div>
}
export function Confirm({ title, message, confirmLabel, onConfirm, onClose }: { title: string; message: ReactNode; confirmLabel: string; onConfirm: () => void; onClose: () => void }) {
  return <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button primary onClick={() => { onConfirm(); onClose() }}>{confirmLabel}</Button></>}>{message}</Modal>
}
export function Toasts() {
  const [items, setItems] = useState<{ id: number; msg: string; kind: string }[]>([])
  useEffect(() => { setToast((msg, kind = 'ok') => { const id = Date.now() + Math.random(); setItems((x) => [...x, { id, msg, kind }]); setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === 'err' ? 7000 : 3500) }) }, [])
  return <div className="toasts" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast ${t.kind === 'err' ? 'err' : ''}`}>{t.msg}</div>)}</div>
}

export const fmtDate = (s?: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—')
export const fmtDateTime = (s?: string | null) => (s ? new Date(s).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—')
export const salary = (j: any) => (j.salary_min || j.salary_max ? `${j.salary_currency ?? ''} ${[j.salary_min, j.salary_max].filter(Boolean).join('–')}${j.salary_period ? '/' + j.salary_period : ''}`.trim() : null)

export function VerdictBadge({ v }: { v?: string | null }) {
  if (!v) return <Badge>unranked</Badge>
  const k = { PASS: 'ok', FAIL: 'bad', FLAG: 'warn', UNVERIFIED: 'info' }[v] as 'ok' | 'bad' | 'warn' | 'info'
  const t = { PASS: 'Location and hours verified', FAIL: 'Hard rejection', FLAG: 'Conditional (e.g. Lahore)', UNVERIFIED: 'Missing facts: never treated as a pass' }[v]
  return <Badge kind={k} title={t}>{v === 'UNVERIFIED' ? 'Unverified' : v === 'FLAG' ? 'Conditional' : v === 'PASS' ? 'Eligible' : 'Rejected'}</Badge>
}
export function Score({ score, provisional, vetoed }: { score?: number | null; provisional?: number | boolean; vetoed?: number | boolean }) {
  if (score === null || score === undefined) return <span className="faint">—</span>
  return <span className="score" title={provisional ? 'Provisional: behavioral profile pending' : undefined} style={vetoed ? { color: 'var(--bad)', textDecoration: 'line-through' } : undefined}>{score}{provisional ? <sup>p</sup> : null}</span>
}
export function ExtLink({ href, children }: { href?: string | null; children: ReactNode }) {
  if (!href) return <span className="faint">—</span>
  return <a href={href} onClick={(e) => { e.preventDefault(); void window.careerpilot.call('system.openExternal', { url: href }) }}>{children}</a>
}
