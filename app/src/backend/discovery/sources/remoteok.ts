import { getJson } from '../../net/http'
import { stripHtml } from '../../util'
import type { SourceAdapter } from '../types'

// RemoteOK terms: link back to the listing (we store its URL) and credit the source.
export const remoteok: SourceAdapter = {
  name: 'Remote OK', kind: 'aggregator_api', access: 'open',
  note: 'Public API. Remote only; worldwide listings do NOT prove Pakistan eligibility, so eligibility stays unknown.',
  async search(q, ctx) {
    const base = (ctx.config.baseUrl as string) || 'https://remoteok.com'
    await ctx.robots.assertAllowed(`${base}/api`)
    const data = await getJson<any[]>(`${base}/api`, ctx.http)
    const needle = q.query.toLowerCase().split(/\s+/).filter(Boolean)
    return data
      .filter((j) => j && j.position && j.company)
      .filter((j) => !needle.length || needle.every((n) => `${j.position} ${(j.tags ?? []).join(' ')}`.toLowerCase().includes(n)))
      .slice(0, ctx.limit)
      .map((j) => ({
        sourceJobId: String(j.id ?? j.slug ?? ''), title: String(j.position), company: String(j.company),
        url: j.url ?? null, applicationUrl: j.apply_url ?? j.url ?? null,
        description: j.description ? stripHtml(String(j.description)) : null,
        location: j.location || 'Remote', workArrangement: 'remote' as const, postedDate: j.date ?? null, dateSource: 'aggregator' as const,
        salary: j.salary_min ? { min: j.salary_min, max: j.salary_max ?? null, currency: 'USD', period: 'year' } : null,
        skills: (j.tags ?? []).map(String), evidenceKind: 'aggregator_page' as const
      }))
  }
}
