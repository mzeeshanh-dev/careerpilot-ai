import { useEffect, useState } from 'react'
import { call, useAction, useCall } from '../lib/api'
import { JobPicker } from '../lib/pickers'
import { Page } from '../lib/page'
import { Combo } from '../lib/combo'
import { SearchBox, matches } from '../lib/search'
import { Badge, Banner, Button, Card, Empty, ErrorBox, Field, Loading, Confirm, fmtDateTime } from '../lib/ui'

export function Composer({ initialJob }: { initialJob: number | null }) {
  const [jobId, setJobId] = useState<number | null>(initialJob); const [contactId, setContactId] = useState<number | null>(null); const [emailAddr, setEmailAddr] = useState('')
  const [tplId, setTplId] = useState<number | null>(null); const [subject, setSubject] = useState(''); const [body, setBody] = useState(''); const [draftId, setDraftId] = useState<number | null>(null); const [confirm, setConfirm] = useState(false); const [status, setStatus] = useState<string | null>(null)
  const tpls = useCall<any[]>('mail.templates'); const job = useCall<any>('jobs.get', jobId ? { id: jobId } : null, [jobId]); const contacts = useCall<any[]>('contacts.list', job.data?.job.company_id ? { companyId: job.data.job.company_id } : undefined, [job.data?.job.company_id])
  const emails = useCall<any[]>('emails.list', job.data?.job.company_id ? { companyId: job.data.job.company_id } : undefined, [job.data?.job.company_id]); const { busy, run } = useAction()
  const settings = useCall<any>('settings.get')
  const usable = (emails.data ?? []).filter((e) => (contactId ? e.contact_id === contactId : true) && (e.verification === 'verified' || e.origin === 'public' || e.origin === 'manual'))
  useEffect(() => { setDraftId(null); setStatus(null) }, [subject, body, emailAddr])
  const smtpOk = settings.data?.smtp && settings.data?.secrets?.['smtp.password']
  const compose = () => run(async () => { const r = await call('mail.compose', { templateId: tplId, jobId: jobId ?? undefined, contactId: contactId ?? undefined }); setSubject(r.subject); setBody(r.body) })
  const save = async () => { const id = await run(() => call('mail.createDraft', { to: emailAddr, subject, bodyText: body, jobId, contactId, applicationId: job.data?.application?.id ?? null, kind: tpls.data?.find((t) => t.id === tplId)?.kind }), 'Draft saved'); if (id) { setDraftId(id); setStatus('draft') } return id }
  return <Page title="Email Composer" subtitle="Nothing is sent until you approve that exact message." actions={<JobPicker value={jobId} onChange={setJobId} />}>
    {!smtpOk && <Banner kind="warn">SMTP is not configured: you can draft, but sending is disabled. Configure it in Settings & Integrations (awaiting credentials).</Banner>}
    <div className="split" style={{ gridTemplateColumns: '320px 1fr' }}>
      <Card title="Recipient & template">
        <Combo id="mailcontact" label="Contact" value={contactId} onChange={(v) => { setContactId(v); setEmailAddr('') }} options={(contacts.data ?? []).map((c: any) => ({ value: c.id, label: c.full_name, hint: c.relevance.replace(/_/g, ' ') }))} placeholder="Type a contact name…" minWidth={0} />
        <Field label="To" hint="Pick a recorded address, or type one you found publicly."><input className="input" list="addrs" value={emailAddr} onChange={(e) => setEmailAddr(e.target.value)} /><datalist id="addrs">{usable.map((e) => <option key={e.id} value={e.email} />)}</datalist></Field>
        <Field label="Template"><select className="select" value={tplId ?? ''} onChange={(e) => setTplId(e.target.value ? Number(e.target.value) : null)}><option value="">Choose…</option>{tpls.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <div className="row"><Button busy={busy} disabled={!tplId} onClick={compose}>Fill template</Button><Button busy={busy} disabled={!jobId || !contactId} title="Needs an AI provider" onClick={() => run(async () => { const r = await call('mail.aiDraft', { jobId, contactId }); setSubject(r.subject); setBody(r.body) }, 'AI draft ready: review it')}>AI draft</Button></div>
      </Card>
      <Card title="Message" actions={status && <Badge kind={status === 'sent' ? 'ok' : status === 'approved' ? 'accent' : undefined}>{status}</Badge>}>
        <Field label="Subject"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field label="Body"><textarea className="textarea" style={{ minHeight: 280 }} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <div className="row"><Button busy={busy} disabled={!emailAddr || !subject || !body} onClick={save}>Save draft</Button>
          <Button primary disabled={!smtpOk || !emailAddr || !subject || !body} busy={busy} onClick={async () => { const id = draftId ?? (await save()); if (id) { setDraftId(id); setConfirm(true) } }}>Review & send…</Button>
          <Button className="right" busy={busy} disabled={!smtpOk} onClick={() => run(() => call('mail.sendTest'), 'Test email sent to yourself')}>Send test to myself</Button></div>
      </Card></div>
    {confirm && draftId && <Confirm title="Send this email?" confirmLabel="Approve and send" onClose={() => setConfirm(false)} onConfirm={() => run(async () => { await call('mail.approve', { id: draftId }); setStatus('approved'); const r = await call('mail.send', { id: draftId }); setStatus(r.status) }, 'Email sent')}
      message={<><p>To: <b>{emailAddr}</b></p><p>Subject: <b>{subject}</b></p><pre style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto', fontFamily: 'inherit' }}>{body}</pre><p className="faint">Rate limits and the 30-day duplicate guard are enforced when sending.</p></>} />}
  </Page>
}

export function EmailHistory() {
  const [dir, setDir] = useState(''); const list = useCall<any[]>('mail.history', dir ? { direction: dir } : undefined, [dir]); const { busy, run } = useAction(); const [open, setOpen] = useState<any>(null); const [fq, setFq] = useState(''); const apps = useCall<any[]>('applications.list')
  return <Page title="Email History" subtitle="Sent mail and synced replies." actions={<><SearchBox value={fq} onChange={setFq} placeholder="Search emails…" /><select className="select" style={{ width: 130 }} aria-label="Direction" value={dir} onChange={(e) => setDir(e.target.value)}><option value="">All</option><option value="out">Sent</option><option value="in">Received</option></select>
    <Button busy={busy} onClick={() => run(async () => { const r = await call('mail.sync'); await list.reload(); return r }, 'Inbox synced')}>Sync inbox</Button></>}>
    <div className="split"><Card pad={false}>{list.loading && !list.data ? <Loading /> : list.error ? <ErrorBox message={list.error} retry={list.reload} /> : !list.data?.length ? <Empty title="No emails">Drafts, sent mail and replies show up here. Replies need IMAP configured in Settings.</Empty> :
      <table className="tbl"><thead><tr><th /><th>Subject</th><th>With</th><th>When</th><th>Status</th></tr></thead><tbody>{list.data.filter((e) => matches(e, fq, ['subject', 'to_addr', 'from_addr', 'body_text', 'status'])).map((e) => <tr key={e.id} className={open?.id === e.id ? 'sel' : ''} onClick={() => setOpen(e)}><td>{e.direction === 'in' ? '←' : '→'}</td><td><div className="ell">{e.subject}</div></td><td className="muted"><div className="ell" style={{ maxWidth: 180 }}>{e.direction === 'in' ? e.from_addr : e.to_addr}</div></td><td className="muted">{fmtDateTime(e.sent_at ?? e.received_at ?? e.created_at)}</td>
        <td><Badge kind={e.status === 'sent' ? 'ok' : e.status === 'failed' ? 'bad' : e.direction === 'in' && e.match_confidence === 'none' ? 'warn' : undefined}>{e.direction === 'in' ? `match: ${e.match_confidence}` : e.status}</Badge></td></tr>)}</tbody></table>}</Card>
      <Card title={open ? open.subject : 'Message'}>{!open ? <span className="muted">Select a message.</span> : <>
        <p className="faint">{open.direction === 'in' ? `From ${open.from_addr}` : `To ${open.to_addr}`}{open.error && <> · <span style={{ color: 'var(--bad)' }}>{open.error}</span></>}</p><div className="prose">{open.body_text}</div>
        {open.direction === 'in' && <Field label="Link to application"><select className="select" value={open.application_id ?? ''} onChange={(e) => e.target.value && run(async () => { await call('mail.link', { emailId: open.id, applicationId: Number(e.target.value) }); await list.reload(); setOpen(null) }, 'Linked')}><option value="">Unlinked</option>{apps.data?.map((a) => <option key={a.id} value={a.id}>{a.title} — {a.company_name}</option>)}</select></Field>}</>}</Card></div></Page>
}
