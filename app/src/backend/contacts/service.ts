import { Db, nowIso, type Row } from '../db/database'
import type { ContactRelevance } from '../../shared/domain'
import type { SearchProvider, SearchHit } from '../company/service'

const LINKEDIN_PROFILE = /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/[A-Za-z0-9_%.-]+\/?$/
export const normalizeLinkedIn = (u: string) => u.split('?')[0].split('#')[0].replace(/\/$/, '')

const HR = /(recruiter|talent acquisition|talent partner|\bhr\b|human resources|people (operations|partner)|hiring)/i
const TECH = /(engineering manager|head of engineering|vp (of )?engineering|\bcto\b|chief technology|tech(nical)? lead|team lead|principal engineer|software architect|director of engineering)/i
export const ROLE_QUERIES = ['recruiter', 'talent acquisition', 'HR manager', 'engineering manager', 'head of engineering', 'CTO', 'technical lead']

/** LinkedIn search-result titles look like "Name - Title - Company | LinkedIn". */
export function parseLinkedInHit(h: SearchHit, company: string): { name: string; title: string | null; company: string | null } | null {
  if (!LINKEDIN_PROFILE.test(normalizeLinkedIn(h.url))) return null
  const t = h.title.replace(/\s*\|\s*LinkedIn.*$/i, '').trim(); const parts = t.split(/\s[-–—]\s/).map((p) => p.trim()).filter(Boolean)
  if (parts.length < 2) return null
  const mentionsCompany = `${h.title} ${h.snippet}`.toLowerCase().includes(company.toLowerCase())
  if (!mentionsCompany) return null     // a name match without the company is not evidence
  return { name: parts[0], title: parts[1] ?? null, company: parts[2] ?? null }
}
/** Search results can never confirm a person is THE recruiter for a job: the best they reach is a role-based guess. */
export function classify(title: string | null, snippetAndTitle: string, companyName: string): ContactRelevance {
  const text = title ?? ''
  const worksThere = new RegExp(`(\\bat\\b|[-–—|]|·)\\s*${companyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(snippetAndTitle)
  if (worksThere && TECH.test(text)) return 'senior_technical'
  if (worksThere && HR.test(text)) return 'company_hr'
  return 'possible'
}

export class ContactsService {
  constructor(private db: Db, private search?: SearchProvider) {}

  async discover(companyId: number, jobId: number | null): Promise<{ added: number; queries: number }> {
    if (!this.search) throw new Error('No search provider configured (Settings > Integrations). Add contacts manually with their public LinkedIn URL instead.')
    const c = this.db.get<Row>('SELECT * FROM companies WHERE id=?', companyId); if (!c) throw new Error('company not found')
    let added = 0
    if (this.search.people) {   // one focused web research pass (free, via Claude Code login)
      for (const h of await this.search.people(c.name)) {
        if (this.db.get('SELECT 1 FROM contacts WHERE company_id=? AND linkedin_url=?', companyId, h.linkedinUrl)) continue
        const text = `${h.title ?? ''} ${h.evidence}`
        const mentions = text.toLowerCase().includes(c.name.toLowerCase())
        const relevance: ContactRelevance = mentions && TECH.test(text) ? 'senior_technical' : mentions && HR.test(text) ? 'company_hr' : 'possible'
        this.db.run(`INSERT INTO contacts(company_id,job_id,full_name,title,linkedin_url,relevance,relationship,evidence_url,evidence_note,origin,verified_at)
                     VALUES (?,?,?,?,?,?,?,?,?,'discovered',NULL)`, companyId, jobId, h.name, h.title, h.linkedinUrl, relevance,
          'Found by web search; employer and role are NOT verified. Open the profile and confirm before use.', h.linkedinUrl, `Web search evidence: ${h.evidence}`)
        added++
      }
      return { added, queries: 1 }
    }
    for (const role of ROLE_QUERIES) {
      const hits = await this.search.search(`site:linkedin.com/in "${c.name}" ${role}`)
      for (const h of hits) {
        const p = parseLinkedInHit(h, c.name); if (!p) continue
        const url = normalizeLinkedIn(h.url)
        if (this.db.get('SELECT 1 FROM contacts WHERE company_id=? AND linkedin_url=?', companyId, url)) continue
        const relevance = classify(p.title, `${h.title} ${h.snippet}`, c.name)
        this.db.run(`INSERT INTO contacts(company_id,job_id,full_name,title,linkedin_url,relevance,relationship,evidence_url,evidence_note,origin,verified_at)
                     VALUES (?,?,?,?,?,?,?,?,?,'discovered',NULL)`, companyId, jobId, p.name, p.title, url, relevance,
          relevance === 'possible' ? 'Appears in a public search result; role/employer needs verification' : 'Public search result states this role at the company; not confirmed as responsible for this vacancy',
          h.url, `Search: "${role}". Snippet: ${h.snippet.slice(0, 200)}`)
        added++
      }
    }
    return { added, queries: ROLE_QUERIES.length }
  }

  addManual(input: { companyId: number; jobId?: number | null; fullName: string; title?: string | null; department?: string | null; linkedinUrl?: string | null; relevance?: ContactRelevance; evidenceUrl?: string | null; note?: string | null }) {
    if (!input.fullName.trim()) throw new Error('name is required')
    let url: string | null = null
    if (input.linkedinUrl) { url = normalizeLinkedIn(input.linkedinUrl); if (!LINKEDIN_PROFILE.test(url)) throw new Error('not a valid public LinkedIn profile URL (expected https://www.linkedin.com/in/...)') }
    const r = this.db.run(`INSERT INTO contacts(company_id,job_id,full_name,title,department,linkedin_url,relevance,evidence_url,evidence_note,origin,verified_at)
      VALUES (?,?,?,?,?,?,?,?,?,'manual',?)`, input.companyId, input.jobId ?? null, input.fullName.trim(), input.title ?? null, input.department ?? null, url,
      input.relevance ?? 'possible', input.evidenceUrl ?? null, input.note ?? null, nowIso())
    return r.lastId
  }

  /** Only the user can mark a contact as a confirmed poster/recruiter, by supplying evidence. */
  confirm(contactId: number, relevance: ContactRelevance, evidenceUrl: string | null, note: string) {
    if ((relevance === 'confirmed_job_poster' || relevance === 'confirmed_recruiter') && !evidenceUrl && !note.trim()) throw new Error('confirming a recruiter requires evidence (a URL or a note)')
    this.db.run('UPDATE contacts SET relevance=?, evidence_url=COALESCE(?,evidence_url), evidence_note=?, verified_at=? WHERE id=?', relevance, evidenceUrl, note, nowIso(), contactId)
  }

  list(companyId?: number) {
    return this.db.all(`SELECT c.*, co.name AS company_name, (SELECT COUNT(*) FROM contact_emails e WHERE e.contact_id=c.id) AS email_count FROM contacts c LEFT JOIN companies co ON co.id=c.company_id
      ${companyId ? 'WHERE c.company_id=?' : ''} ORDER BY CASE c.relevance WHEN 'confirmed_job_poster' THEN 0 WHEN 'confirmed_recruiter' THEN 1 WHEN 'company_hr' THEN 2 WHEN 'senior_technical' THEN 3 ELSE 4 END, c.id DESC`, ...(companyId ? [companyId] : []))
  }
}
