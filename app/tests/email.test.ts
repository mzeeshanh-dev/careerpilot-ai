import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { EmailService, type Transport } from '../src/backend/email/service'
import { InboxService } from '../src/backend/email/inbox'
import { render, seedTemplates, templateVariables } from '../src/backend/email/templates'
import { EmailDiscoveryService, type EmailProvider } from '../src/backend/contacts/emails'
import { CredentialStore } from '../src/backend/credentials'
import { env, fakeBox, SMTP } from './helpers'

function setup(transport: Partial<Transport> = {}, now = () => new Date('2026-12-07T12:00:00Z')) {
  const e = env(); e.settings.set('smtp', SMTP); e.creds.set('smtp.password', 'hunter2-secret')
  const sent: any[] = []
  const t: Transport = { verify: async () => true, sendMail: async (m) => { sent.push(m); return { messageId: `<m${sent.length}@x>` } }, ...transport }
  const svc = new EmailService(e.db, e.settings, e.creds, () => t, { attachmentRoot: e.dir, sleep: async () => {}, now })
  e.settings.set('emailLimits', { dailyLimit: 3, minIntervalSeconds: 0 })
  return { ...e, svc, sent }
}
const draft = (over = {}) => ({ to: 'recruiter@acme.com', subject: 'Hello', bodyText: 'Dear Sam, I am interested in the role at Acme.', ...over })

describe('credentials', () => {
  it('encrypts at rest, never stores plaintext, refuses when secure storage is unavailable', () => {
    const e = env(); e.creds.set('smtp.password', 'p@ss-123')
    expect(fs.readFileSync(path.join(e.dir, 'cred.json'), 'utf8')).not.toContain('p@ss-123')
    expect(new CredentialStore(path.join(e.dir, 'cred.json'), fakeBox()).get('smtp.password')).toBe('p@ss-123')
    expect(() => new CredentialStore(path.join(e.dir, 'x.json'), fakeBox(false)).set('a', 'b')).toThrow(/plaintext/)
    expect(JSON.stringify(e.db.all('SELECT * FROM settings'))).not.toContain('p@ss-123')
  })
})

