// HTTP client used by every external integration: timeouts, bounded retries with
// backoff, Retry-After support, robots.txt enforcement and an injectable fetch.
export const USER_AGENT = 'CareerPilotAI/0.1 (personal job-search assistant; respects robots.txt)'

export class HttpError extends Error {
  constructor(message: string, readonly status: number | null, readonly retryable: boolean) { super(message) }
}
export class RobotsBlockedError extends Error {
  constructor(readonly url: string, detail: string) { super(`robots.txt: ${detail} (${url})`) }
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>
export interface HttpOptions {
  fetchImpl?: FetchFn
  retries?: number
  timeoutMs?: number
  baseDelayMs?: number
  sleep?: (ms: number) => Promise<void>
  headers?: Record<string, string>
}
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function fetchWithRetry(url: string, init: RequestInit = {}, o: HttpOptions = {}): Promise<Response> {
  const fetchFn = o.fetchImpl ?? ((u, i) => fetch(u, i))
  const retries = o.retries ?? 2
  const sleep = o.sleep ?? defaultSleep
  let last: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 20000)
    try {
      const res = await fetchFn(url, {
        ...init, signal: ctl.signal,
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*', ...o.headers, ...(init.headers as Record<string, string> | undefined) }
      })
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after'))
        last = new HttpError(`HTTP ${res.status}`, res.status, true)
        if (attempt < retries) { await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 30000) : (o.baseDelayMs ?? 500) * 2 ** attempt); continue }
        throw last
      }
      return res
    } catch (e) {
      if (e instanceof HttpError) throw e
      last = new HttpError(`network error: ${(e as Error).message}`, null, true)
      if (attempt < retries) { await sleep((o.baseDelayMs ?? 500) * 2 ** attempt); continue }
    } finally { clearTimeout(timer) }
  }
  throw last
}

export async function getJson<T = unknown>(url: string, o: HttpOptions = {}): Promise<T> {
  const res = await fetchWithRetry(url, { headers: { Accept: 'application/json' } }, o)
  // A 404 is a broken link, not proof a posting closed.
  if (!res.ok) throw new HttpError(`HTTP ${res.status}`, res.status, false)
  return (await res.json()) as T
}

// ---- robots.txt ----------------------------------------------------------
interface Rule { allow: boolean; path: string }
export function parseRobots(text: string, agent = 'careerpilotai'): Rule[] {
  const groups: { agents: string[]; rules: Rule[] }[] = []
  let cur: { agents: string[]; rules: Rule[] } | null = null
  let lastWasAgent = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase(); const val = m[2].trim()
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur) }
      cur.agents.push(val.toLowerCase()); lastWasAgent = true
    } else if ((key === 'allow' || key === 'disallow') && cur) {
      lastWasAgent = false
      if (val !== '' || key === 'allow') cur.rules.push({ allow: key === 'allow', path: val })
    } else lastWasAgent = false
  }
  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && agent.includes(a)))
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'))
  return chosen.flatMap((g) => g.rules)
}
export function robotsAllows(rules: Rule[], pathAndQuery: string): boolean {
  let best: Rule | null = null
  for (const r of rules) {
    const pat = r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')
    if (!new RegExp('^' + pat).test(pathAndQuery)) continue
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r
  }
  return best ? best.allow : true
}

export class RobotsGate {
  private cache = new Map<string, Rule[] | 'unconfirmed'>(); private cause = new Map<string, string>()
  constructor(private o: HttpOptions = {}) {}
  /** Throws RobotsBlockedError unless robots.txt allows the URL. An unreachable robots.txt is "unconfirmed" and blocks. */
  async assertAllowed(url: string): Promise<void> {
    const u = new URL(url)
    let rules = this.cache.get(u.origin)
    if (!rules) {
      try {
        const res = await fetchWithRetry(`${u.origin}/robots.txt`, {}, { ...this.o, retries: 2 })
        if (res.status === 404 || res.status === 410) rules = []
        else if (res.status >= 400) rules = 'unconfirmed'
        else rules = parseRobots(await res.text())
      } catch (e) { rules = 'unconfirmed'; this.cause.set(u.origin, (e as Error).message) }
      this.cache.set(u.origin, rules)
    }
    if (rules === 'unconfirmed') throw new RobotsBlockedError(url, `could not be confirmed${this.cause.get(u.origin) ? ` (${this.cause.get(u.origin)})` : ''}, so the request was not made`)
    if (!robotsAllows(rules, u.pathname + u.search)) throw new RobotsBlockedError(url, 'path is disallowed')
  }
}
