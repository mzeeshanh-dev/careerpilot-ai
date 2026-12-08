import { useEffect, useRef, useState } from 'react'
import { call } from './api'

/** Case-insensitive match of every typed word against any listed field of a row. */
export function matches(row: Record<string, unknown>, q: string, fields?: string[]): boolean {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return true
  const hay = (fields ?? Object.keys(row)).map((k) => String(row[k] ?? '')).join(' ').toLowerCase()
  return words.every((w) => hay.includes(w))
}

export function SearchBox({ value, onChange, placeholder = 'Search this page…', width = 240 }: { value: string; onChange: (v: string) => void; placeholder?: string; width?: number }) {
  return <div className="searchbox" style={{ width }}><input className="input" type="search" aria-label={placeholder} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} /></div>
}

/** Ctrl+K: search jobs, companies, contacts and applications at once. */
export function GlobalSearch({ go }: { go: (to: string) => void }) {
  const [open, setOpen] = useState(false); const [q, setQ] = useState(''); const [res, setRes] = useState<any>(null); const inp = useRef<HTMLInputElement>(null)
  useEffect(() => { const h = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o) } else if (e.key === 'Escape') setOpen(false) }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h) }, [])
  useEffect(() => { if (open) setTimeout(() => inp.current?.focus(), 0); else { setQ(''); setRes(null) } }, [open])
  useEffect(() => { if (q.trim().length < 2) { setRes(null); return } let live = true; const t = setTimeout(async () => { const r = await call<any>('search.all', { q: q.trim() }).catch(() => null); if (live && r) setRes(r) }, 180); return () => { live = false; clearTimeout(t) } }, [q])
  const nav = (to: string) => { setOpen(false); go(to) }
  const groups: [string, any[], (x: any) => [string, string, string]][] = res ? [
    ['Jobs', res.jobs, (j) => [`job/${j.id}`, j.title, j.company_name]], ['Companies', res.companies, (c) => [`companies/${c.id}`, c.name, '']],
    ['Contacts', res.contacts, (k) => [`recruiters/${k.company_id}`, k.full_name, [k.title, k.company].filter(Boolean).join(' · ')]], ['Applications', res.applications, (a) => [`tracker/${a.id}`, a.title, `${a.company_name} · ${a.status}`]]] : []
  if (!open) return null
  return <div className="gs-back" onMouseDown={() => setOpen(false)}><div className="gs" role="dialog" aria-label="Search everything" onMouseDown={(e) => e.stopPropagation()}>
    <input ref={inp} className="input" placeholder="Search jobs, companies, contacts, applications…" value={q} onChange={(e) => setQ(e.target.value)} />
    <div className="gs-res">{q.trim().length < 2 ? <div className="faint pad">Type at least 2 letters. Esc closes.</div> : !res ? <div className="faint pad">Searching…</div> :
      groups.every(([, r]) => !r.length) ? <div className="faint pad">Nothing matches “{q}”.</div> :
      groups.filter(([, r]) => r.length).map(([name, rows, f]) => <div key={name}><div className="gs-h">{name}</div>{rows.map((r) => { const [to, a, b] = f(r); return <button key={name + (r.id)} className="gs-i" onClick={() => nav(to)}><b>{a}</b>{b && <span className="faint"> · {b}</span>}</button> })}</div>)}</div>
  </div></div>
}
