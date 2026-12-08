import { describe, expect, it } from 'vitest'
import { Db } from '../src/backend/db/database'
import { DiscoveryService } from '../src/backend/discovery/service'
import { freehire, mapFreeHire } from '../src/backend/discovery/sources/freehire'
import { parseWwrFeed } from '../src/backend/discovery/sources/weworkremotely'
import { parseJobPostings } from '../src/backend/discovery/sources/careerpage'
import { fetchWithRetry, HttpError, parseRobots, robotsAllows, RobotsGate } from '../src/backend/net/http'
import { ProfileRepo, parseProfileMarkdown } from '../src/backend/profile'

const res = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers })
const fh = (over = {}) => ({ public_slug: 'node-dev-acme-1', title: 'Node.js Developer', company: 'Acme', location: 'Islamabad, Pakistan', cities: ['Islamabad'], countries: ['pk'],
  description: '<p>Build APIs with Node.js and Express. Office-based.</p>', posted_at: '2026-12-01T10:00:00Z', url: '', work_mode: 'onsite', skills: ['nodejs', 'express'],
  enrichment: { employment_type: 'full_time', seniority: 'mid' }, closed_at: null, ...over })

function router(routes: Record<string, (url: string) => Response>) {
  return async (url: string) => {
    for (const [k, f] of Object.entries(routes)) if (url.includes(k)) return f(url)
    return res('not found', 404)
  }
}
const fast = { sleep: async () => {}, baseDelayMs: 1 }

describe('http', () => {
  it('retries 5xx and 429 with a bound, then surfaces a retryable error', async () => {
    let n = 0
    const f = async () => { n++; return res('x', 503) }
    await expect(fetchWithRetry('https://x.test/a', {}, { fetchImpl: f, retries: 2, ...fast })).rejects.toBeInstanceOf(HttpError)
    expect(n).toBe(3)
    let m = 0
    const ok = await fetchWithRetry('https://x.test/a', {}, { fetchImpl: async () => (++m < 2 ? res('x', 429, { 'retry-after': '0' }) : res('ok')), retries: 2, ...fast })
    expect(await ok.text()).toBe('ok')
  })
  it('parses robots.txt with longest-match precedence', () => {
    const rules = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/open\n')
    expect(robotsAllows(rules, '/private/x')).toBe(false); expect(robotsAllows(rules, '/private/open/1')).toBe(true); expect(robotsAllows(rules, '/jobs')).toBe(true)
  })
  it('blocks when robots.txt is unreachable or disallows', async () => {
    const down = new RobotsGate({ fetchImpl: async () => res('boom', 500), retries: 0, ...fast })
    await expect(down.assertAllowed('https://a.test/jobs')).rejects.toThrow(/could not be confirmed/)
    const dis = new RobotsGate({ fetchImpl: async () => res('User-agent: *\nDisallow: /'), ...fast })
    await expect(dis.assertAllowed('https://b.test/jobs')).rejects.toThrow(/disallowed/)
    const none = new RobotsGate({ fetchImpl: async () => res('', 404), ...fast })
    await expect(none.assertAllowed('https://c.test/jobs')).resolves.toBeUndefined()
  })
})

describe('adapters', () => {
  it('maps FreeHire jobs without inventing facts', () => {
    const j = mapFreeHire(fh({ work_mode: null, enrichment: {} }))
    expect(j.workArrangement).toBeNull(); expect(j.pakistanEligibility).toBeUndefined(); expect(j.url).toBe('https://freehire.me/jobs/node-dev-acme-1')
    expect(j.evidenceKind).toBe('aggregator_page'); expect(j.salary).toBeNull(); expect(j.description).toContain('Build APIs')
  })
  it('parses WWR RSS and JSON-LD JobPosting', () => {
    const rss = `<rss><channel><item><title>Acme: Backend Engineer</title><region>Worldwide</region><link>https://wwr/x</link><guid>g1</guid><pubDate>Mon, 01 Dec 2026 10:00:00 +0000</pubDate><description><![CDATA[<p>Node.js role</p>]]></description></item></channel></rss>`
    const jobs = parseWwrFeed(rss); expect(jobs).toHaveLength(1); expect(jobs[0]).toMatchObject({ company: 'Acme', title: 'Backend Engineer', workArrangement: 'remote', postedDate: '2026-12-01T10:00:00.000Z' })
    const html = `<script type="application/ld+json">{"@type":"JobPosting","title":"NestJS Dev","hiringOrganization":{"name":"Beta"},"jobLocation":{"address":{"addressLocality":"Lahore","addressCountry":"PK"}},"datePosted":"2026-11-20","employmentType":"FULL_TIME","url":"https://beta.test/j/1"}</script>`
    const p = parseJobPostings(html, 'https://beta.test/careers'); expect(p[0]).toMatchObject({ title: 'NestJS Dev', company: 'Beta', cities: ['Lahore'], evidenceKind: 'employer_page', employmentType: 'full_time' })
  })
})

