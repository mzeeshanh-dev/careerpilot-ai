import { useCallback, useEffect, useRef, useState } from 'react'

export async function call<T = any>(channel: string, payload?: unknown): Promise<T> {
  const r = await window.careerpilot.call(channel, payload)
  if (!r.ok) throw new Error(r.error)
  return r.data as T
}

type ToastFn = (msg: string, kind?: 'ok' | 'err') => void
let toastFn: ToastFn = () => {}
export const setToast = (f: ToastFn) => { toastFn = f }
export const toast = (m: string, k: 'ok' | 'err' = 'ok') => toastFn(m, k)

/** Fetch on mount / when deps change, with loading and error state and a manual reload. */
export function useCall<T = any>(channel: string, payload?: unknown, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState<string | null>(null); const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const load = useCallback(async () => {
    const my = ++seq.current
    if (payload === null) { setData(null); setLoading(false); return }   // null payload = nothing to load yet
    setLoading(true)
    try { const d = await call<T>(channel, payload); if (my === seq.current) { setData(d); setError(null) } }
    catch (e) { if (my === seq.current) setError((e as Error).message) }
    finally { if (my === seq.current) setLoading(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, JSON.stringify(payload), ...deps])
  useEffect(() => { void load() }, [load])
  return { data, error, loading, reload: load, setData }
}

/** Run an action with a busy flag; errors become toasts. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const run = useCallback(async <T,>(fn: () => Promise<T>, okMsg?: string): Promise<T | undefined> => {
    setBusy(true)
    try { const r = await fn(); if (okMsg) toast(okMsg); return r } catch (e) { toast((e as Error).message, 'err'); return undefined } finally { setBusy(false) }
  }, [])
  return { busy, run }
}

export function useRoute(): [string[], (to: string) => void] {
  const get = () => (location.hash.replace(/^#\/?/, '') || 'dashboard').split('/')
  const [parts, setParts] = useState(get)
  useEffect(() => { const h = () => setParts(get()); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h) }, [])
  return [parts, (to) => { location.hash = `#/${to}` }]
}
