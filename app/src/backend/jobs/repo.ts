import { Db, j, nowIso, parseJson, type Row } from '../db/database'
import { JOB_STATUSES, type JobStatus } from '../../shared/domain'
import { dedupeKey, normName, sha1, stripInvisible } from '../util'
import { normEmployment, normSeniority, foreignLocation, citiesFromLocation, nightShiftFromText, pakistanEligibilityFromText, skillsFromText, validDate } from './facts'
import type { RawJob } from './types'

// Allowed manual/automatic lifecycle moves. 'inaccessible' is never converted to 'closed' automatically.
const TRANSITIONS: Record<JobStatus, JobStatus[]> = {
  discovered: ['enriched', 'verified', 'ranked', 'shortlisted', 'rejected', 'inaccessible', 'needs_manual_verification', 'closed', 'applied'],
  enriched: ['verified', 'ranked', 'shortlisted', 'rejected', 'inaccessible', 'needs_manual_verification', 'closed', 'applied'],
  verified: ['ranked', 'shortlisted', 'rejected', 'inaccessible', 'needs_manual_verification', 'closed', 'applied'],
  ranked: ['shortlisted', 'rejected', 'verified', 'inaccessible', 'needs_manual_verification', 'closed', 'applied'],
  shortlisted: ['applied', 'rejected', 'ranked', 'inaccessible', 'closed', 'needs_manual_verification'],
  rejected: ['shortlisted', 'ranked', 'discovered'],
  applied: ['closed', 'rejected'],
  closed: ['discovered', 'shortlisted'],
  inaccessible: ['discovered', 'enriched', 'verified', 'needs_manual_verification', 'closed', 'rejected', 'ranked', 'shortlisted'],
  needs_manual_verification: ['verified', 'enriched', 'ranked', 'shortlisted', 'rejected', 'closed', 'inaccessible', 'discovered']
}

export interface UpsertResult { id: number; created: boolean; changed: boolean; reposted: boolean }

export class JobsRepo {
  constructor(private db: Db) {}

  log(entity: string, entityId: number | null, action: string, detail?: unknown) {
    this.db.run('INSERT INTO activity_log(entity, entity_id, action, detail) VALUES (?,?,?,?)', entity, entityId, action, detail === undefined ? null : JSON.stringify(detail))
  }

  ensureCompany(name: string): number {
    const key = normName(name) || 'unknown'
    const row = this.db.get<{ id: number }>('SELECT id FROM companies WHERE name_key=?', key)
    if (row) return row.id
    return this.db.run('INSERT INTO companies(name, name_key) VALUES (?,?)', name.trim(), key).lastId
  }

