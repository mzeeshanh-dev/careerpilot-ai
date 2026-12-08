import { Db, nowIso, type Row } from '../db/database'
import { APPLICATION_STATUSES, type ApplicationStatus } from '../../shared/domain'
import { JobsRepo } from '../jobs/repo'

const TERMINAL: ApplicationStatus[] = ['Rejected', 'No Response', 'Offer Received', 'Withdrawn']
export const DEFAULT_FOLLOW_UP_DAYS = 7

export class ApplicationsService {
  private jobs: JobsRepo
  constructor(private db: Db, private now: () => Date = () => new Date()) { this.jobs = new JobsRepo(db) }

  /** One application per job (UNIQUE constraint); a second attempt returns the existing record instead of duplicating. */
  create(jobId: number, status: ApplicationStatus = 'Interested'): { id: number; created: boolean } {
    const existing = this.db.get<{ id: number }>('SELECT id FROM applications WHERE job_id=?', jobId)
    if (existing) return { id: existing.id, created: false }
    const job = this.jobs.get(jobId); if (!job) throw new Error('job not found')
    return this.db.tx(() => {
      const id = this.db.run(`INSERT INTO applications(job_id, application_url, status) VALUES (?,?, 'Interested')`, jobId, job.application_url ?? job.url).lastId
      this.db.run(`INSERT INTO application_status_history(application_id,from_status,to_status,note) VALUES (?,NULL,'Interested','created')`, id)
      if (status !== 'Interested') this.setStatus(id, status)
      return { id, created: true }
    })
  }

  setStatus(id: number, to: ApplicationStatus, note?: string, at?: string) {
    if (!APPLICATION_STATUSES.includes(to)) throw new Error(`unknown status ${to}`)
    const a = this.db.get<Row>('SELECT * FROM applications WHERE id=?', id); if (!a) throw new Error('application not found')
    if (a.status === to) return
    const when = at ?? this.now().toISOString()
    this.db.tx(() => {
      this.db.run(`UPDATE applications SET status=?, updated_at=?, applied_at=CASE WHEN ? IN ('Applied') AND applied_at IS NULL THEN ? ELSE applied_at END,
        outcome=CASE WHEN ? IN ('Rejected','No Response','Offer Received','Withdrawn') THEN ? ELSE outcome END WHERE id=?`, to, when, to, when, to, to, id)
      this.db.run('INSERT INTO application_status_history(application_id,from_status,to_status,note,changed_at) VALUES (?,?,?,?,?)', id, a.status, to, note ?? null, when)
      if (to === 'Shortlisted') this.trySetJob(a.job_id, 'shortlisted')
      if (to === 'Applied') {
        this.trySetJob(a.job_id, 'applied')
        if (!a.follow_up_at) this.setFollowUp(id, new Date(new Date(when).getTime() + DEFAULT_FOLLOW_UP_DAYS * 86400e3).toISOString(), 'Auto: check in if no response')
      }
      this.jobs.log('application', id, 'status', { from: a.status, to })
    })
  }
  private trySetJob(jobId: number, s: 'shortlisted' | 'applied') { try { this.jobs.setStatus(jobId, s) } catch { /* job already further along */ } }

  update(id: number, patch: { notes?: string; applicationUrl?: string; contactId?: number | null; cvDocumentId?: number | null; coverDocumentId?: number | null }) {
    this.db.run(`UPDATE applications SET notes=COALESCE(?,notes), application_url=COALESCE(?,application_url), contact_id=COALESCE(?,contact_id),
      cv_document_id=COALESCE(?,cv_document_id), cover_document_id=COALESCE(?,cover_document_id), updated_at=? WHERE id=?`,
      patch.notes ?? null, patch.applicationUrl ?? null, patch.contactId ?? null, patch.cvDocumentId ?? null, patch.coverDocumentId ?? null, this.now().toISOString(), id)
  }
  setFollowUp(applicationId: number, dueAt: string, note?: string) {
    if (Number.isNaN(new Date(dueAt).getTime())) throw new Error('invalid follow-up date')
    this.db.run('UPDATE applications SET follow_up_at=? WHERE id=?', dueAt, applicationId)
    return this.db.run('INSERT INTO follow_ups(application_id,due_at,note) VALUES (?,?,?)', applicationId, dueAt, note ?? null).lastId
  }
  completeFollowUp(id: number) { this.db.run('UPDATE follow_ups SET done=1 WHERE id=?', id) }
  dueFollowUps(): Row[] {
    return this.db.all(`SELECT f.*, j.title, j.company_name, a.status FROM follow_ups f JOIN applications a ON a.id=f.application_id JOIN jobs j ON j.id=a.job_id
      WHERE f.done=0 AND f.due_at<=? AND a.status NOT IN ('Rejected','Offer Received','Withdrawn','No Response') ORDER BY f.due_at`, this.now().toISOString())
  }
  addInterview(applicationId: number, i: { scheduledAt?: string | null; kind?: string; location?: string; interviewers?: string; notes?: string }) {
    const id = this.db.run('INSERT INTO interviews(application_id,scheduled_at,kind,location,interviewers,notes) VALUES (?,?,?,?,?,?)', applicationId, i.scheduledAt ?? null, i.kind ?? null, i.location ?? null, i.interviewers ?? null, i.notes ?? null).lastId
    const a = this.db.get<Row>('SELECT status FROM applications WHERE id=?', applicationId)
    if (a && !TERMINAL.includes(a.status) && a.status !== 'Interview Scheduled') this.setStatus(applicationId, 'Interview Scheduled', 'interview added')
    return id
  }
  completeInterview(id: number, outcome?: string) {
    const i = this.db.get<Row>('SELECT application_id FROM interviews WHERE id=?', id); if (!i) throw new Error('interview not found')
    this.db.run(`UPDATE interviews SET status='completed', outcome=? WHERE id=?`, outcome ?? null, id)
    this.setStatus(i.application_id, 'Interview Completed', 'interview completed')
  }
  addAssessment(applicationId: number, a: { dueAt?: string | null; details?: string }) {
    const id = this.db.run('INSERT INTO assessments(application_id,received_at,due_at,details) VALUES (?,?,?,?)', applicationId, nowIso(), a.dueAt ?? null, a.details ?? null).lastId
    this.setStatus(applicationId, 'Assessment Received', 'assessment added'); return id
  }

