import { getJson } from '../../net/http'
import { stripHtml } from '../../util'
import { eligibilityFromRegion, isSoftwareRole } from '../../jobs/facts'
import type { RawJob } from '../../jobs/types'
import type { SourceAdapter } from '../types'

// Remotive terms: link back to the listing and credit Remotive (both stored: url + source name). Their API is delayed 24h and
// asks for very few calls per day, so this adapter makes ONE call per run.
export function mapRemotive(j: any): RawJob | null {
  if (!j?.title || !j?.company_name) return null
  const region = String(j.candidate_required_location ?? '')
  return {
    sourceJobId: String(j.id), title: String(j.title), company: String(j.company_name), url: j.url ?? null, applicationUrl: j.url ?? null,
    description: j.description ? stripHtml(String(j.description)) : null, location: region || 'Remote', workArrangement: 'remote',
    employmentType: j.job_type ? String(j.job_type).replace('_', ' ') : null, postedDate: j.publication_date ?? null, dateSource: 'aggregator',
    skills: Array.isArray(j.tags) ? j.tags.map(String) : [], pakistanEligibility: eligibilityFromRegion(region), evidenceKind: 'aggregator_page'
  }
}
export const remotive: SourceAdapter = {
  name: 'Remotive', kind: 'aggregator_api', access: 'open',
  note: 'Free public API (remote jobs, delayed 24h). Credit: Remotive. Region text decides Pakistan eligibility (e.g. "USA Only" is rejected; "Worldwide" stays unverified).',
  async search(_q, ctx) {
    const base = (ctx.config.baseUrl as string) || 'https://remotive.com'
    const data = await getJson<{ jobs?: any[] }>(`${base}/api/remote-jobs?category=software-dev&limit=300`, ctx.http)
    return (data.jobs ?? []).map(mapRemotive).filter((j): j is RawJob => !!j && isSoftwareRole(j.title)).slice(0, ctx.limit)
  }
}
