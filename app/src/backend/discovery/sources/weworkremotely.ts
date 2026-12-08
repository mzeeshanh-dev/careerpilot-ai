import { fetchWithRetry, HttpError } from '../../net/http'
import { stripHtml } from '../../util'
import type { RawJob } from '../../jobs/types'
import { eligibilityFromRegion, isSoftwareRole } from '../../jobs/facts'
import type { SourceAdapter } from '../types'

const FEEDS = ['remote-back-end-programming-jobs', 'remote-full-stack-programming-jobs']
const tag = (item: string, name: string) => {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(item)
  return m ? m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '').trim() : null
}
export function parseWwrFeed(xml: string): RawJob[] {
  const out: RawJob[] = []
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const item = m[1]; const full = tag(item, 'title') ?? ''
    const idx = full.indexOf(':')
    const company = idx > 0 ? full.slice(0, idx).trim() : ''; const title = idx > 0 ? full.slice(idx + 1).trim() : full
    if (!title || !company) continue
    const date = tag(item, 'pubDate'); const d = date ? new Date(date) : null
    out.push({
      sourceJobId: tag(item, 'guid'), title, company, url: tag(item, 'link'),
      description: tag(item, 'description') ? stripHtml(tag(item, 'description')!) : null,
      location: tag(item, 'region') ?? 'Remote', workArrangement: 'remote', pakistanEligibility: eligibilityFromRegion(tag(item, 'region')), evidenceKind: 'aggregator_page',
      postedDate: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null, dateSource: 'aggregator'
    })
  }
  return out
}
export const weworkremotely: SourceAdapter = {
  name: 'We Work Remotely', kind: 'rss', access: 'open',
  note: 'Public RSS feeds (back-end and full-stack). Region text is not Pakistan-eligibility evidence.',
  async search(q, ctx) {
    const base = (ctx.config.baseUrl as string) || 'https://weworkremotely.com'
    const all: RawJob[] = []
    for (const feed of FEEDS) {
      const url = `${base}/categories/${feed}.rss`
      await ctx.robots.assertAllowed(url)
      const res = await fetchWithRetry(url, { headers: { Accept: 'application/rss+xml' } }, ctx.http)
      if (!res.ok) throw new HttpError(`HTTP ${res.status}`, res.status, false)
      all.push(...parseWwrFeed(await res.text()))
    }
    const needle = q.query.toLowerCase().split(/\s+/).filter(Boolean)
    // Titles only (descriptions mention "software" everywhere), and only software roles.
    return all.filter((j) => isSoftwareRole(j.title) && (!needle.length || needle.some((n) => j.title.toLowerCase().includes(n)))).slice(0, ctx.limit)
  }
}
