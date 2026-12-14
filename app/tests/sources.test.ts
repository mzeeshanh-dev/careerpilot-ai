import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBackend } from '../src/backend/app'
import { buildApi, dispatch } from '../src/backend/api'
import { eligibilityFromRegion, isSoftwareRole } from '../src/backend/jobs/facts'
import { mapHimalayas } from '../src/backend/discovery/sources/himalayas'
import { mapRemotive } from '../src/backend/discovery/sources/remotive'
import { parseWebJobs } from '../src/backend/discovery/sources/claudeweb'
import { parseWwrFeed } from '../src/backend/discovery/sources/weworkremotely'
import { ClaudeWebSearch } from '../src/backend/ai/claude-web'
import { fakeBox } from './helpers'

describe('eligibility and relevance gates', () => {
  it('region text: other regions reject, worldwide stays unknown, Pakistan allows', () => {
    expect(eligibilityFromRegion('USA Only')).toBe('not_allowed'); expect(eligibilityFromRegion('Europe')).toBe('not_allowed'); expect(eligibilityFromRegion('Canada, United States')).toBe('not_allowed')
    expect(eligibilityFromRegion('Anywhere in the World')).toBeNull(); expect(eligibilityFromRegion('Worldwide')).toBeNull(); expect(eligibilityFromRegion('')).toBeNull()
    expect(eligibilityFromRegion('Pakistan, India')).toBe('allowed')
  })
  it('title gate keeps software roles and drops the rest', () => {
    for (const t of ['Senior Backend Developer', 'Full Stack Engineer (Node.js)', 'Applied AI Engineer', 'MERN Stack Developer', 'DevOps Engineer']) expect(isSoftwareRole(t), t).toBe(true)
    for (const t of ['Cattle Drive Analyst', 'Senior Accountant', 'Senior Sales Engineer - Majors', 'HR Systems and Benefits Analyst', 'Customer Support Specialist', 'Marketing Manager']) expect(isSoftwareRole(t), t).toBe(false)
  })
  it('We Work Remotely region sets eligibility', () => {
    const xml = `<rss><channel><item><title>Acme: Backend Developer</title><link>https://x/1</link><region>USA Only</region><pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate><description>x</description></item></channel></rss>`
    expect(parseWwrFeed(xml)[0].pakistanEligibility).toBe('not_allowed')
  })
})

describe('free source mappers', () => {
  it('Himalayas: country list without Pakistan rejects, with Pakistan allows, empty stays unknown', () => {
    const base = { title: 'Backend Engineer', companyName: 'A', pubDate: 1796720000, applicationLink: 'https://a/apply', guid: 'g' }
    expect(mapHimalayas({ ...base, locationRestrictions: ['United States'] })!.pakistanEligibility).toBe('not_allowed')
    expect(mapHimalayas({ ...base, locationRestrictions: ['Pakistan'] })!.pakistanEligibility).toBe('allowed')
    expect(mapHimalayas({ ...base, locationRestrictions: [] })!.pakistanEligibility).toBeNull(); expect(mapHimalayas({ ...base })!.postedDate).toMatch(/^20/)
  })
  it('Remotive maps region and credits the listing URL', () => {
    const j = mapRemotive({ id: 1, title: 'Node Dev', company_name: 'B', url: 'https://remotive.com/x', candidate_required_location: 'Europe', publication_date: '2026-12-07T10:00:00', tags: ['node'] })!
    expect(j.pakistanEligibility).toBe('not_allowed'); expect(j.url).toBe('https://remotive.com/x')
  })
  it('web-search jobs: only valid http links, software titles, real dates; no invented fields', () => {
    const reply = '```json\n' + JSON.stringify([
      { title: 'Backend Developer', company: 'Acme', location: 'Islamabad', url: 'https://www.linkedin.com/jobs/view/1', url_kind: 'posting', posted: '2026-12-06', source_site: 'LinkedIn' },
      { title: 'Backend Developer', company: 'NoUrl', url: 'javascript:alert(1)', url_kind: 'posting' }, { title: 'Sales Manager', company: 'S', url: 'https://x/2', url_kind: 'posting' },
      { title: 'Node.js Developer', company: 'Undated', url: 'https://x/3', url_kind: 'posting', posted: 'yesterday' }]) + '\n```'
    const jobs = parseWebJobs(reply, new Date('2026-12-08'))
    expect(jobs.map((j) => j.company)).toEqual(['Acme', 'Undated']); expect(jobs[0].postedDate).toBe('2026-12-06'); expect(jobs[1].postedDate).toBeNull(); expect(jobs[0].evidenceKind).toBe('unclassified_page')
    expect(parseWebJobs('not json at all')).toEqual([])
  })
  it('Claude web search provider returns only well-formed http hits', async () => {
    const s = new ClaudeWebSearch(async () => '[{"title":"A","url":"https://a.com","snippet":"s"},{"title":"B","url":"ftp://b"},{"nope":1}]')
    expect(await s.search('q')).toEqual([{ title: 'A', url: 'https://a.com', snippet: 's' }])
    expect(await new ClaudeWebSearch(async () => 'garbage').search('q')).toEqual([])
  })
})

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-')); const priv = path.join(dir, 'private'); fs.mkdirSync(priv)
  fs.writeFileSync(path.join(priv, 'CLAUDE.profile.md'), '- **Name:** T\n- **Primary:** Node.js, Express.js, MongoDB\nTarget titles: Backend Developer, Node.js Developer.')
  const hits = [{ title: 'Acme | LinkedIn', url: 'https://www.linkedin.com/company/acme/?trk=x', snippet: 's' }, { title: 'Other', url: 'https://example.com/a', snippet: '' }]
  const b = await createBackend({ dataDir: path.join(dir, 'data'), privateDir: priv, templatesRoot: dir, box: fakeBox(), searchOverride: { name: 'fake', search: async () => hits } })
  const api = buildApi(b, { openExternal() {} }); const call = (c: string, p?: unknown) => dispatch(api, c, p)
  return { b, call }
}
const ok = async (p: Promise<any>) => { const r = await p; if (!r.ok) throw new Error(r.error); return r.data }