  upsert(raw: RawJob, sourceId: number | null, now = new Date()): UpsertResult {
    const title = stripInvisible(raw.title).trim()
    const company = stripInvisible(raw.company || '').trim() || 'Unknown company'
    if (!title) throw new Error('job has no title')
    const key = dedupeKey(company, title)
    const description = raw.description ? stripInvisible(raw.description) : null
    const posted = validDate(raw.postedDate, now)
    const text = `${title}\n${description ?? ''}\n${raw.location ?? ''}`
    const cities = raw.cities ?? citiesFromLocation(raw.location)
    const night = raw.nightShift ?? (description ? nightShiftFromText(description) : null)
    const elig = raw.pakistanEligibility ?? (description ? pakistanEligibilityFromText(description) : null)
    const hash = sha1(JSON.stringify([title, description, raw.location, raw.salary, raw.workArrangement, raw.employmentType]))
    const today = now.toISOString().slice(0, 10)
    return this.db.tx(() => {
      const companyId = this.ensureCompany(company)
      const existing = this.db.get<Row>('SELECT * FROM jobs WHERE dedupe_key=?', key) ??
        (raw.url ? this.db.get<Row>('SELECT * FROM jobs WHERE url=?', raw.url) : undefined)   // same posting URL = same job even if the key differs (legacy keys)
      if (!existing) {
        const id = this.db.run(
          `INSERT INTO jobs(dedupe_key,title,company_id,company_name,url,source_id,source_job_id,description,location,cities,country,
             work_arrangement,employment_type,seniority,salary_min,salary_max,salary_currency,salary_period,posted_date,date_source,
             listing_seen_date,pakistan_eligibility,working_hours,night_shift,status,verification,evidence_kind,application_url,content_hash,raw,first_seen,last_seen,foreign_location)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          key, title, companyId, company, raw.url ?? null, sourceId, raw.sourceJobId ?? null, description, raw.location ?? null, j(cities), raw.country ?? null,
          raw.workArrangement ?? null, normEmployment(raw.employmentType), normSeniority(raw.seniority),
          raw.salary?.min ?? null, raw.salary?.max ?? null, raw.salary?.currency ?? null, raw.salary?.period ?? null,
          posted, posted ? (raw.dateSource ?? 'aggregator') : null, today, elig, raw.workingHours ?? null,
          night === null ? null : night ? 1 : 0, description ? 'enriched' : 'discovered', null, raw.evidenceKind ?? null,
          raw.applicationUrl ?? raw.url ?? null, hash, j(raw.raw), now.toISOString(), now.toISOString(), foreignLocation(raw.location, raw.country, cities, elig)
        ).lastId
        const reqs = new Set([...(raw.skills ?? []).map((s) => s.toLowerCase()), ...skillsFromText(text)])
        for (const s of reqs) this.db.run(`INSERT OR IGNORE INTO job_requirements(job_id,kind,skill,origin) VALUES (?,?,?,'source')`, id, 'required', s)
        this.addEvidence(id, 'listing', raw.url ?? null, raw.url ?? null, raw.evidenceKind ?? 'aggregator_page')
        this.log('job', id, 'discovered', { source: sourceId })
        return { id, created: true, changed: false, reposted: false }
      }
      const changed = existing.content_hash !== hash
      // A listing that returns after being closed/rejected-by-expiry is a repost; surface it for review.
      const reposted = existing.status === 'closed' && !raw.closedAt
      this.db.run(
        `UPDATE jobs SET last_seen=?, listing_seen_date=?, url=COALESCE(url,?), description=COALESCE(?,description),
           location=COALESCE(?,location), cities=COALESCE(?,cities), country=COALESCE(?,country),
           work_arrangement=COALESCE(?,work_arrangement), employment_type=COALESCE(?,employment_type), seniority=COALESCE(?,seniority),
           salary_min=COALESCE(?,salary_min), salary_max=COALESCE(?,salary_max), salary_currency=COALESCE(?,salary_currency), salary_period=COALESCE(?,salary_period),
           posted_date=COALESCE(posted_date,?), date_source=COALESCE(date_source,?),
           pakistan_eligibility=COALESCE(?,pakistan_eligibility), night_shift=COALESCE(?,night_shift), working_hours=COALESCE(?,working_hours),
           content_hash=?, change_count=change_count+?
         WHERE id=?`,   // COALESCE: a missing value never overwrites a known one
        now.toISOString(), today, raw.url ?? null, description, raw.location ?? null, j(cities), raw.country ?? null,
        raw.workArrangement ?? null, normEmployment(raw.employmentType), normSeniority(raw.seniority),
        raw.salary?.min ?? null, raw.salary?.max ?? null, raw.salary?.currency ?? null, raw.salary?.period ?? null,
        posted, posted ? (raw.dateSource ?? 'aggregator') : null, elig, night === null ? null : night ? 1 : 0, raw.workingHours ?? null,
        hash, changed ? 1 : 0, existing.id
      )
      if (description && existing.status === 'discovered') this.setStatus(existing.id, 'enriched', 'description retrieved')
      if (reposted) { this.setStatus(existing.id, 'discovered', 'listing reappeared after being closed'); this.log('job', existing.id, 'reposted') }
      if (changed) this.log('job', existing.id, 'changed')
      return { id: existing.id, created: false, changed, reposted }
    })
  }

  addEvidence(jobId: number, field: string, value: string | null, sourceUrl: string | null, kind: string | null) {
    this.db.run('INSERT INTO job_evidence(job_id,field,value,source_url,evidence_kind) VALUES (?,?,?,?,?)', jobId, field, value, sourceUrl, kind)
  }

  setStatus(id: number, to: JobStatus, reason?: string): void {
    if (!JOB_STATUSES.includes(to)) throw new Error(`unknown job status ${to}`)
    const cur = this.db.get<{ status: JobStatus }>('SELECT status FROM jobs WHERE id=?', id)
    if (!cur) throw new Error(`job ${id} not found`)
    if (cur.status === to) return
    if (!TRANSITIONS[cur.status].includes(to)) throw new Error(`illegal job status change ${cur.status} -> ${to}`)
    this.db.run('UPDATE jobs SET status=?, closed_reason=? WHERE id=?', to, to === 'closed' || to === 'inaccessible' ? (reason ?? null) : null, id)
    this.log('job', id, 'status', { from: cur.status, to, reason })
  }

  /** An HTTP failure means "could not check" - never "closed". */
  markUnreachable(id: number, error: string) { this.setStatus(id, 'inaccessible', error) }

  get(id: number): Row | undefined {
    const r = this.db.get<Row>('SELECT * FROM jobs WHERE id=?', id)
    return r && this.hydrate(r)
  }
  hydrate(r: Row): Row {
    return { ...r, cities: parseJson(r.cities, null), night_shift: r.night_shift === null ? null : !!r.night_shift }
  }

  /** Recompute the foreign-location flag for rows stored before it existed (idempotent, no data is removed). */
  backfillForeign() {
    // Earlier versions tagged a job 'Pakistan' whenever Pakistan was among dozens of reachable countries; the raw record tells the truth.
    for (const r of this.db.all<Row>(`SELECT id, raw FROM jobs WHERE country='Pakistan' AND raw IS NOT NULL`)) {
      const c = parseJson<any>(r.raw, null)?.countries; if (Array.isArray(c) && c.length > 2) this.db.run(`UPDATE jobs SET country=NULL WHERE id=?`, r.id)
    }
    for (const r of this.db.all<Row>(`SELECT id, location, country, cities, pakistan_eligibility FROM jobs WHERE foreign_location=0 AND location IS NOT NULL`))
      if (foreignLocation(r.location, r.country, parseJson(r.cities, null), r.pakistan_eligibility)) this.db.run('UPDATE jobs SET foreign_location=1 WHERE id=?', r.id)
  }

  list(f: { postedWithinDays?: number; scope?: 'pakistan' | 'all'; hideIneligible?: boolean; openOnly?: boolean; status?: string; q?: string; verdict?: string; minScore?: number; arrangement?: string; source?: number; limit?: number; offset?: number; sort?: string } = {}): Row[] {
    const where: string[] = []; const args: (string | number)[] = []
    if (f.status) { where.push('j.status=?'); args.push(f.status) }
    if (f.q) { where.push('(j.title LIKE ? OR j.company_name LIKE ? OR j.description LIKE ?)'); const l = `%${f.q}%`; args.push(l, l, l) }
    if (f.verdict) { where.push('r.location_verdict=?'); args.push(f.verdict) }
    if (f.minScore !== undefined) { where.push('r.overall>=?'); args.push(f.minScore) }
    if (f.arrangement) { where.push('j.work_arrangement=?'); args.push(f.arrangement) }
    if (f.source) { where.push('j.source_id=?'); args.push(f.source) }
    if (f.postedWithinDays) { where.push(`COALESCE(j.posted_date, j.listing_seen_date, '') >= date('now', ?)`); args.push(`-${Math.floor(f.postedWithinDays)} day`) }
    // Pakistan scope: not closed to Pakistan, and not located somewhere that shows no sign of Pakistan.
    if (f.scope === 'pakistan') where.push(`j.pakistan_eligibility IS NOT 'not_allowed' AND j.foreign_location=0`)
    if (f.hideIneligible) where.push('(r.vetoed IS NULL OR r.vetoed=0)')
    if (f.openOnly) where.push(`j.status NOT IN ('closed','rejected','inaccessible') AND (j.deadline IS NULL OR j.deadline >= date('now'))`)
    const order = f.sort === 'score' ? 'r.overall DESC NULLS LAST' : f.sort === 'company' ? 'j.company_name' : 'COALESCE(j.posted_date, j.listing_seen_date) DESC'
    const rows = this.db.all(
      `SELECT j.id, j.title, j.company_name, j.company_id, j.url, j.location, j.work_arrangement, j.employment_type, j.posted_date, j.date_source,
              j.status, j.evidence_kind, j.first_seen, j.salary_min, j.salary_max, j.salary_currency, j.salary_period, j.pakistan_eligibility,
              r.overall AS score, r.band, r.provisional, r.location_verdict, r.vetoed, s.name AS source_name,
              EXISTS(SELECT 1 FROM applications a WHERE a.job_id=j.id) AS has_application
         FROM jobs j LEFT JOIN job_rankings r ON r.job_id=j.id AND r.is_current=1 LEFT JOIN sources s ON s.id=j.source_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...args, f.limit ?? 200, f.offset ?? 0)
    return rows
  }
}
