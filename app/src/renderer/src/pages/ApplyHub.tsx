import { useEffect, useState } from 'react'
import { call, toast, useAction, useCall } from '../lib/api'
import { JobPicker } from '../lib/pickers'
import { Page } from '../lib/page'
import { SearchBox, matches } from '../lib/search'
import { Badge, Banner, Button, Card, Confirm, Empty, ErrorBox, ExtLink, Field, Loading } from '../lib/ui'

const REL: Record<string, string> = { possible: 'unchecked', company_hr: 'HR / talent (unchecked)', senior_technical: 'engineering lead (unchecked)', confirmed_recruiter: 'confirmed recruiter', confirmed_job_poster: 'confirmed: posted this job' }

export function ApplyHub({ initialJob, go }: { initialJob: number | null; go: (t: string) => void }) {
  const [jobId, setJobId] = useState<number | null>(initialJob); useEffect(() => setJobId(initialJob), [initialJob])
  const queue = useCall<any[]>('apply.queue'); const [fq, setFq] = useState('')
  const pick = (id: number | null) => { setJobId(id); if (id) go(`applyhub/${id}`) }
  return <Page title="Apply Hub" subtitle="Apply link, HR contacts, CV, cover letter and the email: everything for one job in one place." actions={<JobPicker value={jobId} onChange={pick} label="Open any job" />}>
    <div className="split" style={{ gridTemplateColumns: '320px 1fr' }}>
      <div><div style={{ marginBottom: 8 }}><SearchBox value={fq} onChange={setFq} placeholder="Search your queue…" width={320} /></div>
        <Card pad={false}>{queue.loading && !queue.data ? <Loading /> : !queue.data?.length ? <Empty title="Queue is empty">Shortlist a job in Discover, or open any job with the picker above.</Empty> :
          <ul className="list" style={{ margin: 0 }}>{queue.data.filter((q) => matches(q, fq, ['title', 'company_name', 'app_status'])).map((q) =>
            <li key={q.id} className={`qrow ${jobId === q.id ? 'sel' : ''}`} onClick={() => pick(q.id)}><div className="ell"><b>{q.title}</b></div><div className="faint ell">{q.company_name}{q.score != null ? ` · score ${q.score}` : ''}</div>
              <div className="row" style={{ gap: 4, marginTop: 4 }}><Badge kind={q.cv_ok ? 'ok' : undefined}>CV</Badge><Badge kind={q.cover_ok ? 'ok' : undefined}>Cover</Badge><Badge kind={q.contacts ? 'ok' : undefined}>{q.contacts} contacts</Badge>{q.mail_status && <Badge kind={q.mail_status === 'sent' ? 'ok' : 'accent'}>mail {q.mail_status}</Badge>}{q.app_status === 'Applied' && <Badge kind="ok">applied</Badge>}</div></li>)}</ul>}</Card></div>
      {!jobId ? <Card><Empty title="Pick a job">Everything needed to apply appears here.</Empty></Card> : <Package key={jobId} jobId={jobId} go={go} onChange={queue.reload} />}
    </div></Page>
}