describe('Discover filters and free research flow', () => {
  it('posted-within, Pakistan scope, open-only and hide-rejected work together', async () => {
    const { b, call } = await boot(); const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString()
    const add = (title: string, company: string, extra: any) => b.jobs.upsert({ title, company, ...extra }, null)
    add('Backend Developer', 'PkFresh', { location: 'Islamabad, Pakistan', postedDate: day(1), country: 'Pakistan' })
    add('Backend Developer', 'PkOld', { location: 'Lahore', postedDate: day(20), country: 'Pakistan' })
    add('Node Developer', 'UsOnly', { location: 'USA Only', workArrangement: 'remote', postedDate: day(1), pakistanEligibility: 'not_allowed' })
    add('Node Developer', 'RemoteOpen', { location: 'Worldwide', workArrangement: 'remote', postedDate: day(2) })
    add('Backend Developer', 'NoDate', { location: 'Islamabad', country: 'Pakistan' })
    const titles = async (f: any) => (await ok(call('jobs.list', f))).map((j: any) => j.company_name).sort()
    expect(await titles({})).toHaveLength(5)
    expect(await titles({ postedWithinDays: 7, scope: 'pakistan' })).toEqual(['NoDate', 'PkFresh', 'RemoteOpen'])   // undated jobs fall back to first-seen (today)
    expect(await titles({ postedWithinDays: 30, scope: 'pakistan' })).toEqual(['NoDate', 'PkFresh', 'PkOld', 'RemoteOpen'])
    expect(await titles({ postedWithinDays: 1, scope: 'all' })).toEqual(['NoDate', 'PkFresh', 'UsOnly'])
    b.close()
  })
  it('company LinkedIn page and public-email fallback need no paid key', async () => {
    const { b, call } = await boot(); const job = await ok(call('jobs.addManual', { title: 'Dev', company: 'Acme' }))
    const co = (await ok(call('jobs.get', { id: job.id }))).job.company_id
    const sug = await ok(call('company.suggestLinkedIn', { id: co })); expect(sug).toEqual([{ title: 'Acme | LinkedIn', url: 'https://www.linkedin.com/company/acme', snippet: 's' }])
    expect((await call('emails.discover', { companyId: co })).ok).toBe(false)   // no website yet: explains instead of calling a paid provider
    const settings = await ok(call('settings.get')); expect(settings.searchProvider.provider).toBe('claude_cli'); b.close()
  })
})

