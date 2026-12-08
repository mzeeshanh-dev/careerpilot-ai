import { getJson } from '../../net/http'
import { stripHtml } from '../../util'
import type { RawJob } from '../../jobs/types'
import type { SourceAdapter } from '../types'

const BASE = 'https://freehire.me'
const arrangement = (m: unknown) => (m === 'remote' || m === 'hybrid' || m === 'onsite' ? m : null)

export function mapFreeHire(job: any, base = BASE): RawJob {
  const e = job.enrichment ?? {}
  const slug = job.public_slug as string | undefined
  const salary = e.salary_min != null || e.salary_max != null
    ? { min: e.salary_min ?? null, max: e.salary_max ?? null, currency: e.salary_currency ?? null, period: e.salary_period ?? null } : null
  return {
    sourceJobId: slug ?? null,
    title: String(job.title ?? '').trim(),
    company: String(job.company ?? '').trim(),
    // Jobs indexed from another board have an empty `url`; fall back to FreeHire's own page and say so via evidence kind.
    url: job.url || (slug ? `${base}/jobs/${slug}` : null),
    applicationUrl: job.apply_url || null,
    description: job.description ? stripHtml(String(job.description)) : null,
    location: job.location ?? null,
    cities: Array.isArray(job.cities) && job.cities.length ? job.cities : null,
    // `countries` lists every country a posting may reach (often 40+ for a job located elsewhere), so only a short list means "in Pakistan".
    country: Array.isArray(job.countries) && job.countries.includes('pk') && job.countries.length <= 2 ? 'Pakistan' : null,
    workArrangement: arrangement(job.work_mode),
    employmentType: e.employment_type ?? null,
    seniority: e.seniority ?? null,
    salary,
    postedDate: job.posted_at ?? null,
    dateSource: 'aggregator',
    skills: Array.isArray(job.skills) ? job.skills : [],
    closedAt: job.closed_at ?? null,
    evidenceKind: 'aggregator_page',        // never employer verification
    raw: { source_board: job.source, last_seen_at: job.last_seen_at }
  }
}

export const freehire: SourceAdapter = {
  name: 'FreeHire', kind: 'aggregator_api', access: 'open',
  note: 'Public JSON API of the freehire.me aggregator. Results are aggregator-verified only.',
  async search(q, ctx) {
    const base = (ctx.config.baseUrl as string) || BASE
    const params = new URLSearchParams({ limit: String(ctx.limit), offset: '0', description_format: 'text', countries: 'pk' })
    if (q.query) params.set('q', q.query)
    if (q.location.toLowerCase() === 'remote') { params.set('work_mode', 'remote'); params.delete('countries') }
    else if (q.location) params.set('cities', q.location)
    await ctx.robots.assertAllowed(`${base}/api/v1/agent/jobs/search`)
    const env = await getJson<{ data?: any[] }>(`${base}/api/v1/agent/jobs/search?${params}`, ctx.http)
    return (env.data ?? []).filter((j) => j && j.title).map((j) => mapFreeHire(j, base))
  }
}
