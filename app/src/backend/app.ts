import fs from 'node:fs'
import path from 'node:path'
import { Db } from './db/database'
import { CredentialStore, type SecretBox } from './credentials'
import { SettingsRepo } from './settings'
import { JobsRepo } from './jobs/repo'
import { RankingService } from './jobs/ranking'
import { ProfileRepo } from './profile'
import { DiscoveryService } from './discovery/service'
import { CompanyService, BraveSearch, type SearchProvider } from './company/service'
import { ContactsService } from './contacts/service'
import { EmailDiscoveryService, HunterProvider, type EmailProvider } from './contacts/emails'
import { EmailService, nodemailerFactory, type TransportFactory } from './email/service'
import { InboxService, imapflowFactory, type ImapFactory } from './email/inbox'
import { seedTemplates } from './email/templates'
import { DocumentsService, type Compiler } from './documents/service'
import { ApplicationsService } from './applications/service'
import { Scheduler, type TaskDef } from './scheduler/service'
import { createProvider, AiNotConfiguredError, type AiProvider } from './ai/provider'
import { importLegacyJobs } from './jobs/legacy-import'
import type { HttpOptions } from './net/http'
import { ClaudeWebSearch } from './ai/claude-web'

export interface BackendOptions {
  dataDir: string; privateDir: string; templatesRoot: string; legacyJobsFile?: string
  box: SecretBox; notify?: (title: string, body: string) => void; http?: HttpOptions; searchOverride?: SearchProvider
  transportFactory?: TransportFactory; imapFactory?: ImapFactory; compile?: Compiler
}

