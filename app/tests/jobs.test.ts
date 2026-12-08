import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Db } from '../src/backend/db/database'
import { JobsRepo } from '../src/backend/jobs/repo'
import { RankingService, factsOf } from '../src/backend/jobs/ranking'
import { importLegacyJobs } from '../src/backend/jobs/legacy-import'
import { ProfileRepo, parseProfileMarkdown } from '../src/backend/profile'
import { validDate, nightShiftFromText, pakistanEligibilityFromText } from '../src/backend/jobs/facts'

const mk = () => { const db = new Db(':memory:'); db.migrate(); return db }
const raw = (o = {}) => ({ title: 'Node.js Developer', company: 'Acme Pvt Ltd', location: 'Islamabad, Pakistan', description: 'Build APIs with Node.js, Express and MongoDB.', ...o })

describe('facts', () => {
  it('rejects future and implausible dates', () => {
    const now = new Date('2026-12-07T00:00:00Z')
    expect(validDate('2026-12-01T10:00:00Z', now)).toBe('2026-12-01')
    expect(validDate('2027-03-01', now)).toBeNull()
    expect(validDate('2019-01-01', now)).toBeNull()
    expect(validDate('2026-02-30', now)).toBeNull()
    expect(validDate(null, now)).toBeNull()
  })
  it('only states what the text states', () => {
    expect(nightShiftFromText('Rotational night shift required')).toBe(true)
    expect(nightShiftFromText('Build APIs')).toBeNull()
    expect(pakistanEligibilityFromText('We are hiring candidates from Pakistan')).toBe('allowed')
    expect(pakistanEligibilityFromText('Remote role')).toBeNull()
  })
})

describe('jobs repo', () => {
  it('dedupes, detects changes and never overwrites known facts with missing ones', () => {
    const db = mk(); const repo = new JobsRepo(db)
    const a = repo.upsert(raw({ workArrangement: 'onsite', salary: { min: 100, max: 200, currency: 'PKR', period: 'month' } }), null)
    expect(a.created).toBe(true)
    const b = repo.upsert(raw({ company: 'ACME Private Limited '.trim(), description: 'Different text' }), null)
    expect(b.created).toBe(false)           // same company+title across sources/spellings? (key uses company slug)
  })
  it('keeps known values when a later sighting omits them', () => {
    const db = mk(); const repo = new JobsRepo(db)
    const a = repo.upsert(raw({ workArrangement: 'onsite', employmentType: 'full_time' }), null)
    repo.upsert(raw({ workArrangement: null, employmentType: null, description: 'changed' }), null)
    const job = repo.get(a.id)!
    expect(job.work_arrangement).toBe('onsite'); expect(job.employment_type).toBe('full_time'); expect(job.change_count).toBe(1)
  })
  it('strips invisible characters and treats future posting dates as unknown', () => {
    const db = mk(); const repo = new JobsRepo(db)
    const r = repo.upsert(raw({ title: 'Back\u200Bend Dev', postedDate: '2099-01-01' }), null)
    const job = repo.get(r.id)!
    expect(job.title).toBe('Backend Dev'); expect(job.posted_date).toBeNull(); expect(job.date_source).toBeNull()
  })
  it('lifecycle: inaccessible is never auto-closed; illegal moves are refused', () => {
    const db = mk(); const repo = new JobsRepo(db)
    const { id } = repo.upsert(raw(), null)
    repo.markUnreachable(id, 'HTTP 503')
    expect(repo.get(id)!.status).toBe('inaccessible')
    expect(() => repo.setStatus(id, 'applied')).toThrow(/illegal/)
    const { id: id2 } = repo.upsert(raw({ title: 'Other' }), null)
    repo.setStatus(id2, 'closed', 'source says closed')
    expect(repo.upsert(raw({ title: 'Other' }), null).reposted).toBe(true)
    expect(repo.get(id2)!.status).toBe('discovered')
  })
})

