import fs from 'node:fs'
import path from 'node:path'
import { Db, j, parseJson, type Row } from '../db/database'
import type { CredentialStore } from '../credentials'
import type { SettingsRepo, smtpSchema } from '../settings'
import type { z } from 'zod'
type SmtpCfg = z.infer<typeof smtpSchema>
import { textToHtml } from './templates'

export interface Transport { sendMail(msg: any): Promise<{ messageId?: string }>; verify(): Promise<unknown> }
export type TransportFactory = (cfg: { host: string; port: number; security: 'ssl' | 'starttls' | 'none'; username: string; password: string }) => Transport

export async function nodemailerFactory(): Promise<TransportFactory> {
  const nm = await import('nodemailer')
  return (c) => nm.createTransport({ host: c.host, port: c.port, secure: c.security === 'ssl', requireTLS: c.security === 'starttls', auth: { user: c.username, pass: c.password },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 }) as unknown as Transport
}

export interface DraftInput {
  to: string; subject: string; bodyText: string; jobId?: number | null; applicationId?: number | null; contactId?: number | null
  documentIds?: number[]; kind?: string; cc?: string
}
const ADDR = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/
const DUPLICATE_WINDOW_DAYS = 30

export class EmailService {
  constructor(private db: Db, private settings: SettingsRepo, private creds: CredentialStore, private factory: TransportFactory, private opts: { attachmentRoot: string; sleep?: (ms: number) => Promise<void>; now?: () => Date } = { attachmentRoot: '' }) {}
  private now() { return this.opts.now?.() ?? new Date() }

  private smtp() {
    const cfg = this.settings.get('smtp'); const password = this.creds.get('smtp.password')
    if (!cfg || !password) throw new Error('SMTP is not configured (Settings > Email). Awaiting your SMTP details and password.')
    return { cfg, password }
  }
  private transport(): { t: Transport; cfg: SmtpCfg } {
    const { cfg, password } = this.smtp(); return { t: this.factory({ host: cfg.host, port: cfg.port, security: cfg.security, username: cfg.username, password }), cfg }
  }

  async testConnection(): Promise<{ ok: true } | { ok: false; error: string }> {
    try { await this.transport().t.verify(); return { ok: true } } catch (e) { return { ok: false, error: this.safe((e as Error).message) } }
  }

  /** Recipient rules. Guessed (pattern) addresses can never be a recipient unless later verified. */
  assertRecipientAllowed(to: string) {
    if (!ADDR.test(to.trim())) throw new Error(`"${to}" is not a valid email address`)
    const known = this.db.get<Row>('SELECT * FROM contact_emails WHERE email=?', to.trim().toLowerCase())
    if (known?.do_not_contact) throw new Error(`${to} is marked do-not-contact`)
    if (known && known.origin === 'pattern_guess' && known.verification !== 'verified') throw new Error(`${to} is a guessed address and has not been verified; it cannot be emailed`)
    if (known && known.verification === 'invalid') throw new Error(`${to} was verified as invalid`)
  }