describe('email approval gate', () => {
  it('never sends an unapproved email; editing revokes approval', async () => {
    const { svc, sent } = setup()
    const id = svc.createDraft(draft())
    await expect(svc.send(id)).rejects.toThrow(/not been approved/)
    svc.approve(id); svc.update(id, { bodyText: 'Dear Sam, a changed body that is long enough.' })
    await expect(svc.send(id)).rejects.toThrow(/not been approved/)
    svc.approve(id)
    expect((await svc.send(id)).status).toBe('sent'); expect(sent).toHaveLength(1)
    await expect(svc.send(id)).rejects.toThrow(/not been approved/)       // already sent: cannot be sent twice
  })
  it('rejects bulk recipients, placeholders and unapproved attachments', () => {
    const { svc, db } = setup()
    expect(() => svc.createDraft(draft({ to: 'a@x.com, b@x.com' }))).toThrow(/one recipient/)
    expect(() => svc.createDraft(draft({ bodyText: 'Dear {{recipient_name}}, hi there friend.' }))).toThrow(/placeholder/)
    db.run(`INSERT INTO documents(kind,title,tex_source,approved) VALUES ('cv','CV v1','x',0)`)
    expect(() => svc.createDraft(draft({ documentIds: [1] }))).toThrow(/not approved/)
  })
  it('guessed addresses can never be emailed until verified; do-not-contact is honoured', () => {
    const { svc, db } = setup()
    db.run(`INSERT INTO contact_emails(email,origin,verification) VALUES ('guess@acme.com','pattern_guess','unknown')`)
    expect(() => svc.createDraft(draft({ to: 'guess@acme.com' }))).toThrow(/guessed/)
    db.run(`UPDATE contact_emails SET verification='verified' WHERE email='guess@acme.com'`)
    expect(() => svc.createDraft(draft({ to: 'guess@acme.com' }))).not.toThrow()
    db.run(`INSERT INTO contact_emails(email,origin,verification,do_not_contact) VALUES ('no@acme.com','manual','unknown',1)`)
    expect(() => svc.createDraft(draft({ to: 'no@acme.com' }))).toThrow(/do-not-contact/)
  })
  it('enforces the daily limit and duplicate-contact protection; follow-ups are allowed', async () => {
    const { svc, db } = setup()
    db.run(`INSERT INTO jobs(dedupe_key,title,company_name) VALUES ('k','t','c')`)
    const a = svc.createDraft(draft({ jobId: 1, kind: 'recruiter_outreach' })); svc.approve(a); await svc.send(a)
    const dup = svc.createDraft(draft({ jobId: 1, kind: 'recruiter_outreach' })); svc.approve(dup)
    await expect(svc.send(dup)).rejects.toThrow(/duplicate-contact/)
    const fu = svc.createDraft(draft({ jobId: 1, kind: 'follow_up' })); svc.approve(fu); expect((await svc.send(fu)).status).toBe('sent')
    for (const to of ['b@x.com']) { const id = svc.createDraft(draft({ to })); svc.approve(id); await svc.send(id) }
    const over = svc.createDraft(draft({ to: 'c@x.com' })); svc.approve(over)
    await expect(svc.send(over)).rejects.toThrow(/daily send limit/)
  })
  it('records failures without leaking the password, and retries only transient errors', async () => {
    let calls = 0
    const { svc, db } = setup({ sendMail: async () => { calls++; throw Object.assign(new Error('535 auth failed for hunter2-secret'), { code: 'EAUTH' }) } })
    const id = svc.createDraft(draft()); svc.approve(id)
    const r = await svc.send(id)
    expect(r.status).toBe('failed'); expect(calls).toBe(1); expect(r.error).not.toContain('hunter2-secret')
    expect(db.get<any>('SELECT error FROM emails WHERE id=?', id).error).not.toContain('hunter2-secret')
    let n = 0
    const t = setup({ sendMail: async () => { if (++n < 3) throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }); return { messageId: '<ok@x>' } } })
    const id2 = t.svc.createDraft(draft()); t.svc.approve(id2)
    expect((await t.svc.send(id2)).status).toBe('sent'); expect(n).toBe(3)
  })
  it('SMTP not configured gives a clear error; connection test reports failures', async () => {
    const e = env(); const svc = new EmailService(e.db, e.settings, e.creds, () => ({ verify: async () => { throw new Error('ECONNREFUSED') }, sendMail: async () => ({}) }))
    await expect(svc.testConnection()).resolves.toMatchObject({ ok: false })
    const id = svc.createDraft(draft()); svc.approve(id)          // composing offline is fine; sending is not
    await expect(svc.send(id)).rejects.toThrow(/SMTP is not configured/)
  })
  it('sendTest only ever targets the configured sender', async () => {
    const { svc, sent } = setup(); await svc.sendTest()
    expect(sent[0].to).toBe(SMTP.fromEmail)
  })
})

describe('templates', () => {
  it('render is strict about missing variables', () => {
    expect(templateVariables('Hi {{a}} {{b}} {{a}}')).toEqual(['a', 'b'])
    expect(render('Hi {{a}}', { a: 'X' })).toBe('Hi X')
    expect(() => render('Hi {{a}} {{b}}', { a: 'X' })).toThrow(/b/)
    const e = env(); seedTemplates(e.db); seedTemplates(e.db)
    expect(e.db.all('SELECT * FROM email_templates')).toHaveLength(5)
  })
})