import { foreignLocation } from '../src/backend/jobs/facts'
import { parseWebJobs as pw } from '../src/backend/discovery/sources/claudeweb'
describe('foreign-location scope, people finder, listing pages', () => {
  it('names another country -> foreign; Pakistan, cities or worldwide -> not', () => {
    expect(foreignLocation('Bloemfontein, South Africa', null, null, null)).toBe(1); expect(foreignLocation('Riyadh, SA', null, null, null)).toBe(1); expect(foreignLocation('US', null, null, null)).toBe(1)
    expect(foreignLocation('Lahore, Pakistan', 'Pakistan', ['Lahore'], null)).toBe(0); expect(foreignLocation('Remote', null, null, null)).toBe(0)
    expect(foreignLocation('Anywhere in the World', null, null, null)).toBe(0); expect(foreignLocation('Dubai', null, null, 'allowed')).toBe(0); expect(foreignLocation('Karachi Division, Sindh', null, null, null)).toBe(0)
  })
  it('listing pages and anonymous employers are dropped; only single postings with a named company survive', () => {
    const jobs = pw(JSON.stringify([{ title: 'Backend Developer', company: 'A', url: 'https://pk.indeed.com/list', url_kind: 'listing' }, { title: 'Node Jobs in Lahore (listing)', company: 'B', url: 'https://x/l', url_kind: 'posting' },
      { title: 'Angular Developer', company: 'Not shown', url: 'https://www.rozee.pk/a', url_kind: 'posting' }, { title: 'Developer Jobs in Rawalpindi', company: 'Multiple employers', url: 'https://x/m', url_kind: 'posting' },
      { title: 'Software Engineer', company: 'C', url: 'https://www.linkedin.com/jobs/view/9', url_kind: 'posting' }]))
    expect(jobs.map((j) => j.company)).toEqual(['C']); expect(jobs[0].url).toBe('https://www.linkedin.com/jobs/view/9')
  })
  it('scope hides listings aimed at other countries', async () => {
    const { b, call } = await boot()
    b.jobs.upsert({ title: 'Full Stack Developer', company: 'ZA', location: 'Free State, South Africa', workArrangement: 'remote', postedDate: new Date().toISOString() }, null)
    b.jobs.upsert({ title: 'Full Stack Developer', company: 'PK', location: 'Lahore, Pakistan', postedDate: new Date().toISOString() }, null)
    b.jobs.upsert({ title: 'Full Stack Developer', company: 'RemoteOK', location: 'Remote', workArrangement: 'remote', postedDate: new Date().toISOString() }, null)
    expect((await ok(call('jobs.list', { scope: 'pakistan' }))).map((j: any) => j.company_name).sort()).toEqual(['PK', 'RemoteOK']); b.close()
  })
  it('recruiter discovery uses the people finder; relevance needs the company in the evidence; duplicates and bad URLs are dropped', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-')); const priv = path.join(dir, 'private'); fs.mkdirSync(priv); fs.writeFileSync(path.join(priv, 'CLAUDE.profile.md'), '- **Name:** T')
    const search = { name: 'fake', search: async () => [], people: async () => [
      { name: 'Sam Lee', title: 'Talent Acquisition Lead', linkedinUrl: 'https://pk.linkedin.com/in/sam-lee', evidence: 'Leads talent acquisition at Acme' },
      { name: 'Joe Doe', title: null, linkedinUrl: 'https://pk.linkedin.com/in/joe-doe', evidence: 'Appears in a list of profiles' }] }
    const b = await createBackend({ dataDir: path.join(dir, 'data'), privateDir: priv, templatesRoot: dir, box: fakeBox(), searchOverride: search as any })
    const j = b.jobs.upsert({ title: 'Dev', company: 'Acme' }, null); const co = b.db.get<any>('SELECT company_id FROM jobs WHERE id=?', j.id).company_id
    expect(await b.contacts().discover(co, j.id)).toEqual({ added: 2, queries: 1 }); expect(await b.contacts().discover(co, j.id)).toEqual({ added: 0, queries: 1 })
    const rel = Object.fromEntries(b.contacts().list(co).map((c: any) => [c.full_name, c.relevance])); expect(rel).toEqual({ 'Sam Lee': 'company_hr', 'Joe Doe': 'possible' }); b.close()
  })
})