describe('discovery service', () => {
  function setup(fetchImpl: any) {
    const db = new Db(':memory:'); db.migrate()
    new ProfileRepo(db).save({ ...parseProfileMarkdown('- **Primary:** Node.js, Express.js\nTarget titles: Node.js Developer.'), yearsExperience: 2 }, true)
    const notes: string[] = []
    const svc = new DiscoveryService({ db, http: { fetchImpl, retries: 0, ...fast }, limit: 10, sleep: async () => {}, notify: (t, b) => notes.push(`${t}: ${b}`) })
    svc.seed()
    // Narrow to one query so the run is small.
    db.run('DELETE FROM search_queries WHERE NOT (query=? AND location=?)', 'Node.js Developer', '')
    db.run(`UPDATE sources SET enabled=0 WHERE name NOT IN ('FreeHire','We Work Remotely')`)
    return { db, svc, notes }
  }
  it('discovers, dedupes across runs, ranks from stored facts and records history', async () => {
    const f = router({ 'robots.txt': () => res('', 404), 'freehire.me/api': () => res(JSON.stringify({ data: [fh(), fh({ public_slug: 's2', title: 'Other Dev', company: 'Beta' })] })), 'weworkremotely.com': () => res('<rss/>') })
    const { db, svc } = setup(f)
    const r1 = await svc.run('manual')
    expect(r1.status).toBe('ok'); expect(r1.created).toBe(2)
    const r2 = await svc.run('schedule')
    expect(r2.created).toBe(0)
    expect(db.get<any>('SELECT COUNT(*) AS n FROM jobs')!.n).toBe(2)
    expect(db.get<any>('SELECT COUNT(*) AS n FROM discovery_runs')!.n).toBe(2)
    const ranked = db.get<any>(`SELECT * FROM job_rankings r JOIN jobs j ON j.id=r.job_id WHERE j.title='Node.js Developer'`)!
    expect(ranked.scorer).toBe('heuristic'); expect(ranked.provisional).toBe(1); expect(ranked.verification_confidence).toBe('aggregator-only')
    expect(ranked.location_verdict).toBe('UNVERIFIED')   // hours never stated -> never PASS
  })
  it('a failing source does not crash the run; failure is reported per source', async () => {
    const f = router({ 'robots.txt': () => res('', 404), 'freehire.me/api': () => res('oops', 500), 'weworkremotely.com': () => res('<rss><channel><item><title>Acme: Node.js Backend Engineer</title><link>https://w/1</link><description>Node.js</description></item></channel></rss>') })
    const { db, svc } = setup(f)
    const r = await svc.run('manual')
    expect(r.status).toBe('partial')
    expect(r.sources.find((s) => s.name === 'FreeHire')).toMatchObject({ status: 'failed' })
    expect(r.sources.find((s) => s.name === 'We Work Remotely')).toMatchObject({ status: 'ok', found: 1 })
    expect(db.get<any>(`SELECT runs_failed, last_error FROM sources WHERE name='FreeHire'`)).toMatchObject({ runs_failed: 1 })
  })
  it('respects robots.txt: a blocked source is reported and no data request is made', async () => {
    const calls: string[] = []
    const f = async (url: string) => { calls.push(url); return url.endsWith('/robots.txt') ? res('User-agent: *\nDisallow: /') : res('{}') }
    const { svc } = setup(f)
    const r = await svc.run('manual')
    expect(r.status).toBe('failed'); expect(calls.every((u) => u.endsWith('/robots.txt'))).toBe(true)
  })
  it('malformed listings are skipped, and restricted sources are never called', async () => {
    const f = router({ 'robots.txt': () => res('', 404), 'freehire.me/api': () => res(JSON.stringify({ data: [{ public_slug: 'x' }, fh()] })), 'weworkremotely.com': () => res('<rss/>') })
    const { db, svc } = setup(f)
    const r = await svc.run('manual'); expect(r.created).toBe(1)
    expect(db.all(`SELECT source_name,status FROM discovery_run_sources WHERE status='skipped'`).length).toBeGreaterThanOrEqual(4)
    expect(db.get<any>(`SELECT access FROM sources WHERE name='Rozee.pk'`).access).toBe('blocked')
  })
  it('refuses overlapping runs', async () => {
    const f = router({ 'robots.txt': () => res('', 404), 'freehire.me/api': () => res('{"data":[]}'), 'weworkremotely.com': () => res('<rss/>') })
    const { svc } = setup(f); const a = svc.run('manual')
    await expect(svc.run('manual')).rejects.toThrow(/in progress/); await a
  })
})
