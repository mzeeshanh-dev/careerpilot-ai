import { useEffect, useMemo, useRef, useState } from 'react'

export interface ComboOption { value: number; label: string; hint?: string }

/** A select you can type into: matching options appear below as you type. */
export function Combo({ id, label, value, onChange, options, placeholder = 'Type to search…', minWidth = 300 }: {
  id: string; label?: string; value: number | null; onChange: (v: number | null) => void; options: ComboOption[]; placeholder?: string; minWidth?: number
}) {
  const selected = options.find((o) => o.value === value) ?? null
  const [q, setQ] = useState(''); const [open, setOpen] = useState(false); const [hi, setHi] = useState(0); const box = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase(); const words = t.split(/\s+/).filter(Boolean)
    return (words.length ? options.filter((o) => words.every((w) => `${o.label} ${o.hint ?? ''}`.toLowerCase().includes(w))) : options).slice(0, 60)
  }, [q, options])
  useEffect(() => { const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) { setOpen(false); setQ('') } }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h) }, [])
  useEffect(() => setHi(0), [q])
  const pick = (o: ComboOption | null) => { onChange(o ? o.value : null); setOpen(false); setQ('') }
  return <div className="field" style={{ minWidth, marginBottom: 0 }} ref={box}>
    {label && <label htmlFor={id}>{label}</label>}
    <div className="combo">
      <input id={id} className="input" role="combobox" aria-expanded={open} aria-controls={`${id}-list`} autoComplete="off" placeholder={selected && !open ? selected.label : placeholder}
        value={open ? q : selected?.label ?? ''} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(h + 1, shown.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)) }
          else if (e.key === 'Enter' && open && shown[hi]) { e.preventDefault(); pick(shown[hi]) }
          else if (e.key === 'Escape') { setOpen(false); setQ('') }
        }} />
      {value !== null && <button type="button" className="combo-x" aria-label="Clear selection" onClick={() => pick(null)}>×</button>}
      {open && <ul className="combo-list" id={`${id}-list`} role="listbox">
        {!shown.length ? <li className="combo-none">No match for “{q}”</li> : shown.map((o, i) =>
          <li key={o.value} role="option" aria-selected={o.value === value} className={i === hi ? 'hi' : ''} onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(o) }}>{o.label}{o.hint && <span className="faint"> · {o.hint}</span>}</li>)}
      </ul>}
    </div>
  </div>
}