import { normEmployment, normSeniority } from '../src/backend/jobs/facts'
describe('stored enums', () => {
  it('free-text employment/seniority are normalised, and such listings are stored (regression: they were silently dropped)', async () => {
    expect(normEmployment('Full Time')).toBe('full_time'); expect(normEmployment('Part-time')).toBe('part_time'); expect(normEmployment('weird')).toBeNull()
    expect(normSeniority(['Senior'])).toBe('senior'); expect(normSeniority('Mid-level')).toBe('mid'); expect(normSeniority('Entry level')).toBe('junior'); expect(normSeniority('')).toBeNull()
    const { b } = await boot(); const r = b.jobs.upsert({ title: 'Backend Developer', company: 'X', employmentType: 'Full Time', seniority: 'Senior' } as any, null)
    expect(b.jobs.get(r.id)).toMatchObject({ employment_type: 'full_time', seniority: 'senior' }); b.close()
  })
})

describe('one-click research, global search, profile-first', () => {
  it('search.all finds across jobs, companies and contacts; profile.status gates on titles+skills', async () => {
    const { b, call } = await boot()
    const j = b.jobs.upsert({ title: 'Rust Wizard', company: 'Zeta Labs' }, null); const co = b.db.get<any>('SELECT company_id FROM jobs WHERE id=?', j.id).company_id
    b.db.run(`INSERT INTO contacts(company_id,full_name,title,relevance,origin) VALUES (?,?,?,?,'manual')`, co, 'Zed Person', 'Recruiter', 'possible')
    const r = await ok(call('search.all', { q: 'zeta' })); expect(r.jobs.length).toBe(1); expect(r.companies.length).toBe(1)
    expect((await ok(call('search.all', { q: 'zed' }))).contacts.length).toBe(1)
    await ok(call('profile.save', { targetTitles: [], primarySkills: [] })); expect((await ok(call('profile.status'))).ready).toBe(false)
    await ok(call('profile.save', { targetTitles: ['Backend Developer'], primarySkills: ['Node.js'], yearsExperience: 2 })); expect((await ok(call('profile.status'))).ready).toBe(true); b.close()
  })
  it('autoResearch reports each step honestly when nothing can be found', async () => {
    const { b, call } = await boot()
    const j = b.jobs.upsert({ title: 'Dev', company: 'Nowhere Inc' }, null); const co = b.db.get<any>('SELECT company_id FROM jobs WHERE id=?', j.id).company_id
    const r = await ok(call('company.autoResearch', { id: co })); expect(r.steps.length).toBeGreaterThan(0); expect(r.website).toBeNull(); expect(r.steps.every((s: any) => typeof s.note === 'string' && s.note.length)).toBe(true)
    b.close()
  })
})

import { impliedYears } from '../src/backend/jobs/ranking'
describe('seniority in the score', () => {
  it('maps titles to implied years', () => {
    expect(impliedYears('Sr Software Engineer, Ads', null)).toBe(5); expect(impliedYears('Staff Software Engineer', null)).toBe(8); expect(impliedYears('Engineering Lead', null)).toBe(6)
    expect(impliedYears('Junior Node Developer', null)).toBe(0); expect(impliedYears('Backend Developer', null)).toBeNull(); expect(impliedYears('Developer', 'senior')).toBe(5)
  })
  it('a Senior title without written years now lowers a 2-year profile score', async () => {
    const { b, call } = await boot()
    await ok(call('profile.save', { yearsExperience: 2, targetTitles: ['Software Engineer'], primarySkills: ['Node.js'] }))
    const mk = (title: string) => b.jobs.upsert({ title, company: `C-${title}`, description: 'We use Node.js daily.' }, null).id
    const prof = b.profile.get().profile; const a = b.ranking.heuristicScores(b.jobs.get(mk('Software Engineer'))!, prof); const s = b.ranking.heuristicScores(b.jobs.get(mk('Staff Software Engineer'))!, prof)
    expect(a.scores.experience).toBeNull(); expect(s.scores.experience).toBe(Math.round((2 / 8) * 80)); expect(s.gaps.join(' ')).toMatch(/implies about 8/); b.close()
  })
})