describe('ranking', () => {
  const profileMd = '- **Primary:** JavaScript, TypeScript, Node.js, Express.js, MongoDB\n- **Secondary:** Docker, Redis\nTarget titles: Backend Developer, Node.js Developer.'
  function setup() {
    const db = mk(); const repo = new JobsRepo(db); const p = new ProfileRepo(db)
    p.save({ ...parseProfileMarkdown(profileMd), yearsExperience: 2 }, true)
    return { db, repo, svc: new RankingService(db), p }
  }
  it('a perfect score cannot override a location FAIL (night shift / relocation)', () => {
    const { repo, svc } = setup()
    const a = repo.upsert(raw({ workArrangement: 'onsite', cities: ['Karachi'], nightShift: false }), null)
    const r = svc.rank(a.id, { scores: { technical: 100, experience: 100, career: 100 }, scorer: 'manual' })
    expect(r.overall).toBeGreaterThanOrEqual(75); expect(r.vetoed).toBe(true); expect(r.locationVerdict).toBe('FAIL')
    const b = repo.upsert(raw({ title: 'Night dev', workArrangement: 'remote', cities: null, nightShift: true }), null)
    expect(svc.rank(b.id, { scores: { technical: 100, experience: 100, career: 100 }, scorer: 'manual' }).vetoed).toBe(true)
  })
  it('missing hours stay UNVERIFIED and route to manual verification; scores stay provisional while behavioral is pending', () => {
    const { repo, svc } = setup()
    const a = repo.upsert(raw({ workArrangement: 'onsite', cities: ['Islamabad'] }), null)
    const r = svc.rank(a.id, { scores: { technical: 80, experience: 80, career: 80 }, scorer: 'manual' })
    expect(r.locationVerdict).toBe('UNVERIFIED'); expect(r.provisional).toBe(true); expect(r.vetoed).toBe(false)
    expect(repo.get(a.id)!.status).toBe('needs_manual_verification')
  })
  it('heuristic scoring uses profile facts; unknown experience stays unknown (provisional), no ranking without technical data', () => {
    const { db, repo, svc, p } = setup()
    const a = repo.upsert(raw({ workArrangement: 'onsite', cities: ['Islamabad'], nightShift: false, skills: ['node.js', 'express', 'mongodb', 'kubernetes'] }), null)
    const h = svc.heuristicScores(repo.get(a.id)!, p.get().profile)
    expect(h.scores.technical).toBe(75); expect(h.missingSkills).toContain('kubernetes'); expect(h.scores.career).toBe(90)
    expect(h.scores.experience).toBeNull()
    const r = svc.rank(a.id, { scores: h.scores, scorer: 'heuristic' })
    expect(r.provisional).toBe(true); expect(r.locationVerdict).toBe('PASS')
    const empty = repo.upsert({ title: 'Mystery', company: 'X' }, null)
    expect(() => svc.rank(empty.id, { scores: { technical: null, experience: null, career: null }, scorer: 'heuristic' })).toThrow(/insufficient/)
    expect(db.all('SELECT * FROM job_rankings WHERE job_id=?', a.id)).toHaveLength(1)
  })
  it('re-ranking keeps one current ranking and history', () => {
    const { db, repo, svc } = setup()
    const a = repo.upsert(raw({ workArrangement: 'onsite', cities: ['Islamabad'], nightShift: false }), null)
    svc.rank(a.id, { scores: { technical: 50, experience: 50, career: 50 }, scorer: 'manual' })
    svc.rank(a.id, { scores: { technical: 90, experience: 90, career: 90 }, scorer: 'manual' })
    expect(db.all('SELECT * FROM job_rankings WHERE job_id=?', a.id)).toHaveLength(2)
    expect(db.all('SELECT * FROM job_rankings WHERE job_id=? AND is_current=1', a.id)).toHaveLength(1)
    expect(factsOf(repo.get(a.id)!).cities).toEqual(['Islamabad'])
  })
})

describe('legacy import', () => {
  it('imports seen_jobs.json without modifying it and is idempotent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-')); const f = path.join(dir, 'seen_jobs.json')
    const doc = { seen: { 'acme_dev': { title: 'Dev', company: 'Acme', url: 'https://x/1', status: 'ranked', rank_score: 73, rank_verdict: 'Good Fit', rank_provisional: true, location_verdict: 'FLAG', rank_scores: { technical: 80, experience: 70, career: 70, behavioral: null }, strengths: ['a'], evidence: 'aggregator_page', verification: 'verified', cities: ['Lahore'] },
                           'b_skip': { title: 'Skip', company: 'B', status: 'skipped' } } }
    const text = JSON.stringify(doc); fs.writeFileSync(f, text)
    const db = mk()
    const r1 = importLegacyJobs(db, f, path.join(dir, 'bk'))
    expect(r1.imported).toBe(2); expect(fs.readFileSync(f, 'utf8')).toBe(text); expect(fs.existsSync(r1.backup!)).toBe(true)
    expect(importLegacyJobs(db, f, path.join(dir, 'bk')).imported).toBe(0)
    const rk = db.get<any>('SELECT * FROM job_rankings')!
    expect(rk.overall).toBe(73); expect(rk.provisional).toBe(1); expect(rk.location_verdict).toBe('FLAG'); expect(rk.verification_confidence).toBe('aggregator-only')
    expect(db.get<any>(`SELECT status FROM jobs WHERE dedupe_key='b_skip'`).status).toBe('rejected')
  })
})
