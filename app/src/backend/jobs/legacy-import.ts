// One-time, non-destructive import of job_scraper/seen_jobs.json (written by the Python tools).
import fs from 'node:fs'
import { Db, j, parseJson } from '../db/database'
import { JobsRepo } from './repo'

export interface ImportSummary { imported: number; skipped: number; backup: string | null }

export function importLegacyJobs(db: Db, file: string, backupDir: string): ImportSummary {
  if (!fs.existsSync(file)) return { imported: 0, skipped: 0, backup: null }
  fs.mkdirSync(backupDir, { recursive: true })
  const backup = `${backupDir}/seen_jobs.${new Date().toISOString().replace(/[:.]/g, '-')}.json`
  fs.copyFileSync(file, backup)                       // the original file is never modified
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { seen?: Record<string, Record<string, any>> }
  const jobs = new JobsRepo(db)
  const source = (db.get<{ id: number }>(`SELECT id FROM sources WHERE name='Legacy import'`)?.id) ??
    db.run(`INSERT INTO sources(name,kind,access,note) VALUES('Legacy import','import','manual_only','Imported from seen_jobs.json')`).lastId
  let imported = 0, skipped = 0
  db.tx(() => {
    for (const [key, e] of Object.entries(doc.seen ?? {})) {
      if (db.get('SELECT 1 FROM jobs WHERE dedupe_key=?', key)) { skipped++; continue }
      const companyId = jobs.ensureCompany(e.company || 'Unknown company')
      const status = e.status === 'ranked' ? 'ranked' : e.status === 'skipped' ? 'rejected' : 'discovered'
      const id = db.run(
        `INSERT INTO jobs(dedupe_key,title,company_id,company_name,url,source_id,location,cities,country,work_arrangement,employment_type,seniority,
           salary_min,salary_max,salary_currency,salary_period,years_min,years_max,posted_date,date_source,deadline,pakistan_eligibility,working_hours,night_shift,
           status,verification,evidence_kind,first_seen,raw)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        key, e.title ?? key, companyId, e.company ?? 'Unknown company', e.url ?? null, source, e.location ?? null, j(e.cities), e.country ?? null,
        e.work_arrangement ?? null, e.employment_type ?? null, e.seniority ?? null, e.salary_min ?? null, e.salary_max ?? null, e.salary_currency ?? null,
        e.salary_period ?? null, e.years_required_min ?? null, e.years_required_max ?? null, e.posted_date ?? null, e.date_source ?? null, e.deadline ?? null,
        e.pakistan_eligibility ?? null, e.working_hours ?? null, e.night_shift === null || e.night_shift === undefined ? null : e.night_shift ? 1 : 0,
        status, e.verification ?? null, e.evidence ?? null, e.first_seen ?? new Date().toISOString().slice(0, 10), j(e)).lastId
      if (typeof e.rank_score === 'number') {
        const verdict = ['PASS', 'FAIL', 'FLAG', 'UNVERIFIED'].includes(e.location_verdict) ? e.location_verdict : 'UNVERIFIED'
        const s = e.rank_scores ?? {}
        db.run(
          `INSERT INTO job_rankings(job_id,technical,experience,behavioral,career,overall,band,provisional,location_verdict,location_reasons,location_unverified,vetoed,
             strengths,gaps,verification_confidence,scorer) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'import')`,
          id, s.technical ?? null, s.experience ?? null, s.behavioral ?? null, s.career ?? null, e.rank_score, e.rank_verdict ?? 'unknown',
          e.rank_provisional ? 1 : 0, verdict, j(e.location_reasons), j(e.location_unverified), verdict === 'FAIL' ? 1 : 0, j(e.strengths ?? []), j(e.gaps ?? []),
          e.evidence === 'aggregator_page' ? 'aggregator-only' : 'unverified')
      }
      jobs.log('job', id, 'imported', { key })
      imported++
    }
  })
  return { imported, skipped, backup }
}
