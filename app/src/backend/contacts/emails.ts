import { Db, nowIso, type Row } from '../db/database'
import { fetchWithRetry, type HttpOptions } from '../net/http'
import type { EmailVerification } from '../../shared/domain'

export interface EmailProviderResult { email: string; firstName?: string; lastName?: string; position?: string; confidence?: number; sources?: string[] }
export interface EmailProvider {
  name: string
  domainSearch(domain: string): Promise<EmailProviderResult[]>
  verify(email: string): Promise<{ result: EmailVerification; detail: string }>
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export class HunterProvider implements EmailProvider {
  name = 'hunter'
  constructor(private apiKey: string, private http: HttpOptions = {}) {}
  private async get(path: string, params: Record<string, string>) {
    const res = await fetchWithRetry(`https://api.hunter.io/v2/${path}?${new URLSearchParams({ ...params, api_key: this.apiKey })}`, { headers: { Accept: 'application/json' } }, this.http)
    if (res.status === 401 || res.status === 403) throw new Error('Hunter rejected the API key')
    if (res.status === 429) throw new Error('Hunter rate/credit limit reached')
    if (!res.ok) throw new Error(`Hunter returned HTTP ${res.status}`)
    return (await res.json()) as any
  }
  async domainSearch(domain: string) {
    const d = await this.get('domain-search', { domain, limit: '20' })
    return (d.data?.emails ?? []).map((e: any) => ({ email: e.value, firstName: e.first_name, lastName: e.last_name, position: e.position, confidence: e.confidence,
      sources: (e.sources ?? []).map((s: any) => s.uri).filter(Boolean) }))
  }
  async verify(email: string) {
    const d = await this.get('email-verifier', { email }); const s = d.data?.status as string | undefined
    const map: Record<string, EmailVerification> = { valid: 'verified', accept_all: 'risky', webmail: 'valid_unverified', disposable: 'invalid', invalid: 'invalid', unknown: 'unknown' }
    return { result: map[s ?? 'unknown'] ?? 'unknown', detail: `hunter:${s ?? 'unknown'}` }
  }
}

export class EmailDiscoveryService {
  constructor(private db: Db, private provider?: EmailProvider) {}

  private requireProvider() { if (!this.provider) throw new Error('No email discovery provider configured (Settings > Integrations). Awaiting API credentials.'); return this.provider }

  async discoverForCompany(companyId: number): Promise<{ added: number }> {
    const p = this.requireProvider()
    const c = this.db.get<Row>('SELECT * FROM companies WHERE id=?', companyId); if (!c?.website) throw new Error('Set the official website first.')
    const domain = new URL(c.website).hostname.replace(/^www\./, '')
    let added = 0
    for (const r of await p.domainSearch(domain)) {
      if (!EMAIL.test(r.email)) continue
      const name = [r.firstName, r.lastName].filter(Boolean).join(' ')
      const contact = name ? this.db.get<{ id: number }>('SELECT id FROM contacts WHERE company_id=? AND lower(full_name)=lower(?)', companyId, name) : undefined
      const res = this.db.run(`INSERT OR IGNORE INTO contact_emails(contact_id,company_id,email,origin,provider,verification,confidence,source_url,checked_at)
        VALUES (?,?,?,'provider',?,'valid_unverified',?,?,?)`, contact?.id ?? null, companyId, r.email.toLowerCase(), p.name, r.confidence ?? null, r.sources?.[0] ?? null, nowIso())
      added += res.changes
    }
    return { added }
  }

  async verify(emailId: number): Promise<EmailVerification> {
    const p = this.requireProvider(); const e = this.db.get<Row>('SELECT * FROM contact_emails WHERE id=?', emailId); if (!e) throw new Error('email not found')
    const v = await p.verify(e.email)
    this.db.run('UPDATE contact_emails SET verification=?, provider=?, checked_at=? WHERE id=?', v.result, p.name, nowIso(), emailId)
    return v.result
  }

  addManual(input: { email: string; contactId?: number | null; companyId?: number | null; sourceUrl?: string | null }) {
    const email = input.email.trim().toLowerCase(); if (!EMAIL.test(email)) throw new Error('invalid email address')
    return this.db.run(`INSERT INTO contact_emails(contact_id,company_id,email,origin,verification,source_url,checked_at) VALUES (?,?,?,'manual','unknown',?,?)
      ON CONFLICT(email) DO UPDATE SET contact_id=COALESCE(excluded.contact_id, contact_id)`, input.contactId ?? null, input.companyId ?? null, email, input.sourceUrl ?? null, nowIso()).lastId
  }

  /** Pattern guesses are only suggestions: stored as origin 'pattern_guess'/'unknown' and never usable for sending until verified. */
  suggestPatterns(contactId: number): string[] {
    const c = this.db.get<Row>(`SELECT c.full_name, co.website FROM contacts c JOIN companies co ON co.id=c.company_id WHERE c.id=?`, contactId)
    if (!c?.website) throw new Error('company website unknown'); const domain = new URL(c.website).hostname.replace(/^www\./, '')
    const [f, ...rest] = String(c.full_name).toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean); const l = rest.at(-1)
    if (!f || !l) return []
    const guesses = [`${f}.${l}@${domain}`, `${f}${l}@${domain}`, `${f[0]}${l}@${domain}`, `${f}@${domain}`]
    for (const g of guesses) this.db.run(`INSERT OR IGNORE INTO contact_emails(contact_id,company_id,email,origin,verification) SELECT ?,company_id,?,'pattern_guess','unknown' FROM contacts WHERE id=?`, contactId, g, contactId)
    return guesses
  }

  /** CSV of verified professional contacts. Cells that start with = + - @ are neutralised against spreadsheet formula injection. */
  exportVerifiedCsv(): string {
    const rows = this.db.all(`SELECT e.email, e.verification, e.origin, e.provider, e.confidence, e.checked_at, e.source_url, c.full_name, c.title, c.linkedin_url, c.relevance, co.name AS company
      FROM contact_emails e LEFT JOIN contacts c ON c.id=e.contact_id LEFT JOIN companies co ON co.id=COALESCE(c.company_id, e.company_id) WHERE e.verification='verified' ORDER BY co.name, c.full_name`)
    const head = ['company', 'name', 'title', 'relevance', 'linkedin_url', 'email', 'verification', 'origin', 'provider', 'confidence', 'checked_at', 'source_url']
    const cell = (v: unknown) => { let s = v === null || v === undefined ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    return [head.join(','), ...rows.map((r: Row) => [r.company, r.full_name, r.title, r.relevance, r.linkedin_url, r.email, r.verification, r.origin, r.provider, r.confidence, r.checked_at, r.source_url].map(cell).join(','))].join('\r\n') + '\r\n'
  }
}
