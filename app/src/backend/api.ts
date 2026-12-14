// The local API: every IPC channel, its zod input schema and its handler. The renderer can reach nothing else.
import fs from 'node:fs'
import { z } from 'zod'
import type { Backend } from './app'
import type { Channel } from '../shared/channels'
import { APPLICATION_STATUSES, CONTACT_RELEVANCE, JOB_STATUSES } from '../shared/domain'
import { SCHEMAS, SECRET_NAMES, type SettingKey } from './settings'
import { aiCompanySummary, aiExtractRequirements, aiInterviewPrep, aiOutreachEmail, aiScoreJob, aiTailorDocument } from './ai/tasks'
import { render } from './email/templates'
import { unsupportedClaims } from './documents/service'
import { parseJson, type Row } from './db/database'
import { scoreSchema } from './ai/tasks'

type Handler = { schema: z.ZodTypeAny; run: (input: any) => unknown | Promise<unknown> }
const id = z.object({ id: z.number().int().positive() })
const none = z.object({}).strict().optional()
const def = <S extends z.ZodTypeAny>(schema: S, run: (i: z.infer<S>) => unknown | Promise<unknown>): Handler => ({ schema, run })

export function buildApi(b: Backend, host: { openExternal(url: string): void }): Record<Channel, Handler> {
  const profile = () => b.profile.get().profile
  const jobBrief = (jobId: number) => { const j = b.jobs.get(jobId); if (!j) throw new Error('job not found'); return j }
  const links = () => Object.values(profile().links).filter(Boolean) as string[]
  const secretFlags = () => Object.fromEntries(SECRET_NAMES.map((n) => [n, b.creds.has(n)]))
  const SECRET = z.enum(SECRET_NAMES)

  const api: Record<Channel, Handler> = {
    'dashboard.summary': def(none, () => {
      const n = (sql: string) => b.db.get<{ n: number }>(sql)!.n
      return {
        totalJobs: n('SELECT COUNT(*) n FROM jobs'), newToday: n(`SELECT COUNT(*) n FROM jobs WHERE date(first_seen)=date('now')`),
        highFit: n(`SELECT COUNT(*) n FROM job_rankings WHERE is_current=1 AND overall>=75 AND vetoed=0`), needsVerification: n(`SELECT COUNT(*) n FROM jobs WHERE status='needs_manual_verification'`),
        inProgress: n(`SELECT COUNT(*) n FROM applications WHERE status NOT IN ('Rejected','No Response','Offer Received','Withdrawn')`),
        followUps: b.applications.dueFollowUps().slice(0, 10), lastRun: b.db.get('SELECT * FROM discovery_runs ORDER BY id DESC LIMIT 1') ?? null,
        recentReplies: b.db.all(`SELECT id,from_addr,subject,received_at,match_confidence,application_id FROM emails WHERE direction='in' ORDER BY received_at DESC LIMIT 5`),
        topJobs: b.jobs.list({ minScore: 60, sort: 'score', limit: 8 }).filter((r) => !r.vetoed),
        automation: b.scheduler.state(), aiConfigured: b.aiConfigured(), smtpConfigured: !!b.settings.get('smtp') && b.creds.has('smtp.password'),
        profileLoaded: !!profile().name
      }
    }),
    'jobs.list': def(z.object({ status: z.enum(JOB_STATUSES).optional(), q: z.string().max(200).optional(), verdict: z.enum(['PASS', 'FAIL', 'FLAG', 'UNVERIFIED']).optional(),
      minScore: z.number().min(0).max(100).optional(), postedWithinDays: z.number().int().min(1).max(365).optional(), scope: z.enum(['pakistan', 'all']).optional(), hideIneligible: z.boolean().optional(), openOnly: z.boolean().optional(), arrangement: z.enum(['onsite', 'hybrid', 'remote']).optional(), source: z.number().int().optional(),
      sort: z.enum(['newest', 'score', 'company']).optional(), limit: z.number().int().max(1000).optional(), offset: z.number().int().min(0).optional() }).optional(), (f) => b.jobs.list(f ?? {})),
    'jobs.get': def(id, ({ id }) => {
      const job = jobBrief(id); const parse = (r: Row | undefined) => r && { ...r, strengths: parseJson(r.strengths, []), gaps: parseJson(r.gaps, []), concerns: parseJson(r.concerns, []), missing_skills: parseJson(r.missing_skills, []),
        location_reasons: parseJson(r.location_reasons, []), location_unverified: parseJson(r.location_unverified, []), hard_reject_reasons: parseJson(r.hard_reject_reasons, []) }
      return { job: { ...job, raw: undefined }, requirements: b.db.all('SELECT kind,skill,origin FROM job_requirements WHERE job_id=? ORDER BY kind,skill', id), evidence: b.db.all('SELECT * FROM job_evidence WHERE job_id=?', id),
        ranking: parse(b.db.get('SELECT * FROM job_rankings WHERE job_id=? AND is_current=1', id)), rankingHistory: b.db.all('SELECT id,created_at,overall,band,scorer,provisional FROM job_rankings WHERE job_id=? ORDER BY id DESC', id),
        verificationLabel: b.ranking.confidence(job), application: b.db.get('SELECT * FROM applications WHERE job_id=?', id) ?? null, documents: b.documents.list(id),
        source: job.source_id ? b.db.get('SELECT name, access FROM sources WHERE id=?', job.source_id) : null, activity: b.db.all(`SELECT ts,action,detail FROM activity_log WHERE entity='job' AND entity_id=? ORDER BY id DESC LIMIT 20`, id) }
    }),
    'jobs.setStatus': def(z.object({ id: z.number().int(), status: z.enum(JOB_STATUSES), reason: z.string().max(300).optional() }), ({ id, status, reason }) => {
      b.jobs.setStatus(id, status, reason); if (status === 'shortlisted') b.applications.create(id, 'Shortlisted'); return true }),
    'jobs.addManual': def(z.object({ title: z.string().min(2).max(200), company: z.string().min(1).max(200), url: z.string().url().optional().or(z.literal('')), description: z.string().max(60000).optional(), location: z.string().max(200).optional(),
      workArrangement: z.enum(['onsite', 'hybrid', 'remote']).optional(), employmentType: z.enum(['full_time', 'part_time', 'contract', 'internship', 'freelance']).optional() }), (i) => {
      let sourceId = b.db.get<{ id: number }>(`SELECT id FROM sources WHERE name='Manual entry'`)?.id
      sourceId ??= b.db.run(`INSERT INTO sources(name,kind,access,note) VALUES ('Manual entry','manual','manual_only','Jobs you added yourself')`).lastId
      return b.jobs.upsert({ ...i, url: i.url || null, evidenceKind: 'unclassified_page', dateSource: null }, sourceId) }),
    'jobs.rank': def(z.object({ id: z.number().int(), scores: z.object({ technical: z.number().min(0).max(100).nullable(), experience: z.number().min(0).max(100).nullable(), career: z.number().min(0).max(100).nullable() }).optional() }), ({ id, scores }) => {
      const job = jobBrief(id); const h = b.ranking.heuristicScores(job, profile())
      return b.ranking.rank(id, scores ? { scores, scorer: 'manual' } : { scores: h.scores, strengths: h.strengths, gaps: h.gaps, missingSkills: h.missingSkills, scorer: 'heuristic' }) }),
    'jobs.aiRank': def(id, async ({ id }) => {
      const job = jobBrief(id); const ai = b.ai(); const r = scoreSchema.parse(await aiScoreJob(ai, { title: job.title, company: job.company_name, description: job.description }, profile().profileText))
      return b.ranking.rank(id, { scores: { technical: r.technical, experience: r.experience, career: r.career }, strengths: r.strengths, gaps: r.gaps, concerns: r.concerns, missingSkills: r.missing_skills, scorer: `ai:${ai.id}` }) }),
    'jobs.extractRequirements': def(id, async ({ id }) => {
      const job = jobBrief(id); if (!job.description) throw new Error('this job has no description to analyse'); const r = await aiExtractRequirements(b.ai(), job.description)
      const kinds = { required: r.required, preferred: r.preferred, nice_to_have: r.nice_to_have, deal_breaker: r.deal_breakers }
      b.db.tx(() => { b.db.run(`DELETE FROM job_requirements WHERE job_id=? AND origin='ai'`, id); for (const [k, list] of Object.entries(kinds)) for (const s of list) b.db.run(`INSERT OR IGNORE INTO job_requirements(job_id,kind,skill,origin) VALUES (?,?,?,'ai')`, id, k, s.toLowerCase()) })
      return kinds }),

    'discovery.run': def(none, () => b.discovery.run('manual')),
    'discovery.runs': def(none, () => ({ runs: b.db.all('SELECT * FROM discovery_runs ORDER BY id DESC LIMIT 30'), sources: b.db.all('SELECT * FROM discovery_run_sources ORDER BY id DESC LIMIT 200') })),
    'discovery.sources': def(none, () => b.db.all('SELECT * FROM sources ORDER BY enabled DESC, name').map((s) => ({ ...s, config: parseJson(s.config, {}) }))),
    'discovery.updateSource': def(z.object({ id: z.number().int(), enabled: z.boolean().optional(), config: z.object({ urls: z.array(z.string().url()).max(50).optional() }).optional() }), ({ id, enabled, config }) => {
      const s = b.db.get<Row>('SELECT * FROM sources WHERE id=?', id); if (!s) throw new Error('source not found')
      if (enabled && s.access !== 'open') throw new Error(`${s.name} cannot be enabled: ${s.note}`)
      b.db.run('UPDATE sources SET enabled=COALESCE(?,enabled), config=COALESCE(?,config) WHERE id=?', enabled === undefined ? null : enabled ? 1 : 0, config ? JSON.stringify(config) : null, id); return true }),
    'discovery.queries': def(none, () => b.db.all('SELECT * FROM search_queries ORDER BY id')),
    'discovery.addQuery': def(z.object({ query: z.string().min(2).max(100), location: z.string().max(60).default('') }), ({ query, location }) => b.db.run('INSERT OR IGNORE INTO search_queries(query,location,category) VALUES (?,?,?)', query, location, 'custom').lastId),
    'discovery.removeQuery': def(id, ({ id }) => b.db.run('DELETE FROM search_queries WHERE id=?', id).changes),

    'company.list': def(none, () => b.db.all(`SELECT c.id,c.name,c.website,c.verified_at,(SELECT COUNT(*) FROM jobs j WHERE j.company_id=c.id) AS jobs, (SELECT COUNT(*) FROM contacts k WHERE k.company_id=c.id) AS contacts FROM companies c ORDER BY jobs DESC, name LIMIT 500`)),
    'company.get': def(id, ({ id }) => b.company().report(id)),
    'company.setWebsite': def(z.object({ id: z.number().int(), url: z.string().url() }), ({ id, url }) => { b.company().setWebsite(id, url); return true }),
    'company.setLinkedIn': def(z.object({ id: z.number().int(), url: z.string().url() }), ({ id, url }) => { b.company().setLinkedIn(id, url); return true }),
    'company.suggestWebsite': def(id, ({ id }) => b.company().suggestWebsite(id)),
    'company.suggestLinkedIn': def(id, ({ id }) => b.company().suggestLinkedIn(id)),
    /** One click: find the website if missing, read it, collect public emails, search public recruiter/HR profiles. Every step reports on its own. */
    'company.autoResearch': def(id, async ({ id }) => {
      const out: { website: string | null; websiteFound: boolean; facts: number; emails: number; contacts: number; steps: { step: string; ok: boolean; note: string }[]; candidates: unknown[] } = { website: null, websiteFound: false, facts: 0, emails: 0, contacts: 0, steps: [], candidates: [] }
      const step = async (name: string, fn: () => Promise<string>) => { try { out.steps.push({ step: name, ok: true, note: await fn() }) } catch (e) { out.steps.push({ step: name, ok: false, note: (e as Error).message }) } }
      let site = (b.db.get<{ website: string | null }>('SELECT website FROM companies WHERE id=?', id))?.website ?? null
      if (!site) await step('Find official website', async () => {
        const hits = await b.company().suggestWebsite(id); out.candidates = hits
        if (!hits.length) return 'No website in the search results. Paste it on the Company page.'
        b.company().setWebsite(id, hits[0].url); site = hits[0].url; out.websiteFound = true; return `Used ${hits[0].url} (top public search match for the company name; change it on the Company page if wrong).`
      })
      out.website = site
      if (site) {
        await step('Read website facts', async () => { const r = await b.company().research(id); out.facts = r.facts; return `${r.facts} facts recorded${r.careersUrl ? `, careers page ${r.careersUrl}` : ''}` })
        await step('Collect public emails', async () => { const e = await b.company().publicEmails(id); out.emails = e.length; return e.length ? `${e.length} address(es) shown on the company's own pages` : 'No email addresses are published on its contact/careers pages.' })
      }
      await step('Search recruiters, HR and engineering leads', async () => { const r = await b.contacts().discover(id, null); out.contacts = r.added; return r.added ? `${r.added} public LinkedIn profile(s) found; check them before use` : 'No public profiles found.' })
      return out
    }),
    'company.research': def(id, ({ id }) => b.company().research(id)),
    'company.publicEmails': def(id, ({ id }) => b.company().publicEmails(id)),
    'company.summarize': def(id, async ({ id }) => {
      const rep = b.company().report(id); if (!rep?.verifiedFacts.length) throw new Error('Research the company first: there are no verified facts to summarise.')
      const r = await aiCompanySummary(b.ai(), rep.verifiedFacts.map((f: Row) => `${f.field}: ${f.value} (source ${f.source_url})`).join('\n'), profile().profileText)
      b.db.run('UPDATE companies SET ai_summary=?, ai_relevance=? WHERE id=?', r.summary, r.relevance, id); return r }),

    'contacts.list': def(z.object({ companyId: z.number().int().optional() }).optional(), (i) => b.contacts().list(i?.companyId)),
    'contacts.discover': def(z.object({ companyId: z.number().int(), jobId: z.number().int().nullable().optional() }), ({ companyId, jobId }) => b.contacts().discover(companyId, jobId ?? null)),
    'contacts.addManual': def(z.object({ companyId: z.number().int(), jobId: z.number().int().nullable().optional(), fullName: z.string().min(2).max(120), title: z.string().max(120).nullable().optional(), department: z.string().max(120).nullable().optional(),
      linkedinUrl: z.string().max(300).nullable().optional(), relevance: z.enum(CONTACT_RELEVANCE).optional(), evidenceUrl: z.string().url().nullable().optional(), note: z.string().max(500).nullable().optional() }), (i) => b.contacts().addManual(i)),
    'contacts.confirm': def(z.object({ id: z.number().int(), relevance: z.enum(CONTACT_RELEVANCE), evidenceUrl: z.string().url().nullable(), note: z.string().max(500) }), (i) => { b.contacts().confirm(i.id, i.relevance, i.evidenceUrl, i.note); return true }),
    'contacts.delete': def(id, ({ id }) => b.db.run('DELETE FROM contacts WHERE id=?', id).changes),

    'emails.list': def(z.object({ companyId: z.number().int().optional(), contactId: z.number().int().optional() }).optional(), (i) => b.db.all(
      `SELECT e.*, c.full_name FROM contact_emails e LEFT JOIN contacts c ON c.id=e.contact_id WHERE (? IS NULL OR e.company_id=? OR c.company_id=?) AND (? IS NULL OR e.contact_id=?) ORDER BY e.id DESC LIMIT 500`,
      i?.companyId ?? null, i?.companyId ?? null, i?.companyId ?? null, i?.contactId ?? null, i?.contactId ?? null)),
    'emails.discover': def(z.object({ companyId: z.number().int() }), async ({ companyId }) => b.emailProvider() ? b.emailDiscovery().discoverForCompany(companyId) : { added: (await b.company().publicEmails(companyId)).length, provider: 'public pages' }),
    'emails.verify': def(id, ({ id }) => b.emailDiscovery().verify(id)),
    'emails.addManual': def(z.object({ email: z.string().max(200), contactId: z.number().int().nullable().optional(), companyId: z.number().int().nullable().optional(), sourceUrl: z.string().url().nullable().optional() }), (i) => b.emailDiscovery().addManual(i)),
    'emails.suggestPatterns': def(z.object({ contactId: z.number().int() }), ({ contactId }) => b.emailDiscovery().suggestPatterns(contactId)),
    'emails.exportCsv': def(none, () => b.emailDiscovery().exportVerifiedCsv()),

    'mail.templates': def(none, () => b.db.all('SELECT * FROM email_templates ORDER BY builtin DESC, name')),
    'mail.saveTemplate': def(z.object({ id: z.number().int().optional(), name: z.string().min(2).max(80), kind: z.enum(['recruiter_outreach', 'job_application', 'follow_up', 'interview_follow_up', 'thank_you', 'custom']), subject: z.string().min(1).max(200), body: z.string().min(1).max(10000) }), (t) =>
      t.id ? (b.db.run('UPDATE email_templates SET name=?,kind=?,subject=?,body_text=? WHERE id=? AND builtin=0', t.name, t.kind, t.subject, t.body, t.id), t.id)
           : b.db.run('INSERT INTO email_templates(name,kind,subject,body_text) VALUES (?,?,?,?)', t.name, t.kind, t.subject, t.body).lastId),
    'mail.compose': def(z.object({ templateId: z.number().int(), jobId: z.number().int().optional(), contactId: z.number().int().optional(), extra: z.record(z.string(), z.string()).optional() }), ({ templateId, jobId, contactId, extra }) => {
      const t = b.db.get<Row>('SELECT * FROM email_templates WHERE id=?', templateId); if (!t) throw new Error('template not found')
      const job = jobId ? jobBrief(jobId) : null; const contact = contactId ? b.db.get<Row>('SELECT * FROM contacts WHERE id=?', contactId) : null
      const app = jobId ? b.db.get<Row>('SELECT applied_at FROM applications WHERE job_id=?', jobId) : null
      const vars: Record<string, string | undefined> = { recipient_name: contact?.full_name?.split(' ')[0], company: job?.company_name, job_title: job?.title, candidate_name: profile().name ?? undefined, links: links().join('\n') || undefined,
        applied_date: app?.applied_at?.slice(0, 10), ...extra }
      return { subject: render(t.subject, vars), body: render(t.body_text, vars), kind: t.kind } }),
    'mail.aiDraft': def(z.object({ jobId: z.number().int(), contactId: z.number().int() }), async ({ jobId, contactId }) => {
      const job = jobBrief(jobId); const c = b.db.get<Row>('SELECT * FROM contacts WHERE id=?', contactId); if (!c) throw new Error('contact not found')
      const co = job.company_id ? b.company().report(job.company_id) : null
      return aiOutreachEmail(b.ai(), { profileText: profile().profileText, job: { title: job.title, company: job.company_name, description: job.description }, contact: { name: c.full_name, title: c.title, relevance: c.relevance }, companySummary: co?.company.ai_summary ?? co?.company.description ?? null, links: links() }) }),
    'mail.createDraft': def(z.object({ to: z.string().max(200), subject: z.string().max(300), bodyText: z.string().max(20000), jobId: z.number().int().nullable().optional(), applicationId: z.number().int().nullable().optional(),
      contactId: z.number().int().nullable().optional(), documentIds: z.array(z.number().int()).max(5).optional(), kind: z.string().max(40).optional() }), (i) => b.email.createDraft(i)),
    'mail.update': def(z.object({ id: z.number().int(), subject: z.string().max(300).optional(), bodyText: z.string().max(20000).optional(), to: z.string().max(200).optional() }), ({ id, ...p }) => { b.email.update(id, p); return true }),
    'mail.approve': def(id, ({ id }) => { b.email.approve(id); return true }),
    'mail.send': def(id, ({ id }) => b.email.send(id)),
    'mail.testConnection': def(none, () => b.email.testConnection()),
    'mail.sendTest': def(none, () => b.email.sendTest()),
    'mail.history': def(z.object({ direction: z.enum(['in', 'out']).optional(), jobId: z.number().int().optional(), applicationId: z.number().int().optional(), status: z.string().max(20).optional() }).optional(), (f) => b.email.list(f ?? {})),
    'mail.sync': def(none, () => b.inbox.sync()),
    'mail.link': def(z.object({ emailId: z.number().int(), applicationId: z.number().int() }), ({ emailId, applicationId }) => { b.inbox.linkManually(emailId, applicationId); return true }),

    'documents.list': def(z.object({ jobId: z.number().int() }), ({ jobId }) => b.documents.list(jobId)),
    'documents.get': def(id, ({ id }) => b.documents.get(id)),
    'documents.generate': def(z.object({ jobId: z.number().int(), kind: z.enum(['cv', 'cover_letter']), useAi: z.boolean() }), async ({ jobId, kind, useAi }) => {
      const master = b.documents.masterTex(kind); if (!useAi) return b.documents.saveVersion(jobId, kind, master, { changes: ['Copied from master (no tailoring)'] })
      const job = jobBrief(jobId); const r = await aiTailorDocument(b.ai(), kind, { masterTex: master, profileText: profile().profileText, job: { title: job.title, company: job.company_name, description: job.description } })
      return b.documents.saveVersion(jobId, kind, r.tex, { warnings: unsupportedClaims(r.tex, master, profile().profileText), changes: r.changes }) }),
    'documents.edit': def(z.object({ id: z.number().int(), tex: z.string().max(400000) }), ({ id, tex }) => { b.documents.edit(id, tex); return true }),
    'documents.build': def(id, ({ id }) => b.documents.build(id)),
    'documents.approve': def(id, ({ id }) => { b.documents.approve(id); return true }),
    'documents.pdf': def(id, ({ id }) => { const d = b.documents.get(id); if (!d?.pdf_path || !fs.existsSync(d.pdf_path)) throw new Error('no PDF built yet'); return fs.readFileSync(d.pdf_path).toString('base64') }),
    'documents.export': def(id, ({ id }) => { const d = b.documents.get(id); if (!d?.pdf_path) throw new Error('no PDF built yet'); return { path: d.pdf_path, name: `${d.title.replace(/[^\w.-]+/g, '_')}.pdf` } }),

    'applications.list': def(z.object({ status: z.enum(APPLICATION_STATUSES).optional(), q: z.string().max(100).optional() }).optional(), (f) => b.applications.list(f ?? {})),
    'applications.create': def(z.object({ jobId: z.number().int(), status: z.enum(APPLICATION_STATUSES).optional() }), ({ jobId, status }) => b.applications.create(jobId, status)),
    'applications.get': def(id, ({ id }) => b.applications.detail(id)),
    'applications.setStatus': def(z.object({ id: z.number().int(), status: z.enum(APPLICATION_STATUSES), note: z.string().max(500).optional() }), ({ id, status, note }) => { b.applications.setStatus(id, status, note); return true }),
    'applications.update': def(z.object({ id: z.number().int(), notes: z.string().max(10000).optional(), applicationUrl: z.string().url().optional(), contactId: z.number().int().nullable().optional(), cvDocumentId: z.number().int().nullable().optional(), coverDocumentId: z.number().int().nullable().optional() }), ({ id, ...p }) => { b.applications.update(id, p); return true }),
    'applications.addFollowUp': def(z.object({ id: z.number().int(), dueAt: z.string().min(8), note: z.string().max(300).optional() }), ({ id, dueAt, note }) => b.applications.setFollowUp(id, dueAt, note)),
    'applications.completeFollowUp': def(id, ({ id }) => { b.applications.completeFollowUp(id); return true }),
    'applications.addInterview': def(z.object({ id: z.number().int(), scheduledAt: z.string().nullable().optional(), kind: z.string().max(60).optional(), location: z.string().max(200).optional(), interviewers: z.string().max(300).optional(), notes: z.string().max(2000).optional() }), ({ id, ...i }) => b.applications.addInterview(id, i)),
    'applications.completeInterview': def(z.object({ id: z.number().int(), outcome: z.string().max(1000).optional() }), ({ id, outcome }) => { b.applications.completeInterview(id, outcome); return true }),
    'applications.addAssessment': def(z.object({ id: z.number().int(), dueAt: z.string().nullable().optional(), details: z.string().max(3000).optional() }), ({ id, ...a }) => b.applications.addAssessment(id, a)),
    'applications.analytics': def(none, () => b.applications.analytics()),
    'applications.interviewPrep': def(z.object({ jobId: z.number().int() }), async ({ jobId }) => { const j = jobBrief(jobId); return aiInterviewPrep(b.ai(), { job: { title: j.title, company: j.company_name, description: j.description }, profileText: profile().profileText }) }),

    'automation.state': def(none, () => b.scheduler.state()),
    'automation.configure': def(z.object({ id: z.string(), enabled: z.boolean().optional(), schedule: z.union([z.object({ type: z.literal('daily'), time: z.string() }), z.object({ type: z.literal('interval'), minutes: z.number().int() })]).optional() }), ({ id, ...p }) => { b.scheduler.configure(id, p); return true }),
    'automation.run': def(z.object({ id: z.string() }), ({ id }) => b.scheduler.runTask(id, 'manual')),
    'automation.history': def(none, () => b.scheduler.history()),

    'settings.get': def(none, () => ({ smtp: b.settings.get('smtp'), imap: b.settings.get('imap'), ai: b.settings.get('ai'), emailLimits: b.settings.get('emailLimits'), searchProvider: b.settings.get('searchProvider'), emailDiscovery: b.settings.get('emailDiscovery'),
      secrets: secretFlags(), templatesRoot: b.options.templatesRoot, dataDir: b.options.dataDir, privateDir: b.options.privateDir })),
    'settings.save': def(z.object({ key: z.enum(Object.keys(SCHEMAS) as [SettingKey, ...SettingKey[]]), value: z.unknown() }), ({ key, value }) => b.settings.set(key, value)),
    'settings.setSecret': def(z.object({ name: SECRET, value: z.string().min(1).max(500) }), ({ name, value }) => { b.creds.set(name, value); return true }),
    'settings.deleteSecret': def(z.object({ name: SECRET }), ({ name }) => { b.creds.delete(name); return true }),
    'settings.testAi': def(none, async () => { const t = await b.ai().complete({ messages: [{ role: 'user', content: 'Reply with the single word: ok' }], maxTokens: 10 }); return { ok: true, reply: t.slice(0, 40) } }),

    'profile.status': def(none, () => { const p = b.profile.get().profile as any
      const items = [{ id: 'skills', ok: (p.primarySkills?.length ?? 0) > 0, label: 'Add your main skills' }, { id: 'titles', ok: (p.targetTitles?.length ?? 0) > 0, label: 'Add the job titles you want' }, { id: 'years', ok: p.yearsExperience != null, label: 'Add years of experience' }]
      return { ready: items.every((i) => i.ok), items } }),
    // ---- Apply Hub: everything needed to apply to one job, in one place. Nothing is sent without the user's approval of the exact email. ----
    'jobs.rescore': def(none, () => b.ranking.rescoreProvisional(profile())),
    'apply.queue': def(none, () => b.db.all(`SELECT j.id, j.title, j.company_name, j.status, a.status AS app_status, a.id AS app_id,
        (SELECT r.overall FROM job_rankings r WHERE r.job_id=j.id AND r.is_current=1 ORDER BY r.id DESC LIMIT 1) AS score,
        EXISTS(SELECT 1 FROM documents d WHERE d.job_id=j.id AND d.kind='cv' AND d.approved=1) AS cv_ok,
        EXISTS(SELECT 1 FROM documents d WHERE d.job_id=j.id AND d.kind='cover_letter' AND d.approved=1) AS cover_ok,
        (SELECT COUNT(*) FROM contacts k WHERE k.company_id=j.company_id) AS contacts,
        (SELECT status FROM emails e WHERE e.job_id=j.id AND e.direction='out' ORDER BY e.id DESC LIMIT 1) AS mail_status
      FROM jobs j LEFT JOIN applications a ON a.job_id=j.id
      WHERE j.status='shortlisted' OR a.id IS NOT NULL ORDER BY (a.status IN ('Applied','Rejected','Withdrawn','No Response')) , j.id DESC LIMIT 300`)),
    'apply.package': def(z.object({ jobId: z.number().int() }), ({ jobId }) => {
      const j = jobBrief(jobId); const co = j.company_id ? b.db.get<Row>('SELECT * FROM companies WHERE id=?', j.company_id) : null
      const app = b.db.get<Row>('SELECT * FROM applications WHERE job_id=?', jobId)
      const docs = b.documents.list(jobId) as Row[]; const latest = (k: string) => docs.filter((d) => d.kind === k).sort((a, c) => c.version - a.version)
      const best = (k: string) => latest(k).find((d) => d.approved) ?? latest(k)[0] ?? null
      const contacts = j.company_id ? b.db.all<Row>(`SELECT id,full_name,title,linkedin_url,relevance,evidence_url FROM contacts WHERE company_id=? ORDER BY CASE relevance WHEN 'confirmed_recruiter' THEN 0 WHEN 'confirmed_job_poster' THEN 0 WHEN 'company_hr' THEN 1 WHEN 'senior_technical' THEN 2 ELSE 3 END, full_name`, j.company_id) : []
      const emails = j.company_id ? b.db.all<Row>(`SELECT e.id,e.email,e.origin,e.verification,e.source_url,e.contact_id,k.full_name FROM contact_emails e LEFT JOIN contacts k ON k.id=e.contact_id WHERE e.company_id=? AND COALESCE(e.do_not_contact,0)=0 AND e.verification IS NOT 'invalid' AND (e.origin!='pattern_guess' OR e.verification='verified') ORDER BY (e.verification='verified') DESC, e.id`, j.company_id) : []
      const HIRING = /^(careers?|jobs?|hr|recruit(ment|er|ing)?|talent|hiring|people|apply|work)@/i; const NOT_HIRING = /^(investor|ir|press|media|pr|sales|support|billing|legal|privacy|abuse|noreply|no-reply|webmaster|marketing|accounts?)\b/i
      for (const e of emails) (e as Row).hiring = HIRING.test(e.email) ? 1 : 0
      emails.sort((x, y) => Number(NOT_HIRING.test(x.email)) - Number(NOT_HIRING.test(y.email)) || Number(y.hiring) - Number(x.hiring))
      const mails = b.email.list({ jobId }) as Row[]
      const cv = best('cv'), cover = best('cover_letter'); const draft = mails.find((m) => m.direction === 'out' && m.status !== 'sent' && m.status !== 'failed') ?? null; const sent = mails.find((m) => m.direction === 'out' && m.status === 'sent') ?? null
      const applyLinks = [j.application_url && { label: 'Apply link', url: j.application_url, kind: 'apply' }, j.url && j.url !== j.application_url && { label: 'Job posting', url: j.url, kind: 'posting' }, co?.careers_url && { label: 'Company careers page', url: co.careers_url, kind: 'careers' }].filter(Boolean)
      const steps = [
        { id: 'app', label: 'Application record created', done: !!app },
        { id: 'cv', label: 'CV tailored, built and approved', done: !!cv?.approved, hint: cv ? (cv.pdf_path ? 'Review the PDF and approve it' : 'Build the PDF') : 'Not created yet' },
        { id: 'cover', label: 'Cover letter tailored, built and approved', done: !!cover?.approved, hint: cover ? (cover.pdf_path ? 'Review the PDF and approve it' : 'Build the PDF') : 'Not created yet' },
        { id: 'contact', label: 'HR / recruiter or company email found', done: contacts.length > 0 || emails.length > 0, hint: 'Run "Prepare everything" to search public sources' },
        { id: 'draft', label: 'Email drafted with CV and cover letter attached', done: !!draft || !!sent },
        { id: 'sent', label: 'Email sent (after your approval)', done: !!sent },
        { id: 'applied', label: 'Marked as applied', done: app?.status === 'Applied' || ['Recruiter Contacted', 'Assessment Received', 'Interview Scheduled', 'Interview Completed', 'Offer Received'].includes(app?.status) }]
      return { job: { id: j.id, title: j.title, company_name: j.company_name, location: j.location, posted_date: j.posted_date, status: j.status, source: j.source_name ?? null }, company: co && { id: co.id, name: co.name, website: co.website, linkedin_url: co.linkedin_url, careers_url: co.careers_url },
        applyLinks, contacts, emails, application: app ?? null, cv, cover, draft, sent, steps, smtpReady: !!(b.settings.get('smtp') && b.creds.has('smtp.password')) } }),
    'apply.prepare': def(z.object({ jobId: z.number().int(), research: z.boolean().optional() }), async ({ jobId, research }) => {
      const j = jobBrief(jobId); const log: { step: string; ok: boolean; note: string }[] = []
      const step = async (name: string, fn: () => Promise<string>) => { try { log.push({ step: name, ok: true, note: await fn() }) } catch (e) { log.push({ step: name, ok: false, note: (e as Error).message }) } }
      if (!b.db.get('SELECT 1 FROM applications WHERE job_id=?', jobId)) await step('Create application record', async () => { b.applications.create(jobId); return 'Created' })
      for (const kind of ['cv', 'cover_letter'] as const) {
        const label = kind === 'cv' ? 'CV' : 'Cover letter'; const docs = (b.documents.list(jobId) as Row[]).filter((d) => d.kind === kind)
        let docId: number | null = docs.sort((a, c) => c.version - a.version)[0]?.id ?? null
        if (docId === null) await step(`${label}: create`, async () => {
          const master = b.documents.masterTex(kind); let how = 'copied from your master template'
          try { const jb = j; const r = await aiTailorDocument(b.ai(), kind, { masterTex: master, profileText: profile().profileText, job: { title: jb.title, company: jb.company_name, description: jb.description } })
            docId = b.documents.saveVersion(jobId, kind, r.tex, { warnings: unsupportedClaims(r.tex, master, profile().profileText), changes: r.changes }); how = 'tailored to this job with AI (check the flagged claims)' }
          catch (e) { const why = (e as Error).message.slice(0, 140); docId = b.documents.saveVersion(jobId, kind, master, { changes: [`Copied from master: AI tailoring unavailable (${why})`] }); how = `copied from your master template, NOT tailored (AI unavailable: ${why}). Use Tailor with AI in CV & Cover Letter once an AI provider works` }
          return `Created: ${how}` })
        const d = docId ? b.documents.get(docId) : null
        if (d && !d.pdf_path) await step(`${label}: build PDF`, async () => { const r = await b.documents.build(d.id); if (!r.ok) throw new Error(`build failed: ${r.log.slice(-200)}`); return `${r.pages} page(s) built. Open it, check it, and approve it.` })
      }
      if (research !== false && j.company_id) {
        const have = b.db.get<{ n: number }>(`SELECT (SELECT COUNT(*) FROM contacts WHERE company_id=?) + (SELECT COUNT(*) FROM contact_emails WHERE company_id=?) n`, j.company_id, j.company_id)!.n
        if (!have) { const r: any = await api['company.autoResearch'].run({ id: j.company_id }); for (const s of r.steps) log.push({ step: `Research: ${s.step}`, ok: s.ok, note: s.note }) }
        else log.push({ step: 'Research', ok: true, note: 'Contacts or emails already recorded for this company.' })
      }
      return { log } }),
    'apply.draftEmail': def(z.object({ jobId: z.number().int(), to: z.string().max(200), contactId: z.number().int().nullable().optional() }), ({ jobId, to, contactId }) => {
      const j = jobBrief(jobId); const docs = (b.documents.list(jobId) as Row[]).filter((d) => d.approved && d.pdf_path); const pick = (k: string) => docs.filter((d) => d.kind === k).sort((a, c) => c.version - a.version)[0]
      const cv = pick('cv'), cover = pick('cover_letter'); if (!cv) throw new Error('Approve the CV first: only approved PDFs can be attached.')
      const app = { id: b.applications.create(jobId).id }   // returns the existing record when there is one
      const contact = contactId ? b.db.get<Row>('SELECT full_name FROM contacts WHERE id=?', contactId) : null; const name = profile().name ?? ''
      const attached = cover ? 'my CV and cover letter' : 'my CV'; const lk = links()
      const body = `Dear ${contact?.full_name ? contact.full_name.split(' ')[0] : 'Hiring Team'},\n\nPlease find attached ${attached} for the ${j.title} position at ${j.company_name}. I would welcome the chance to discuss how I can contribute.\n\nKind regards,\n${name}${lk.length ? `\n${lk.join('\n')}` : ''}`
      const id = b.email.createDraft({ to, subject: `Application for ${j.title}${name ? ` - ${name}` : ''}`, bodyText: body, jobId, applicationId: app.id, contactId: contactId ?? null, documentIds: [cv.id, cover?.id].filter(Boolean) as number[], kind: 'job_application' })
      return { id } }),
    'search.all': def(z.object({ q: z.string().min(1).max(80) }), ({ q }) => { const like = `%${q.replace(/[%_]/g, '')}%`
      return { jobs: b.db.all(`SELECT id,title,company_name FROM jobs WHERE title LIKE ? OR company_name LIKE ? OR location LIKE ? ORDER BY first_seen DESC LIMIT 8`, like, like, like),
        companies: b.db.all(`SELECT id,name FROM companies WHERE name LIKE ? ORDER BY name LIMIT 6`, like),
        contacts: b.db.all(`SELECT k.id,k.full_name,k.title,k.company_id,c.name AS company FROM contacts k LEFT JOIN companies c ON c.id=k.company_id WHERE k.full_name LIKE ? OR k.title LIKE ? LIMIT 6`, like, like),
        applications: b.db.all(`SELECT a.id,j.title,j.company_name,a.status FROM applications a JOIN jobs j ON j.id=a.job_id WHERE j.title LIKE ? OR j.company_name LIKE ? LIMIT 6`, like, like) } }),
    'profile.get': def(none, () => ({ ...b.profile.get(), profile: { ...b.profile.get().profile, profileText: undefined } })),
    'profile.save': def(z.object({ yearsExperience: z.number().min(0).max(60).nullable().optional(), targetTitles: z.array(z.string().max(80)).max(40).optional(), primarySkills: z.array(z.string().max(60)).max(80).optional(), secondarySkills: z.array(z.string().max(60)).max(80).optional() }), (p) => {
      const cur = b.profile.get(); b.profile.save({ ...cur.profile, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) }, cur.behavioralPending); b.ranking.rescoreProvisional(profile()); return true }),
    'profile.import': def(none, () => b.profile.importFromPrivateDir(b.options.privateDir)),

    'system.info': def(none, () => ({ version: '0.1.0', dataDir: b.options.dataDir, db: b.db.integrityCheck(), jobs: b.db.get<{ n: number }>('SELECT COUNT(*) n FROM jobs')!.n })),
    'system.backup': def(none, () => ({ path: b.backupDb() })),
    'system.backups': def(none, () => { const d = `${b.options.dataDir}/backups`; return fs.existsSync(d) ? fs.readdirSync(d).sort().reverse() : [] }),
    'system.importLegacy': def(none, () => { if (!b.options.legacyJobsFile) throw new Error('legacy jobs file not found'); return b.importLegacy() }),
    'system.openExternal': def(z.object({ url: z.string().url() }), ({ url }) => { if (!/^https?:\/\//.test(url)) throw new Error('only http(s) links can be opened'); host.openExternal(url); return true })
  }
  return api
}

export async function dispatch(api: Record<string, Handler>, channel: string, payload: unknown): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const h = Object.prototype.hasOwnProperty.call(api, channel) ? api[channel] : undefined
  if (!h) return { ok: false, error: `unknown channel` }
  const parsed = h.schema.safeParse(payload)
  if (!parsed.success) return { ok: false, error: `invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'value'} ${i.message}`).join('; ')}` }
  try { return { ok: true, data: (await h.run(parsed.data)) ?? null } } catch (e) { return { ok: false, error: (e as Error).message } }
}
