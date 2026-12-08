import { claudeWebText, todayIso } from '../../ai/claude-web'
import { parseJsonLoose } from '../../ai/tasks'
import { isSoftwareRole } from '../../jobs/facts'
import type { RawJob } from '../../jobs/types'
import type { SourceAdapter } from '../types'

/** Pakistan-local postings (LinkedIn Jobs, Rozee, company career pages...) found through a normal web search.
 *  Nothing is scraped from those sites. Results are search-engine answers: URL + title only, dated by the result, never verified. */
export function parseWebJobs(text: string, today = new Date()): RawJob[] {
  let arr: unknown; try { arr = parseJsonLoose(text) } catch { return [] }
  if (!Array.isArray(arr)) return []
  const out: RawJob[] = []
  for (const r of arr as any[]) {
    if (!r || typeof r.title !== 'string' || typeof r.company !== 'string' || typeof r.url !== 'string' || !/^https?:\/\//i.test(r.url)) continue
    if (!isSoftwareRole(r.title) || r.url_kind !== 'posting' || /multiple|various|confidential|not (shown|named|stated|specified)|unknown|n\/a|undisclosed/i.test(r.company) || /\bjobs?\b.*\b(in|listings?)\b|\(\s*listing/i.test(r.title)) continue   // only single postings with a named employer
    const d = typeof r.posted === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.posted) ? new Date(r.posted.slice(0, 10)) : null
    const age = d && !Number.isNaN(d.getTime()) ? (today.getTime() - d.getTime()) / 86400000 : null
    // A listing page names several roles: it must not become the job's own URL (jobs with the same URL are treated as one job).
    const single = r.url_kind === 'posting'
    out.push({ title: r.title.trim().slice(0, 200), company: r.company.trim().slice(0, 200), url: single ? r.url : null, applicationUrl: r.url,
      location: typeof r.location === 'string' ? r.location.slice(0, 120) : null, country: 'Pakistan', evidenceKind: 'unclassified_page',
      postedDate: age !== null && age >= -1 && age <= 60 ? r.posted.slice(0, 10) : null, dateSource: age !== null ? 'search_result' : null,
      raw: { found_on: typeof r.source_site === 'string' ? r.source_site.slice(0, 80) : null } })
  }
  return out
}

export const claudeweb: SourceAdapter = {
  name: 'Web search (Claude)', kind: 'web_search', access: 'open',
  note: 'Pakistan jobs found by a web search through your Claude Code login (covers LinkedIn, Rozee and employer pages without scraping them). Titles and links only: open the posting to verify.',
  async search(q, ctx) {
    const run = (ctx.config.runner as ((p: string) => Promise<string>) | undefined) ?? ((p: string) => claudeWebText(p))
    const where = q.location ? `${q.location}, Pakistan` : 'Pakistan'
    const text = await run(`Today is ${todayIso()}. Use web search to find CURRENT job openings for "${q.query}" in ${where} that were posted within the last 7 days and are still open. ` +
      'Look at LinkedIn Jobs, Rozee.pk, Indeed, Mustakbil and company career pages. ' +
      'Search results are often job-board listing pages that name several roles: include the roles the results actually show. ' +
      'Reply with ONLY a JSON array (max 15) of {"title","company","location","url","url_kind","posted","source_site"}. "url" is the exact result URL; "url_kind" is "posting" if that URL is one single job ad, otherwise "listing"; ' +
      '"posted" is an ISO date YYYY-MM-DD only when the results show a date for that specific role, else null. Never invent a role, company or date. Return [] if you find none.')
    return parseWebJobs(text).slice(0, ctx.limit)
  }
}