  list(f: { status?: string; q?: string } = {}): Row[] {
    const w: string[] = []; const a: string[] = []
    if (f.status) { w.push('a.status=?'); a.push(f.status) }
    if (f.q) { w.push('(j.title LIKE ? OR j.company_name LIKE ?)'); a.push(`%${f.q}%`, `%${f.q}%`) }
    return this.db.all(`SELECT a.*, j.title, j.company_name, j.url AS job_url, c.full_name AS contact_name FROM applications a JOIN jobs j ON j.id=a.job_id LEFT JOIN contacts c ON c.id=a.contact_id
      ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY a.updated_at DESC`, ...a)
  }
  detail(id: number): Row | null {
    const a = this.db.get<Row>('SELECT a.*, j.title, j.company_name FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=?', id); if (!a) return null
    return { ...a, history: this.db.all('SELECT * FROM application_status_history WHERE application_id=? ORDER BY id', id),
      interviews: this.db.all('SELECT * FROM interviews WHERE application_id=? ORDER BY scheduled_at', id), assessments: this.db.all('SELECT * FROM assessments WHERE application_id=?', id),
      followUps: this.db.all('SELECT * FROM follow_ups WHERE application_id=? ORDER BY due_at', id),
      emails: this.db.all(`SELECT id,direction,status,subject,to_addr,from_addr,sent_at,received_at,match_confidence FROM emails WHERE application_id=? ORDER BY COALESCE(sent_at,received_at,created_at)`, id) }
  }

  /** Counts computed from real rows only; rates are null when the denominator is zero (never fabricated). */
  analytics() {
    const n = (sql: string, ...p: (string | number)[]) => this.db.get<{ n: number }>(sql, ...p)!.n
    const rate = (a: number, b: number) => (b === 0 ? null : Math.round((a / b) * 1000) / 10)
    const discovered = n('SELECT COUNT(*) n FROM jobs'), shortlisted = n(`SELECT COUNT(*) n FROM applications WHERE status<>'Interested' OR EXISTS(SELECT 1 FROM jobs j WHERE j.id=job_id AND j.status='shortlisted')`)
    const everApplied = n(`SELECT COUNT(DISTINCT application_id) n FROM application_status_history WHERE to_status='Applied'`)
    const replied = n(`SELECT COUNT(DISTINCT application_id) n FROM emails WHERE direction='in' AND application_id IS NOT NULL`)
    const interviews = n(`SELECT COUNT(DISTINCT application_id) n FROM application_status_history WHERE to_status='Interview Scheduled'`)
    const offers = n(`SELECT COUNT(*) n FROM applications WHERE status='Offer Received'`), rejections = n(`SELECT COUNT(*) n FROM applications WHERE status='Rejected'`)
    const bySource = this.db.all(`SELECT COALESCE(s.name,'Unknown') AS source, COUNT(DISTINCT j.id) AS discovered, COUNT(DISTINCT a.id) AS applications,
        COUNT(DISTINCT CASE WHEN EXISTS(SELECT 1 FROM application_status_history h WHERE h.application_id=a.id AND h.to_status='Applied') THEN a.id END) AS applied,
        COUNT(DISTINCT CASE WHEN EXISTS(SELECT 1 FROM application_status_history h WHERE h.application_id=a.id AND h.to_status='Interview Scheduled') THEN a.id END) AS interviews
      FROM jobs j LEFT JOIN sources s ON s.id=j.source_id LEFT JOIN applications a ON a.job_id=j.id GROUP BY s.name ORDER BY discovered DESC`)
    return { discovered, shortlisted, applied: everApplied, replied, interviews, rejections, offers,
      rates: { appliedPerShortlisted: rate(everApplied, shortlisted), replyPerApplied: rate(replied, everApplied), interviewPerApplied: rate(interviews, everApplied), offerPerApplied: rate(offers, everApplied) },
      pipeline: this.db.all('SELECT status, COUNT(*) AS count FROM applications GROUP BY status'), bySource }
  }
}
