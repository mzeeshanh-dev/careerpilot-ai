import { fetchWithRetry, HttpError } from '../../net/http'
import { stripHtml } from '../../util'
import type { RawJob } from '../../jobs/types'
import type { SourceAdapter } from '../types'

/** Extract schema.org JobPosting objects (JSON-LD) from an employer page. */
export function parseJobPostings(html: string, pageUrl: string): RawJob[] {
  const out: RawJob[] = []
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown
    try { data = JSON.parse(m[1]) } catch { continue }
    const stack = Array.isArray(data) ? [...data] : [data]
    while (stack.length) {
      const n = stack.pop() as any
      if (!n || typeof n !== 'object') continue
      if (Array.isArray(n['@graph'])) stack.push(...n['@graph'])
      if (n['@type'] !== 'JobPosting' || !n.title) continue
      const loc = [].concat(n.jobLocation ?? []).map((l: any) => l?.address).filter(Boolean)[0] as any
      const city = loc?.addressLocality ?? null
      const remote = String(n.jobLocationType ?? '').toUpperCase() === 'TELECOMMUTE'
      const base = n.baseSalary?.value
      out.push({
        sourceJobId: n.identifier?.value ?? null, title: String(n.title), company: String(n.hiringOrganization?.name ?? ''),
        url: n.url ?? pageUrl, applicationUrl: n.url ?? pageUrl, description: n.description ? stripHtml(String(n.description)) : null,
        location: [city, loc?.addressCountry?.name ?? loc?.addressCountry].filter(Boolean).join(', ') || (remote ? 'Remote' : null),
        cities: city ? [String(city)] : null, workArrangement: remote ? 'remote' : null,
        employmentType: ({ FULL_TIME: 'full_time', PART_TIME: 'part_time', CONTRACTOR: 'contract', INTERN: 'internship' } as Record<string, string>)[String(n.employmentType)] ?? null,
        salary: base?.minValue || base?.maxValue ? { min: base.minValue ?? null, max: base.maxValue ?? null, currency: n.baseSalary?.currency ?? null, period: String(base.unitText ?? '').toLowerCase() || null } : null,
        postedDate: n.datePosted ?? null, dateSource: 'posting', deadline: n.validThrough ?? null,
        evidenceKind: 'employer_page'
      } as RawJob)
    }
  }
  return out
}

export const careerpage: SourceAdapter = {
  name: 'Employer career pages', kind: 'html_jsonld', access: 'open',
  note: 'Configured employer pages (Settings > Sources). Reads schema.org JobPosting data only, after a robots.txt check.',
  async search(q, ctx) {
    const urls = (ctx.config.urls as string[] | undefined) ?? []
    const out: RawJob[] = []
    for (const url of urls) {
      await ctx.robots.assertAllowed(url)
      const res = await fetchWithRetry(url, { headers: { Accept: 'text/html' } }, ctx.http)
      if (!res.ok) throw new HttpError(`HTTP ${res.status} for ${url}`, res.status, false)
      out.push(...parseJobPostings(await res.text(), url))
    }
    const needle = q.query.toLowerCase().split(/\s+/).filter(Boolean)
    return out.filter((j) => !needle.length || needle.some((n) => `${j.title} ${j.description ?? ''}`.toLowerCase().includes(n))).slice(0, ctx.limit)
  }
}
