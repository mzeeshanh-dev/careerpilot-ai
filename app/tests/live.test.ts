// Live checks against real services. Skipped unless CP_LIVE=1 (never part of the normal suite).
import { describe, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBackend } from '../src/backend/app'
import { fakeBox } from './helpers'

const realPrivate = path.resolve(__dirname, '..', '..', 'private')   // read-only: only imported into a temp DB
async function boot() {
  const dir = process.env.CP_LIVE_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cp-live-')); fs.mkdirSync(dir, { recursive: true })
  return createBackend({ dataDir: path.join(dir, 'data'), privateDir: realPrivate, templatesRoot: dir, box: fakeBox() })
}
const log = (...a: unknown[]) => fs.appendFileSync(process.env.CP_LIVE_LOG ?? 'live.out', a.join(' ') + '\n')

describe.skipIf(!process.env.CP_LIVE)('live', () => {
  it('discovery from every open source, with the real profile', async () => {
    const b = await boot(); const t0 = Date.now()
    log('PROFILE', JSON.stringify({ name: !!b.profile.get().profile.name, skills: b.profile.get().profile.primarySkills.length, titles: b.profile.get().profile.targetTitles.length }))
    b.profile.save({ ...b.profile.get().profile, yearsExperience: 2 }, true)   // test-only value in a temp DB
    const r = await b.discovery.run('manual')
    log('RUN secs', Math.round((Date.now() - t0) / 1000), JSON.stringify(r.sources), 'created', r.created)
    const q = (sql: string) => b.db.all<any>(sql)
    log('BY SOURCE', JSON.stringify(q(`SELECT s.name, COUNT(*) n FROM jobs j JOIN sources s ON s.id=j.source_id GROUP BY 1`)))
    const list = b.jobs.list({ postedWithinDays: 7, scope: 'pakistan', hideIneligible: true, openOnly: true, sort: 'score', limit: 500 })
    log('DEFAULT VIEW (7d, Pakistan, open, not rejected):', list.length, 'last24h:', b.jobs.list({ postedWithinDays: 1, scope: 'pakistan', hideIneligible: true, openOnly: true, limit: 500 }).length)
    log('RANKED', q(`SELECT COUNT(*) n FROM job_rankings`)[0].n, 'VERDICTS', JSON.stringify(q(`SELECT location_verdict v, COUNT(*) n FROM job_rankings WHERE is_current=1 GROUP BY 1`)))
    for (const x of list.slice(0, 15)) log(' -', x.source_name, '|', x.title, '|', x.company_name, '|', x.location, '|', String(x.posted_date).slice(0, 10), '|', x.score ?? '-', x.location_verdict ?? '')
    b.close()
  }, 1500000)

  it('company LinkedIn page and recruiter candidates via free web search', async () => {
    const b = await boot(); const j = b.jobs.upsert({ title: 'Backend Developer', company: 'Arbisoft', location: 'Lahore, Pakistan' }, null)
    const co = b.db.get<any>('SELECT company_id FROM jobs WHERE id=?', j.id).company_id
    const li = await b.company().suggestLinkedIn(co); log('LINKEDIN PAGE CANDIDATES', JSON.stringify(li.map((h) => h.url)))
    const web = await b.company().suggestWebsite(co); log('WEBSITE CANDIDATES', JSON.stringify(web.slice(0, 3).map((h: any) => h.url)))
    const d = await b.contacts().discover(co, j.id); const cs = b.contacts().list(co)
    log('RECRUITER DISCOVERY', JSON.stringify(d), 'contacts', cs.length)
    for (const c of cs.slice(0, 8)) log(' -', c.full_name, '|', c.title, '|', c.relevance, '|', c.linkedin_url)
    b.close()
  }, 900000)
})
