import { getJson } from '../../net/http'
import { stripHtml } from '../../util'
import { isSoftwareRole } from '../../jobs/facts'
import type { RawJob } from '../../jobs/types'
import type { SourceAdapter } from '../types'

const asDate = (s: unknown): string | null => {
  if (typeof s === 'number') return new Date(s * (s < 1e12 ? 1000 : 1)).toISOString()
  if (typeof s === 'string') { const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d.toISOString() }
  return null
}
export function mapHimalayas(j: any): RawJob | null {
  if (!j?.title || !j?.companyName) return null
  const restr: string[] = Array.isArray(j.locationRestrictions) ? j.locationRestrictions.map(String) : []
  const pk = restr.some((r) => /pakistan/i.test(r))
  return {
    sourceJobId: j.guid ? String(j.guid) : null, title: String(j.title), company: String(j.companyName), url: j.applicationLink ?? j.guid ?? null, applicationUrl: j.applicationLink ?? null,
    description: j.description ? stripHtml(String(j.description)) : j.excerpt ?? null, location: restr.length === 0 ? 'Worldwide (remote)' : restr.length <= 4 ? restr.join(', ') : `Remote: ${restr.length} countries${pk ? ' incl. Pakistan' : ''}`, workArrangement: 'remote',
    employmentType: j.employmentType ? String(j.employmentType) : null, seniority: Array.isArray(j.seniority) ? j.seniority.join(', ') : null,
    salary: j.minSalary || j.maxSalary ? { min: j.minSalary ?? null, max: j.maxSalary ?? null, currency: j.currency ?? null, period: j.salaryPeriod ?? null } : null,
    postedDate: asDate(j.pubDate), dateSource: 'aggregator', closedAt: null,
    pakistanEligibility: pk ? 'allowed' : restr.length ? 'not_allowed' : null,   // an explicit country list without Pakistan excludes Pakistan; an empty list stays unknown
    evidenceKind: 'aggregator_page', raw: { expires: asDate(j.expiryDate) }
  }
}
export const himalayas: SourceAdapter = {
  name: 'Himalayas', kind: 'aggregator_api', access: 'open',
  note: 'Free public API (remote jobs open to Pakistan, newest first). A listed country list including Pakistan is eligibility evidence; no restriction listed stays unverified.',
  async search(_q, ctx) {
    const base = (ctx.config.baseUrl as string) || 'https://himalayas.app'
    const out: RawJob[] = []
    for (let page = 0; page < 8; page++) {   // newest first; 20 per page
      await ctx.robots.assertAllowed(`${base}/jobs/api/search`)
      const d: { jobs?: any[]; totalCount?: number } = await getJson(`${base}/jobs/api/search?country=Pakistan&sort=recent&page=${page + 1}`, ctx.http)
      for (const j of d.jobs ?? []) { const m = mapHimalayas(j); if (m && isSoftwareRole(m.title)) out.push(m) }
      if (!(d.jobs ?? []).length || out.length >= ctx.limit) break
    }
    return out.slice(0, ctx.limit)
  }
}