describe('Apply Hub', () => {
  it('assembles links, contacts, emails, documents and a draft in one package; drafts need approved PDFs; nothing is sent', async () => {
    const { b, call } = await boot()
    const j = b.jobs.upsert({ title: 'Backend Developer', company: 'Acme', url: 'https://acme.test/jobs/1', applicationUrl: 'https://acme.test/apply/1', location: 'Lahore, Pakistan' }, null)
    b.jobs.setStatus?.(j.id, 'shortlisted')
    const co = b.db.get<any>('SELECT company_id FROM jobs WHERE id=?', j.id).company_id
    b.db.run(`INSERT INTO contacts(company_id,full_name,title,linkedin_url,relevance,origin) VALUES (?,?,?,?,?,'manual')`, co, 'Hina Khan', 'Talent Acquisition', 'https://www.linkedin.com/in/hina-khan', 'company_hr')
    b.db.run(`INSERT INTO contact_emails(company_id,email,origin,verification) VALUES (?,?,'public','unknown')`, co, 'careers@acme.test')
    b.db.run(`INSERT INTO contact_emails(company_id,email,origin,verification) VALUES (?,?,'public','unknown')`, co, 'investor_relations@acme.test')
    b.db.run(`INSERT INTO contact_emails(company_id,email,origin,verification) VALUES (?,?,'pattern_guess','unknown')`, co, 'guess@acme.test')
    let pkg = await ok(call('apply.package', { jobId: j.id }))
    expect(pkg.applyLinks.map((l: any) => l.url)).toEqual(['https://acme.test/apply/1', 'https://acme.test/jobs/1']); expect(pkg.contacts[0].linkedin_url).toContain('hina-khan')
    expect(pkg.emails.map((e: any) => e.email)).toEqual(['careers@acme.test', 'investor_relations@acme.test']); expect(pkg.emails[0].hiring).toBe(1); expect(pkg.emails[1].hiring).toBe(0); expect(pkg.steps.find((s: any) => s.id === 'cv').done).toBe(false)
    expect((await ok(call('apply.queue'))).some((q: any) => q.id === j.id)).toBe(true)
    await expect(ok(call('apply.draftEmail', { jobId: j.id, to: 'careers@acme.test' }))).rejects.toThrow(/Approve the CV/)
    const cv = b.documents.saveVersion(j.id, 'cv', '\documentclass{article}\begin{document}x\end{document}'); const pdf = path.join(os.tmpdir(), `cp-${cv}.pdf`); fs.writeFileSync(pdf, '%PDF-1.4')
    b.db.run('UPDATE documents SET approved=1, pdf_path=? WHERE id=?', pdf, cv)
    const { id } = await ok(call('apply.draftEmail', { jobId: j.id, to: 'careers@acme.test', contactId: pkg.contacts[0].id }))
    pkg = await ok(call('apply.package', { jobId: j.id })); expect(pkg.draft.id).toBe(id); expect(pkg.draft.status).toBe('draft'); expect(pkg.steps.find((s: any) => s.id === 'draft').done).toBe(true); expect(pkg.steps.find((s: any) => s.id === 'sent').done).toBe(false)
    await expect(ok(call('apply.draftEmail', { jobId: j.id, to: 'guess@acme.test' }))).rejects.toThrow(/guessed/); b.close()
  })
})

describe('re-scoring and stale tags', () => {
  it('saving the profile re-scores heuristic jobs (Senior drops), leaves manual scores alone; stale Pakistan tags are repaired', async () => {
    const { b, call } = await boot()
    await ok(call('profile.save', { yearsExperience: 10, targetTitles: ['Software Engineer'], primarySkills: ['Node.js'] }))
    const sr = b.jobs.upsert({ title: 'Staff Software Engineer', company: 'S', description: 'Node.js' }, null).id; const man = b.jobs.upsert({ title: 'Senior Node Developer', company: 'M', description: 'Node.js' }, null).id
    await ok(call('jobs.rank', { id: sr })); await ok(call('jobs.rank', { id: man, scores: { technical: 90, experience: 90, career: 90 } }))
    const score = (id: number) => b.db.get<any>('SELECT overall FROM job_rankings WHERE job_id=? AND is_current=1', id)?.overall
    const before = score(sr); const manBefore = score(man)
    await ok(call('profile.save', { yearsExperience: 2 })); expect(score(sr)).toBeLessThan(before); expect(score(man)).toBe(manBefore)
    const j = b.jobs.upsert({ title: 'Dev', company: 'Z', location: 'Riyadh, SA', raw: { countries: ['pk', 'sa', 'ae', 'in'] } as any }, null).id
    b.db.run(`UPDATE jobs SET country='Pakistan', foreign_location=0 WHERE id=?`, j); b.jobs.backfillForeign()
    expect(b.db.get<any>('SELECT country, foreign_location f FROM jobs WHERE id=?', j)).toMatchObject({ country: null, f: 1 }); b.close()
  })
})