function Package({ jobId, go, onChange }: { jobId: number; go: (t: string) => void; onChange: () => void }) {
  const pkg = useCall<any>('apply.package', { jobId }, [jobId]); const { busy, run } = useAction(); const [log, setLog] = useState<any[] | null>(null)
  const [to, setTo] = useState(''); const [contactId, setContactId] = useState<number | null>(null); const [confirm, setConfirm] = useState(false)
  const [subject, setSubject] = useState(''); const [body, setBody] = useState('')
  const d = pkg.data; const draft = d?.draft
  useEffect(() => { setSubject(draft?.subject ?? ''); setBody(draft?.body_text ?? '') }, [draft?.id, draft?.updated_at]) // eslint-disable-line
  useEffect(() => { const h = d?.emails.find((e: any) => e.hiring); if (d && !to && h) { setTo(h.email); setContactId(h.contact_id ?? null) } }, [d?.emails?.length]) // eslint-disable-line
  if (pkg.loading && !d) return <Card><Loading /></Card>
  if (pkg.error || !d) return <ErrorBox message={pkg.error ?? 'Not found'} retry={pkg.reload} />
  const after = async () => { await pkg.reload(); onChange() }
  const dirty = draft && (subject !== draft.subject || body !== draft.body_text)
  const doc = (x: any, label: string) => <li key={label} className="row" style={{ alignItems: 'flex-start' }}><span className="grow"><b>{label}</b> {x ? <>v{x.version} <Badge kind={x.approved ? 'ok' : undefined}>{x.approved ? 'approved' : x.pdf_path ? 'review it' : 'not built'}</Badge>{x.pages ? <span className="faint"> · {x.pages} page(s)</span> : null}</> : <span className="muted">not created yet</span>}</span>
    {x && !x.pdf_path && <Button sm busy={busy} onClick={() => run(async () => { const r = await call('documents.build', { id: x.id }); await after(); if (!r?.ok && r?.error) toast(r.error, 'err') }, 'Built')}>Build PDF</Button>}
    {x?.pdf_path && <Button sm onClick={async () => { const r = await window.careerpilot.saveDocumentPdf(x.id); if (r.data) toast(`Saved ${r.data}`) }}>Open / save PDF</Button>}
    {x?.pdf_path && !x.approved && <Button sm primary busy={busy} onClick={() => run(async () => { await call('documents.approve', { id: x.id }); await after() }, 'Approved')}>Approve</Button>}
    {x && <Button sm onClick={() => go(`documents/${jobId}`)}>Edit</Button>}</li>
  return <div className="grid">
    <Card title={d.job.title} actions={<><Button primary busy={busy} onClick={async () => { setLog(null); const r = await run(async () => { const r = await call('apply.prepare', { jobId }); await after(); return r }); if (r) setLog(r.log) }}>Prepare everything</Button></>}>
      <p className="muted" style={{ marginTop: 0 }}>{d.job.company_name} · {d.job.location ?? 'location not stated'}{d.job.posted_date ? ` · posted ${d.job.posted_date.slice(0, 10)}` : ''}</p>
      <ul className="list">{d.steps.map((s: any) => <li key={s.id}>{s.done ? '✓' : '○'} <span className={s.done ? '' : 'muted'}>{s.label}</span>{!s.done && s.hint && <span className="faint"> · {s.hint}</span>}</li>)}</ul>
      <p className="faint" style={{ marginBottom: 0 }}>“Prepare everything” creates the application, tailors and builds the CV and cover letter, and searches public sources for HR contacts. It never sends anything: you review and approve the documents, then approve the exact email.</p>
      {log && <ul className="list" style={{ marginTop: 10 }}>{log.map((x, i) => <li key={i}><Badge kind={x.ok ? 'ok' : 'warn'}>{x.ok ? 'done' : 'problem'}</Badge> <b>{x.step}</b><div className="faint">{x.note}</div></li>)}</ul>}</Card>
    <div className="grid c2">
      <Card title="Apply links">{!d.applyLinks.length ? <span className="muted">The source gave no apply link. Open the job details to check the posting.</span> : <ul className="list">{d.applyLinks.map((l: any) => <li key={l.url} className="row"><span className="grow"><b>{l.label}</b><div className="faint ell"><ExtLink href={l.url}>{l.url}</ExtLink></div></span><Button sm onClick={() => { void navigator.clipboard.writeText(l.url); toast('Link copied') }}>Copy</Button></li>)}</ul>}
        <div className="row" style={{ marginTop: 10 }}><Button onClick={() => go(`job/${jobId}`)}>Job details</Button>{d.application && <Button busy={busy} disabled={d.application.status === 'Applied'} onClick={() => run(async () => { await call('applications.setStatus', { id: d.application.id, status: 'Applied' }); await after() }, 'Marked as applied')}>{d.application.status === 'Applied' ? 'Applied ✓' : 'I applied on the site: mark applied'}</Button>}</div></Card>
      <Card title="Company" actions={d.company && <Button sm onClick={() => go(`companies/${d.company.id}`)}>Open</Button>}>{!d.company ? <span className="muted">No company record.</span> : <dl className="kv"><dt>Website</dt><dd><ExtLink href={d.company.website}>{d.company.website}</ExtLink></dd><dt>LinkedIn</dt><dd><ExtLink href={d.company.linkedin_url}>{d.company.linkedin_url}</ExtLink></dd><dt>Careers</dt><dd><ExtLink href={d.company.careers_url}>{d.company.careers_url}</ExtLink></dd></dl>}</Card>
    </div>
    <Card title="HR, recruiters and emails" actions={d.company && <Button sm onClick={() => go(`recruiters/${d.company.id}`)}>Manage</Button>}>
      <Banner>Profiles are public search results, not proof of who is hiring for this role. Open the profile and check before reaching out.</Banner>
      {!d.contacts.length && !d.emails.length ? <span className="muted">None yet. Click “Prepare everything”.</span> : <div className="grid c2"><div>
        <h3>People</h3>{!d.contacts.length ? <span className="muted">No profiles.</span> : <ul className="list">{d.contacts.map((c: any) => <li key={c.id}><b>{c.full_name}</b> <Badge kind={c.relevance.startsWith('confirmed') ? 'ok' : 'warn'}>{REL[c.relevance] ?? c.relevance}</Badge><div className="faint">{c.title ?? 'title not shown'}</div><ExtLink href={c.linkedin_url}>{c.linkedin_url ? 'LinkedIn profile' : ''}</ExtLink></li>)}</ul>}</div>
        <div><h3>Emails</h3>{!d.emails.length ? <span className="muted">No usable emails.</span> : <ul className="list">{d.emails.map((e: any) => <li key={e.id} className="row"><label className="row grow" style={{ gap: 6 }}><input type="radio" name="to" checked={to === e.email} onChange={() => { setTo(e.email); setContactId(e.contact_id ?? null) }} /><span><span className="mono">{e.email}</span><div className="faint">{e.origin === 'public' ? 'published on the company site' : e.origin} · {e.verification.replace('_', ' ')}{e.hiring ? ' · looks like a hiring address' : ' · not a hiring address: check before using'}</div></span></label></li>)}</ul>}</div></div>}</Card>
    <Card title="CV and cover letter"><ul className="list">{doc(d.cv, 'CV')}{doc(d.cover, 'Cover letter')}</ul><p className="faint" style={{ marginBottom: 0 }}>Only approved PDFs can be attached. Your master CV is never changed.</p></Card>
    <Card title="Email">
      {d.sent ? <p>✓ Sent to <b>{d.sent.to_addr}</b> on {String(d.sent.sent_at ?? d.sent.created_at).slice(0, 10)}.</p> : <>
        {!d.smtpReady && <Banner kind="warn">SMTP is not set up, so you can prepare the draft but not send it. Add it in Settings & Integrations.</Banner>}
        {!draft ? <><Field label="Send to" hint="Pick an address above or type one you found publicly. Guessed addresses are refused."><input className="input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@company.com" /></Field>
          <Button primary busy={busy} disabled={!to || !d.cv?.approved} title={d.cv?.approved ? '' : 'Approve the CV first'} onClick={() => run(async () => { await call('apply.draftEmail', { jobId, to, contactId }); await after() }, 'Draft created with attachments')}>Create email with CV{d.cover?.approved ? ' + cover letter' : ''} attached</Button></> : <>
          <p className="faint">To <b>{draft.to_addr}</b> · attachments: {JSON.parse(draft.attachments || '[]').length} PDF(s) · status <Badge kind="accent">{draft.status}</Badge></p>
          <Field label="Subject"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
          <Field label="Message"><textarea className="textarea" style={{ minHeight: 200 }} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
          <div className="row"><Button busy={busy} disabled={!dirty} onClick={() => run(async () => { await call('mail.update', { id: draft.id, subject, bodyText: body }); await after() }, 'Draft saved')}>Save changes</Button>
            <Button primary busy={busy} disabled={!d.smtpReady || !!dirty} onClick={() => setConfirm(true)}>Review & send…</Button></div></>}</>}
    </Card>
    {confirm && draft && <Confirm title="Send this application email?" confirmLabel="Approve and send" onClose={() => setConfirm(false)} onConfirm={() => run(async () => { await call('mail.approve', { id: draft.id }); await call('mail.send', { id: draft.id }); await after() }, 'Email sent')}
      message={<><p>To: <b>{draft.to_addr}</b></p><p>Subject: <b>{draft.subject}</b></p><p>Attachments: {[d.cv, d.cover].filter((x: any) => x?.approved).map((x: any) => x.title).join(', ')}</p><pre style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto', fontFamily: 'inherit' }}>{draft.body_text}</pre><p className="faint">This sends one email to one recipient. Rate limits and the 30-day duplicate guard apply.</p></>} />}
  </div>
}