describe('inbox matching', () => {
  const msg = (o = {}) => ({ uid: 1, messageId: '<in1@x>', inReplyTo: null, references: [], from: 'recruiter@acme.com', to: 'me@example.com', subject: 'Re: Hello', text: 'Thanks', date: new Date('2026-12-08T00:00:00Z'), ...o })
  async function withSent() {
    const s = setup(); s.db.run(`INSERT INTO jobs(dedupe_key,title,company_name) VALUES ('k','t','c')`); s.db.run(`INSERT INTO applications(job_id) VALUES (1)`)
    const id = s.svc.createDraft(draft({ jobId: 1, applicationId: 1 })); s.svc.approve(id); await s.svc.send(id)
    return s
  }
  it('threads by message-id as certain, by sender as probable, otherwise unmatched; ingest is idempotent', async () => {
    const s = await withSent(); const inbox = new InboxService(s.db, s.settings, s.creds, () => ({ fetchSince: async () => [] }))
    expect(inbox.match(msg({ inReplyTo: '<m1@x>', from: 'other@else.com' }))).toMatchObject({ confidence: 'certain', applicationId: 1 })
    expect(inbox.match(msg())).toMatchObject({ confidence: 'probable', applicationId: 1 })
    expect(inbox.match(msg({ from: 'stranger@nowhere.org' }))).toMatchObject({ confidence: 'none', applicationId: null })
    expect(inbox.ingest(msg())).not.toBeNull(); expect(inbox.ingest(msg())).toBeNull()
  })
  it('sync stores replies, remembers the last UID and requires IMAP config', async () => {
    const s = await withSent()
    const noCfg = new InboxService(s.db, s.settings, s.creds, () => ({ fetchSince: async () => [] }))
    await expect(noCfg.sync()).rejects.toThrow(/Incoming mail \(IMAP\) is not configured/)
    s.settings.set('imap', { host: 'imap.example.com', port: 993, security: 'ssl', username: 'me' }); s.creds.set('imap.password', 'x')
    let asked = -1
    const inbox = new InboxService(s.db, s.settings, s.creds, () => ({ fetchSince: async (u) => { asked = u; return [msg({ uid: 7 }), msg({ uid: 8, messageId: '<in2@x>', from: 'x@y.org' })] } }))
    expect(await inbox.sync()).toMatchObject({ fetched: 2, matched: 1, unmatched: 1 })
    await inbox.sync(); expect(asked).toBe(8)
    expect(InboxService.suggestStatus('interview_invite')).toBe('Interview Scheduled'); expect(InboxService.suggestStatus('other')).toBeNull()
  })
})

describe('email discovery', () => {
  const provider = (over: Partial<EmailProvider> = {}): EmailProvider => ({ name: 'hunter', domainSearch: async () => [{ email: 'Jane.Doe@acme.com', firstName: 'Jane', lastName: 'Doe', confidence: 91, sources: ['https://acme.com/team'] }, { email: 'bad', }], verify: async () => ({ result: 'verified', detail: 'hunter:valid' }), ...over })
  function seed() {
    const e = env(); e.db.run(`INSERT INTO companies(name,name_key,website) VALUES ('Acme','acme','https://www.acme.com')`)
    e.db.run(`INSERT INTO contacts(company_id,full_name,title) VALUES (1,'Jane Doe','Recruiter')`); return e
  }
  it('stores provider emails as unverified until a verifier says otherwise, linked to the contact', async () => {
    const e = seed(); const d = new EmailDiscoveryService(e.db, provider())
    expect((await d.discoverForCompany(1)).added).toBe(1)
    const row = e.db.get<any>('SELECT * FROM contact_emails')!; expect(row).toMatchObject({ email: 'jane.doe@acme.com', verification: 'valid_unverified', origin: 'provider', contact_id: 1 })
    expect(await d.verify(row.id)).toBe('verified')
  })
  it('without a provider it reports awaiting credentials instead of pretending', async () => {
    const e = seed(); await expect(new EmailDiscoveryService(e.db).discoverForCompany(1)).rejects.toThrow(/Awaiting API credentials/)
  })
  it('pattern guesses are labelled and excluded from the verified CSV; CSV neutralises formulas', () => {
    const e = seed(); const d = new EmailDiscoveryService(e.db, provider())
    expect(d.suggestPatterns(1)).toContain('jane.doe@acme.com')
    expect(e.db.all<any>('SELECT origin, verification FROM contact_emails').every((r) => r.origin === 'pattern_guess' && r.verification === 'unknown')).toBe(true)
    expect(d.exportVerifiedCsv().trim().split('\r\n')).toHaveLength(1)           // header only
    e.db.run(`UPDATE contacts SET full_name='=HYPERLINK("x")' WHERE id=1`); e.db.run(`UPDATE contact_emails SET verification='verified', origin='provider' WHERE email='jane.doe@acme.com'`)
    expect(d.exportVerifiedCsv()).toContain(`'=HYPERLINK`)
  })
})
