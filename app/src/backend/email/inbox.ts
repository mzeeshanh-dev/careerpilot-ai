// Inbound mail via IMAP (SMTP cannot read mail). Matching is conservative: only message-id threading is "certain";
// sender-address matches are "probable"; everything else is unmatched and can be linked manually.
import { Db, nowIso, type Row } from '../db/database'
import type { CredentialStore } from '../credentials'
import type { SettingsRepo } from '../settings'

export interface InboundMessage { uid: number; messageId: string | null; inReplyTo: string | null; references: string[]; from: string; to: string; subject: string; text: string; date: Date | null }
export interface ImapSource { fetchSince(lastUid: number): Promise<InboundMessage[]> }
export type ImapFactory = (cfg: { host: string; port: number; security: 'ssl' | 'starttls' | 'none'; username: string; password: string }) => ImapSource

export async function imapflowFactory(): Promise<ImapFactory> {
  const { ImapFlow } = await import('imapflow'); const { simpleParser } = await import('mailparser')
  return (c) => ({
    async fetchSince(lastUid) {
      const client = new ImapFlow({ host: c.host, port: c.port, secure: c.security === 'ssl', doSTARTTLS: c.security === 'starttls' ? true : undefined, auth: { user: c.username, pass: c.password }, logger: false })
      await client.connect(); const out: InboundMessage[] = []
      try {
        const lock = await client.getMailboxLock('INBOX')
        try {
          for await (const m of client.fetch(`${lastUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
            if (m.uid <= lastUid) continue
            const p = await simpleParser(m.source as Buffer)
            out.push({ uid: m.uid, messageId: p.messageId ?? null, inReplyTo: p.inReplyTo ?? null, references: Array.isArray(p.references) ? p.references : p.references ? [p.references] : [],
              from: p.from?.value?.[0]?.address?.toLowerCase() ?? '', to: p.to && !Array.isArray(p.to) ? (p.to.value[0]?.address ?? '') : '', subject: p.subject ?? '', text: (p.text ?? '').slice(0, 20000), date: p.date ?? null })
          }
        } finally { lock.release() }
      } finally { await client.logout().catch(() => {}) }
      return out
    }
  })
}

export class InboxService {
  constructor(private db: Db, private settings: SettingsRepo, private creds: CredentialStore, private factory: ImapFactory) {}

  match(m: InboundMessage): { applicationId: number | null; jobId: number | null; contactId: number | null; confidence: 'certain' | 'probable' | 'none'; threadKey: string | null } {
    const ids = [m.inReplyTo, ...m.references].filter(Boolean) as string[]
    for (const id of ids) {
      const out = this.db.get<Row>(`SELECT * FROM emails WHERE direction='out' AND message_id=?`, id)
      if (out) return { applicationId: out.application_id, jobId: out.job_id, contactId: out.contact_id, confidence: 'certain', threadKey: out.thread_key ?? out.message_id }
    }
    const addr = m.from.toLowerCase()
    const sent = this.db.get<Row>(`SELECT * FROM emails WHERE direction='out' AND status='sent' AND lower(to_addr)=? ORDER BY sent_at DESC LIMIT 1`, addr)
    if (sent) return { applicationId: sent.application_id, jobId: sent.job_id, contactId: sent.contact_id, confidence: 'probable', threadKey: sent.thread_key }
    const c = this.db.get<Row>(`SELECT contact_id FROM contact_emails WHERE email=? AND contact_id IS NOT NULL`, addr)
    if (c) return { applicationId: null, jobId: null, contactId: c.contact_id, confidence: 'probable', threadKey: null }
    return { applicationId: null, jobId: null, contactId: null, confidence: 'none', threadKey: null }
  }

  ingest(m: InboundMessage): number | null {
    if (m.messageId && this.db.get('SELECT 1 FROM emails WHERE message_id=?', m.messageId)) return null   // idempotent
    const x = this.match(m)
    return this.db.run(`INSERT INTO emails(direction,message_id,in_reply_to,thread_key,job_id,application_id,contact_id,from_addr,to_addr,subject,body_text,status,received_at,match_confidence)
      VALUES ('in',?,?,?,?,?,?,?,?,?,?,'received',?,?)`, m.messageId, m.inReplyTo, x.threadKey ?? m.messageId, x.jobId, x.applicationId, x.contactId, m.from, m.to, m.subject, m.text,
      (m.date ?? new Date()).toISOString(), x.confidence).lastId
  }

  async sync(): Promise<{ fetched: number; matched: number; unmatched: number; replies: number[] }> {
    const cfg = this.settings.get('imap'); const pw = this.creds.get('imap.password')
    if (!cfg || !pw) throw new Error('Incoming mail (IMAP) is not configured. SMTP only sends; add IMAP details in Settings > Email to sync replies.')
    const last = Number(this.settings.raw('imap.lastUid', 0)) || 0
    const msgs = await this.factory({ ...cfg, password: pw }).fetchSince(last)
    let matched = 0, unmatched = 0; const replies: number[] = []; let maxUid = last
    for (const m of msgs) {
      maxUid = Math.max(maxUid, m.uid)
      const id = this.ingest(m); if (id === null) continue
      const row = this.db.get<Row>('SELECT match_confidence, application_id FROM emails WHERE id=?', id)!
      if (row.match_confidence === 'none') unmatched++; else { matched++; replies.push(id) }
      if (row.application_id) this.db.run(`INSERT INTO activity_log(entity,entity_id,action,detail) VALUES ('application',?,?,?)`, row.application_id, 'reply_received', JSON.stringify({ emailId: id, at: nowIso() }))
    }
    this.settings.setRaw('imap.lastUid', maxUid)
    return { fetched: msgs.length, matched, unmatched, replies }
  }

  linkManually(emailId: number, applicationId: number) {
    const a = this.db.get<Row>('SELECT job_id, contact_id FROM applications WHERE id=?', applicationId); if (!a) throw new Error('application not found')
    this.db.run(`UPDATE emails SET application_id=?, job_id=?, contact_id=COALESCE(contact_id,?), match_confidence='manual' WHERE id=?`, applicationId, a.job_id, a.contact_id, emailId)
  }

  /** Suggest (never apply) a status change from a classified reply. */
  static suggestStatus(category: string): string | null {
    return ({ interview_invite: 'Interview Scheduled', assessment: 'Assessment Received', rejection: 'Rejected' } as Record<string, string>)[category] ?? null
  }
}
