import { Db, j, nowIso, type Row } from '../db/database'
import { fetchWithRetry, RobotsGate, type HttpOptions } from '../net/http'
import { emailsIn, hostOf, links, meta, title as pageTitle } from '../net/html'
import { parseJobPostings } from '../discovery/sources/careerpage'
import { stripInvisible } from '../util'

const SOCIAL_OR_AGGREGATOR = /(linkedin|facebook|twitter|x\.com|instagram|youtube|glassdoor|indeed|rozee|crunchbase|wikipedia|freehire|lever\.co|greenhouse|workable|ashbyhq|wellfound|weworkremotely|remoteok)/i

export interface SearchHit { title: string; url: string; snippet: string }
export interface PersonHit { name: string; title: string | null; linkedinUrl: string; evidence: string }
export interface SearchProvider { name: string; search(query: string): Promise<SearchHit[]>; people?(company: string): Promise<PersonHit[]> }

export class CompanyService {
  private robots: RobotsGate
  constructor(private db: Db, private http: HttpOptions = {}, private search?: SearchProvider) { this.robots = new RobotsGate(http) }

  addFact(companyId: number, field: string, value: string, sourceUrl: string) {
    this.db.run('INSERT INTO company_facts(company_id,field,value,source_url) VALUES (?,?,?,?)', companyId, field, value, sourceUrl)
  }

  /** The user (or a verified employer-page job) supplies the website; a search hit alone is only a suggestion. */
  setWebsite(companyId: number, url: string) {
    const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw new Error('website must be http(s)')
    this.db.run('UPDATE companies SET website=?, updated_at=? WHERE id=?', u.origin, nowIso(), companyId)
  }
  setLinkedIn(companyId: number, url: string, foundOn?: string) {
    if (!/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/company\/[A-Za-z0-9_%.-]+\/?$/.test(url)) throw new Error('not a LinkedIn company page URL')
    this.db.run('UPDATE companies SET linkedin_url=?, updated_at=? WHERE id=?', url.replace(/\/$/, ''), nowIso(), companyId)
    this.addFact(companyId, 'linkedin_url', url, foundOn ?? url)
  }

  /** Suggest an official website via the configured search provider. Returned as a suggestion for the user to confirm. */
  async suggestWebsite(companyId: number): Promise<SearchHit[]> {
    if (!this.search) throw new Error('No search provider configured (Settings > Integrations). Enter the website manually instead.')
    const c = this.db.get<Row>('SELECT * FROM companies WHERE id=?', companyId); if (!c) throw new Error('company not found')
    const key = c.name_key.replace(/-/g, '')
    const out = new Map<string, SearchHit>()
    // Web search is not deterministic: a second differently-worded query recovers sites the first one missed.
    for (const q of [`${c.name} official website`, `${c.name} Pakistan company about careers`]) {
      let hits: SearchHit[] = []; try { hits = await this.search.search(q) } catch (e) { if (!out.size && q.endsWith('website')) throw e }
      for (const h of hits) {
        const host = hostOf(h.url); if (!host || SOCIAL_OR_AGGREGATOR.test(host) || !host.replace(/[.-]/g, '').includes(key.slice(0, 6))) continue
        let origin: string; try { origin = new URL(h.url).origin } catch { continue }   // the company's site, not one inner page
        if (!out.has(origin)) out.set(origin, { ...h, url: origin })
      }
      if (out.size) break
    }
    return [...out.values()]
  }