  createDraft(d: DraftInput): number {
    if (d.to.includes(',') || d.to.includes(';')) throw new Error('one recipient per email (bulk sending is not supported)')
    this.assertRecipientAllowed(d.to)
    if (!d.subject.trim() || !d.bodyText.trim()) throw new Error('subject and body are required')
    if (/\{\{[^}]*\}\}/.test(d.subject + d.bodyText)) throw new Error('the draft still contains an unfilled {{placeholder}}')
    for (const id of d.documentIds ?? []) { const doc = this.db.get<Row>('SELECT * FROM documents WHERE id=?', id); if (!doc) throw new Error(`document ${id} not found`); if (!doc.approved) throw new Error(`document "${doc.title}" is not approved yet; review and approve it before attaching`) }
    const { cfg } = this.smtp0()
    return this.db.run(`INSERT INTO emails(direction,job_id,application_id,contact_id,from_addr,to_addr,cc,subject,body_text,body_html,attachments,status,classification)
      VALUES ('out',?,?,?,?,?,?,?,?,?,?,'draft',?)`, d.jobId ?? null, d.applicationId ?? null, d.contactId ?? null, cfg?.fromEmail ?? null, d.to.trim(), d.cc ?? null, d.subject, d.bodyText,
      textToHtml(d.bodyText), j(d.documentIds ?? []), d.kind ?? 'custom').lastId
  }
  private smtp0() { return { cfg: this.settings.get('smtp') } }

  /** Editing an email returns it to draft: an approval applies only to the exact content approved. */
  update(id: number, patch: { subject?: string; bodyText?: string; to?: string }) {
    const e = this.db.get<Row>('SELECT * FROM emails WHERE id=?', id); if (!e || e.direction !== 'out') throw new Error('draft not found')
    if (e.status === 'sent' || e.status === 'sending') throw new Error('a sent email cannot be edited')
    if (patch.to) this.assertRecipientAllowed(patch.to)
    const body = patch.bodyText ?? e.body_text
    this.db.run(`UPDATE emails SET subject=?, body_text=?, body_html=?, to_addr=?, status='draft', approved_at=NULL, error=NULL WHERE id=?`, patch.subject ?? e.subject, body, textToHtml(body), patch.to ?? e.to_addr, id)
  }

  /** The explicit human approval step. Called only from a user action in the UI. */
  approve(id: number) {
    const e = this.db.get<Row>('SELECT * FROM emails WHERE id=?', id); if (!e || e.direction !== 'out') throw new Error('draft not found')
    if (e.status !== 'draft' && e.status !== 'failed') throw new Error(`email is ${e.status}; only drafts can be approved`)
    this.assertRecipientAllowed(e.to_addr)
    this.db.run(`UPDATE emails SET status='approved', approved_at=? WHERE id=?`, this.now().toISOString(), id)
  }

  private checkLimits(e: Row) {
    const lim = this.settings.get('emailLimits')!; const now = this.now()
    const dayStart = new Date(now); dayStart.setUTCHours(0, 0, 0, 0)
    const sentToday = this.db.get<{ n: number }>(`SELECT COUNT(*) n FROM emails WHERE direction='out' AND status IN ('sent','sending') AND sent_at>=?`, dayStart.toISOString())!.n
    if (sentToday >= lim.dailyLimit) throw new Error(`daily send limit reached (${lim.dailyLimit}). Raise it in Settings > Email if appropriate.`)
    const last = this.db.get<{ t: string }>(`SELECT MAX(sent_at) t FROM emails WHERE direction='out' AND status='sent'`)?.t
    if (last && (now.getTime() - new Date(last).getTime()) / 1000 < lim.minIntervalSeconds) throw new Error(`please wait ${lim.minIntervalSeconds}s between emails`)
    const cutoff = new Date(now.getTime() - DUPLICATE_WINDOW_DAYS * 86400e3).toISOString()
    const dup = this.db.get<Row>(`SELECT id FROM emails WHERE direction='out' AND status='sent' AND lower(to_addr)=lower(?) AND sent_at>=? AND id<>? AND (job_id IS ? ) AND classification NOT IN ('follow_up','interview_follow_up','thank_you')`,
      e.to_addr, cutoff, e.id, e.job_id ?? null)
    if (dup && !['follow_up', 'interview_follow_up', 'thank_you'].includes(e.classification)) throw new Error(`you already emailed ${e.to_addr} about this job in the last ${DUPLICATE_WINDOW_DAYS} days (duplicate-contact protection). Send a follow-up instead.`)
  }

  private safe(msg: string) { const pw = this.creds.get('smtp.password'); return pw ? msg.split(pw).join('***') : msg }

  async send(id: number): Promise<{ status: 'sent' | 'failed'; error?: string }> {
    const e = this.db.get<Row>('SELECT * FROM emails WHERE id=?', id); if (!e || e.direction !== 'out') throw new Error('email not found')
    if (e.status !== 'approved' || !e.approved_at) throw new Error('this email has not been approved by you; approve it first')
    this.assertRecipientAllowed(e.to_addr); this.checkLimits(e)
    const { t, cfg } = this.transport()
    const attachments = parseJson<number[]>(e.attachments, []).map((docId) => {
      const doc = this.db.get<Row>('SELECT * FROM documents WHERE id=?', docId)
      if (!doc?.approved || !doc.pdf_path || !fs.existsSync(doc.pdf_path)) throw new Error(`attachment "${doc?.title ?? docId}" is missing or not approved`)
      const resolved = path.resolve(doc.pdf_path); if (this.opts.attachmentRoot && !resolved.startsWith(path.resolve(this.opts.attachmentRoot))) throw new Error('attachment is outside the application data folder')
      return { filename: path.basename(resolved), path: resolved }
    })
    this.db.run(`UPDATE emails SET status='sending', attempts=attempts+1 WHERE id=?`, id)
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    let lastErr = ''
    let info: { messageId?: string } | null = null
    for (let attempt = 0; attempt < 3 && !info; attempt++) {
      try {
        info = await t.sendMail({ from: { name: cfg.fromName, address: cfg.fromEmail }, to: e.to_addr, cc: e.cc || undefined, replyTo: cfg.replyTo || undefined, subject: e.subject, text: e.body_text, html: e.body_html, attachments })
      } catch (err: any) {
        lastErr = this.safe(String(err?.message ?? err))
        const transient = /ETIMEDOUT|ECONNRESET|ECONNECTION|EAI_AGAIN|ESOCKET|421|450|451|452/.test(`${err?.code ?? ''} ${err?.responseCode ?? ''} ${lastErr}`) && !/auth|535|534|550|553/i.test(lastErr)
        if (!transient || attempt === 2) break
        await sleep(1000 * 2 ** attempt)
      }
    }
    if (info) {
      // Bookkeeping happens outside the retry loop: a DB hiccup after a successful send must never cause a second send.
      this.db.run(`UPDATE emails SET status='sent', sent_at=?, message_id=?, thread_key=COALESCE(thread_key,?), error=NULL WHERE id=?`, this.now().toISOString(), info.messageId ?? null, info.messageId ?? `out-${id}`, id)
      this.db.run('INSERT INTO activity_log(entity,entity_id,action,detail) VALUES (?,?,?,?)', 'email', id, 'sent', JSON.stringify({ to: e.to_addr }))
      if (e.application_id) this.db.run(`UPDATE applications SET outreach_email_id=COALESCE(outreach_email_id,?), updated_at=? WHERE id=?`, id, this.now().toISOString(), e.application_id)
      return { status: 'sent' }
    }
    this.db.run(`UPDATE emails SET status='failed', error=? WHERE id=?`, lastErr, id)
    return { status: 'failed', error: lastErr }
  }

  /** A test email goes only to the configured sender address; the click on "Send test" is the approval. */
  async sendTest(): Promise<{ status: 'sent' | 'failed'; error?: string }> {
    const { cfg } = this.smtp()
    const id = this.createDraft({ to: cfg.fromEmail, subject: 'CareerPilot AI test email', bodyText: 'This is a test message from CareerPilot AI. SMTP is working.', kind: 'custom' })
    this.db.run(`UPDATE emails SET status='approved', approved_at=? WHERE id=?`, this.now().toISOString(), id)
    return this.send(id)
  }

  list(f: { direction?: string; jobId?: number; applicationId?: number; status?: string } = {}) {
    const w: string[] = []; const a: (string | number)[] = []
    if (f.direction) { w.push('direction=?'); a.push(f.direction) } if (f.jobId) { w.push('job_id=?'); a.push(f.jobId) }
    if (f.applicationId) { w.push('application_id=?'); a.push(f.applicationId) } if (f.status) { w.push('status=?'); a.push(f.status) }
    return this.db.all(`SELECT id,direction,status,from_addr,to_addr,subject,sent_at,received_at,error,attempts,job_id,application_id,contact_id,match_confidence,classification FROM emails ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY COALESCE(sent_at,received_at,created_at) DESC LIMIT 500`, ...a)
  }
}