export async function createBackend(o: BackendOptions) {
  fs.mkdirSync(o.dataDir, { recursive: true })
  const db = new Db(path.join(o.dataDir, 'careerpilot.db'))
  // Back up before applying any pending migration to an existing database.
  const hadDb = fs.existsSync(path.join(o.dataDir, 'careerpilot.db')) && db.get(`SELECT name FROM sqlite_master WHERE name='schema_migrations'`)
  if (hadDb) { try { db.backupTo(path.join(o.dataDir, 'backups', `pre-migrate-${Date.now()}.db`)) } catch { /* nothing to protect yet */ } }
  db.migrate()
  const settings = new SettingsRepo(db); const creds = new CredentialStore(path.join(o.dataDir, 'credentials.bin.json'), o.box)
  const jobs = new JobsRepo(db); const ranking = new RankingService(db); const profile = new ProfileRepo(db)
  seedTemplates(db); jobs.backfillForeign()
  if (!profile.get().profile.name) profile.importFromPrivateDir(o.privateDir)

  const searchProvider = (): SearchProvider | undefined => {
    const p = settings.get('searchProvider')?.provider
    if (p === 'claude_cli') return o.searchOverride ?? new ClaudeWebSearch()   // free: uses the user's own Claude Code login
    const k = creds.get('brave.apiKey'); return p === 'brave' && k ? new BraveSearch(k, o.http) : undefined
  }
  const emailProvider = (): EmailProvider | undefined => { const k = creds.get('hunter.apiKey'); return settings.get('emailDiscovery')?.provider === 'hunter' && k ? new HunterProvider(k, o.http) : undefined }
  const ai = (): AiProvider => {
    const c = settings.get('ai'); if (!c || c.provider === 'none') throw new AiNotConfiguredError()
    return createProvider({ provider: c.provider, model: c.model, baseUrl: c.baseUrl || undefined, apiKey: creds.get('ai.apiKey') }, o.http)
  }
  const aiConfigured = () => { try { ai(); return true } catch { return false } }

  const discovery = new DiscoveryService({ db, http: o.http, interQueryDelayMs: 300, notify: o.notify }); discovery.seed()
  const company = () => new CompanyService(db, o.http, searchProvider())
  const contacts = () => new ContactsService(db, searchProvider())
  const emailDiscovery = () => new EmailDiscoveryService(db, emailProvider())
  const factory = o.transportFactory ?? (await nodemailerFactory())
  const email = new EmailService(db, settings, creds, factory, { attachmentRoot: o.dataDir })
  const inbox = new InboxService(db, settings, creds, o.imapFactory ?? (await imapflowFactory()))
  const documents = new DocumentsService(db, { dataDir: o.dataDir, templatesRoot: o.templatesRoot, compile: o.compile })
  const applications = new ApplicationsService(db)

  const backupDb = () => {
    const dir = path.join(o.dataDir, 'backups'); const dest = path.join(dir, `careerpilot-${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
    db.backupTo(dest)
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('careerpilot-')).sort(); for (const f of files.slice(0, Math.max(0, files.length - 14))) fs.rmSync(path.join(dir, f))
    return dest
  }
  const shortlistedCompanies = () => db.all<{ company_id: number }>(`SELECT DISTINCT company_id FROM jobs WHERE status IN ('shortlisted','applied') AND company_id IS NOT NULL`).map((r) => r.company_id)
  const tasks: TaskDef[] = [
    { id: 'discovery', label: 'Daily job discovery', defaultSchedule: { type: 'daily', time: '08:00' }, defaultEnabled: true, run: async () => {
      const r = await discovery.run('schedule'); return `${r.status}: ${r.found} found, ${r.created} new, ${r.updated} changed; ` + r.sources.map((s) => `${s.name}=${s.status}`).join(', ') } },
    { id: 'rerank', label: 'Re-rank jobs whose facts changed', defaultSchedule: { type: 'daily', time: '08:30' }, defaultEnabled: true, run: async () => {
      const { profile: p } = profile.get(); let n = 0
      for (const r of db.all<{ id: number }>(`SELECT j.id FROM jobs j LEFT JOIN job_rankings k ON k.job_id=j.id AND k.is_current=1 WHERE j.status NOT IN ('rejected','closed','applied') AND (k.id IS NULL OR (j.change_count>0 AND k.created_at<j.last_seen))`)) {
        try { const h = ranking.heuristicScores(jobs.get(r.id)!, p); ranking.rank(r.id, { scores: h.scores, strengths: h.strengths, gaps: h.gaps, missingSkills: h.missingSkills, scorer: 'heuristic' }); n++ } catch { /* insufficient data */ }
      } return `re-ranked ${n} job(s)` } },
    { id: 'company_research', label: 'Company research for shortlisted jobs', defaultSchedule: { type: 'daily', time: '09:00' }, defaultEnabled: false, run: async () => {
      let ok = 0, skipped = 0; for (const id of shortlistedCompanies()) { try { await company().research(id); ok++ } catch { skipped++ } } return `researched ${ok}, skipped ${skipped} (website missing or blocked)` } },
    { id: 'recruiter_discovery', label: 'Recruiter / HR discovery for shortlisted companies', defaultSchedule: { type: 'daily', time: '09:30' }, defaultEnabled: false, run: async () => {
      if (!searchProvider()) throw new Error('No search provider configured'); let added = 0
      for (const id of shortlistedCompanies()) if (!db.get('SELECT 1 FROM contacts WHERE company_id=?', id)) added += (await contacts().discover(id, null)).added
      return `${added} possible contact(s) added (all require verification)` } },
    { id: 'email_research', label: 'Public professional email research', defaultSchedule: { type: 'daily', time: '10:00' }, defaultEnabled: false, run: async () => {
      let n = 0; for (const id of shortlistedCompanies()) { try { n += (await company().publicEmails(id)).length } catch { /* skip */ } } return `${n} public address(es) recorded` } },
    { id: 'followup_reminders', label: 'Follow-up reminders', defaultSchedule: { type: 'interval', minutes: 60 }, defaultEnabled: true, run: async () => {
      const due = applications.dueFollowUps(); if (due.length) o.notify?.('Follow-ups due', `${due.length} application(s) need a follow-up`); return `${due.length} due` } },
    { id: 'inbox_sync', label: 'Inbox synchronisation (IMAP)', defaultSchedule: { type: 'interval', minutes: 30 }, defaultEnabled: false, run: async () => {
      const r = await inbox.sync(); if (r.replies.length) o.notify?.('New replies', `${r.replies.length} reply(ies) matched to your applications`); return `${r.fetched} fetched, ${r.matched} matched, ${r.unmatched} unmatched` } },
    { id: 'backup', label: 'Database backup', defaultSchedule: { type: 'daily', time: '02:00' }, defaultEnabled: true, run: async () => `backup written: ${path.basename(backupDb())}` }
  ]
  const scheduler = new Scheduler(db, tasks); scheduler.init()

  return { db, settings, creds, jobs, ranking, profile, discovery, company, contacts, emailDiscovery, email, inbox, documents, applications, scheduler, ai, aiConfigured, searchProvider, emailProvider, backupDb, options: o,
    importLegacy: () => importLegacyJobs(db, o.legacyJobsFile ?? '', path.join(o.dataDir, 'imports')),
    close: () => { scheduler.stop(); db.close() } }
}
export type Backend = Awaited<ReturnType<typeof createBackend>>