  /** Fetch the confirmed website (robots-checked) and record only what the pages state, each with its source URL. */
  async research(companyId: number): Promise<{ facts: number; careersUrl: string | null; openings: number; notes: string[] }> {
    const c = this.db.get<Row>('SELECT * FROM companies WHERE id=?', companyId); if (!c) throw new Error('company not found')
    if (!c.website) throw new Error('Set the official website first (confirm a suggestion or enter it manually).')
    const notes: string[] = []; let facts = 0
    const add = (f: string, v: string | null | undefined, src: string) => { if (v) { this.addFact(companyId, f, stripInvisible(v).slice(0, 600), src); facts++ } }
    await this.robots.assertAllowed(c.website)
    const res = await fetchWithRetry(c.website, { headers: { Accept: 'text/html' } }, this.http)
    if (!res.ok) throw new Error(`website returned HTTP ${res.status} (this does not mean the company is closed)`)
    const html = await res.text()
    const description = meta(html, 'og:description') ?? meta(html, 'description')
    add('page_title', pageTitle(html), c.website); add('description', description, c.website)
    const all = links(html, c.website)
    const careers = all.find((l) => /career|jobs|join[- ]us|work[- ]with[- ]us|hiring/i.test(`${l.text} ${l.href}`))?.href ?? null
    const linkedin = all.find((l) => /linkedin\.com\/company\//i.test(l.href))?.href ?? null
    let industry: string | null = null, hq: string | null = null
    for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const d = JSON.parse(m[1]); for (const n of [d, ...(d['@graph'] ?? [])]) {
          if (n?.['@type'] && /Organization|Corporation|LocalBusiness/.test(String(n['@type']))) {
            industry = industry ?? n.industry ?? null
            const a = n.address; if (a && !hq) hq = [a.streetAddress, a.addressLocality, a.addressCountry?.name ?? a.addressCountry].filter(Boolean).join(', ') || null
          }
        }
      } catch { /* ignore malformed JSON-LD */ }
    }
    add('industry', industry, c.website); add('headquarters', hq, c.website)
    if (linkedin) { try { this.setLinkedIn(companyId, linkedin.split('?')[0], c.website); facts++ } catch { notes.push('LinkedIn link on the site was not a company page URL') } }
    let openings = 0
    if (careers) {
      add('careers_url', careers, c.website)
      try {
        await this.robots.assertAllowed(careers)
        const cr = await fetchWithRetry(careers, { headers: { Accept: 'text/html' } }, this.http)
        if (cr.ok) { const postings = parseJobPostings(await cr.text(), careers); openings = postings.length; if (openings) add('open_roles', postings.map((p) => p.title).slice(0, 25).join('; '), careers) }
        else notes.push(`careers page returned HTTP ${cr.status}`)
      } catch (e) { notes.push(`careers page not read: ${(e as Error).message}`) }
    }
    this.db.run(
      `UPDATE companies SET careers_url=COALESCE(?,careers_url), description=COALESCE(?,description), industry=COALESCE(?,industry),
         headquarters=COALESCE(?,headquarters), verified_at=?, updated_at=? WHERE id=?`, careers, description, industry, hq, nowIso(), nowIso(), companyId)
    return { facts, careersUrl: careers, openings, notes }
  }

  /** Candidate LinkedIn company pages from a public search. Nothing is stored: the user confirms one with setLinkedIn. */
  async suggestLinkedIn(companyId: number): Promise<SearchHit[]> {
    if (!this.search) throw new Error('No search provider configured (Settings > Research providers).')
    const c = this.db.get<Row>('SELECT * FROM companies WHERE id=?', companyId); if (!c) throw new Error('company not found')
    const hits = await this.search.search(`"${c.name}" company page site:linkedin.com/company`)
    const seen = new Set<string>()
    return hits.filter((h) => /^https?:\/\/([a-z]{2,3}\.)?linkedin\.com\/company\/[^/?#]+/i.test(h.url)).map((h) => ({ ...h, url: h.url.replace(/[?#].*$/, '').replace(/\/$/, '') })).filter((h) => !seen.has(h.url) && seen.add(h.url)).slice(0, 5)
  }

  /** Public contact emails on the company's own site (origin 'public'); never guessed. */
  async publicEmails(companyId: number): Promise<string[]> {
    const c = this.db.get<Row>('SELECT * FROM companies WHERE id=?', companyId); if (!c?.website) throw new Error('Set the official website first.')
    const domain = hostOf(c.website)!; const found = new Set<string>()
    const pages = [c.website, `${c.website}/contact`, `${c.website}/contact-us`, `${c.website}/careers`, c.careers_url].filter(Boolean) as string[]
    for (const p of pages) {
      try {
        await this.robots.assertAllowed(p); const r = await fetchWithRetry(p, {}, this.http); if (!r.ok) continue
        for (const e of emailsIn(await r.text())) if (hostOf(`https://${e.split('@')[1]}`)?.endsWith(domain.split('.').slice(-2).join('.'))) {
          found.add(e)
          this.db.run(`INSERT OR IGNORE INTO contact_emails(company_id,email,origin,verification,source_url,checked_at) VALUES (?,?,'public','unknown',?,?)`, companyId, e, p, nowIso())
        }
      } catch { /* page unreachable or blocked: skip */ }
    }
    return [...found]
  }

  report(companyId: number) {
    const c = this.db.get<Row>('SELECT * FROM companies WHERE id=?', companyId); if (!c) return null
    return { company: c, verifiedFacts: this.db.all('SELECT field,value,source_url,observed_at FROM company_facts WHERE company_id=? ORDER BY id', companyId),
             openJobs: this.db.all(`SELECT id,title,status FROM jobs WHERE company_id=?`, companyId),
             interpretation: { summary: c.ai_summary, relevance: c.ai_relevance, note: 'AI-generated interpretation; not a verified fact.' } }
  }
}

export class BraveSearch implements SearchProvider {
  name = 'brave'
  constructor(private apiKey: string, private http: HttpOptions = {}) {}
  async search(query: string): Promise<SearchHit[]> {
    const res = await fetchWithRetry(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10`, { headers: { Accept: 'application/json', 'X-Subscription-Token': this.apiKey } }, this.http)
    if (!res.ok) throw new Error(`Brave Search returned HTTP ${res.status}`)
    const d = (await res.json()) as any
    return (d.web?.results ?? []).map((r: any) => ({ title: String(r.title ?? ''), url: String(r.url ?? ''), snippet: String(r.description ?? '') }))
  }
}
void j
