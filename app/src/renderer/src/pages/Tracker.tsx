import { useState } from 'react'
import { call, useAction, useCall } from '../lib/api'
import { JobPicker } from '../lib/pickers'
import { Page } from '../lib/page'
import { SearchBox, matches } from '../lib/search'
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Stat, Tabs, fmtDate, fmtDateTime } from '../lib/ui'

const STATUSES = ['Interested', 'Shortlisted', 'CV Prepared', 'Applied', 'Recruiter Contacted', 'Assessment Received', 'Interview Scheduled', 'Interview Completed', 'Offer Received', 'Rejected', 'No Response', 'Withdrawn', 'Follow-up Needed']

export function Tracker({ initialId, go }: { initialId: number | null; go: (t: string) => void }) {
  const [view, setView] = useState('board'); const [sel, setSel] = useState<number | null>(initialId); const list0 = useCall<any[]>('applications.list'); const [fq, setFq] = useState(''); const list = { ...list0, data: list0.data?.filter((a) => matches(a, fq, ['title', 'company_name', 'status', 'notes'])) }; const an = useCall<any>('applications.analytics')
  return <Page title="Applications Tracker" subtitle={list.data ? `${list.data.length} applications` : ''} actions={<SearchBox value={fq} onChange={setFq} placeholder="Search applications…" />}>
    <Tabs value={view} onChange={setView} tabs={[{ id: 'board', label: 'Board' }, { id: 'table', label: 'Table' }, { id: 'analytics', label: 'Analytics' }]} />
    {list.loading && !list.data ? <Loading /> : list.error ? <ErrorBox message={list.error} retry={list0.reload} /> : !list.data?.length && view !== 'analytics' ? <Card><Empty title="No applications yet">Shortlist a job to start tracking it. Duplicates are prevented per job.</Empty></Card> :
      view === 'board' ? <div className="pipeline">{STATUSES.map((s) => { const items = list.data!.filter((a) => a.status === s); return <div className="col" key={s}><h3><span>{s}</span><span>{items.length}</span></h3>{items.map((a) => <div className="pcard" key={a.id} onClick={() => setSel(a.id)}><b>{a.title}</b><div className="faint">{a.company_name}</div></div>)}</div> })}</div> :
      view === 'table' ? <Card pad={false}><table className="tbl"><thead><tr><th>Role</th><th>Company</th><th>Status</th><th>Applied</th><th>Updated</th></tr></thead><tbody>{list.data!.map((a) => <tr key={a.id} onClick={() => setSel(a.id)}><td>{a.title}</td><td className="muted">{a.company_name}</td><td><Badge kind="accent">{a.status}</Badge></td><td className="muted">{fmtDate(a.applied_at)}</td><td className="muted">{fmtDate(a.updated_at)}</td></tr>)}</tbody></table></Card> :
      <Analytics a={an.data} />}
    {sel && <Detail id={sel} onClose={() => setSel(null)} onChange={() => { void list0.reload(); void an.reload() }} go={go} />}
  </Page>
}
function Analytics({ a }: { a: any }) {
  if (!a) return <Loading />
  const pct = (v: number | null) => (v === null ? 'n/a' : `${v}%`)
  return <div className="grid"><div className="grid c4">{Object.entries(a).filter(([, v]) => typeof v === 'number' || v === null).map(([k, v]: any) => <Stat key={k} label={k.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ')} value={/rate/i.test(k) ? pct(v) : v ?? 'n/a'} />)}</div>
    <p className="faint">Computed from stored records only. “n/a” means there is nothing to divide by yet.</p></div>
}

function Detail({ id, onClose, onChange, go }: { id: number; onClose: () => void; onChange: () => void; go: (t: string) => void }) {
  const { data, error, reload } = useCall<any>('applications.get', { id }); const { busy, run } = useAction(); const [due, setDue] = useState(''); const [note, setNote] = useState(''); const [iv, setIv] = useState({ at: '', kind: '' }); const [asm, setAsm] = useState('')
  const act = (fn: () => Promise<unknown>, msg?: string) => run(async () => { await fn(); await reload(); onChange() }, msg)
  return <Modal title={data ? `${data.title} — ${data.company_name}` : 'Application'} onClose={onClose} footer={<><Button onClick={() => { onClose(); go(`job/${data?.job_id}`) }}>Job</Button><Button primary onClick={onClose}>Close</Button></>}>
    {error ? <ErrorBox message={error} /> : !data ? <Loading /> : <>
      <Field label="Status"><select className="select" value={data.status} onChange={(e) => act(() => call('applications.setStatus', { id, status: e.target.value }), 'Status updated')}>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select></Field>
      <Field label="Notes"><textarea className="textarea" style={{ minHeight: 60 }} defaultValue={data.notes ?? ''} onBlur={(e) => e.target.value !== (data.notes ?? '') && act(() => call('applications.update', { id, notes: e.target.value }), 'Notes saved')} /></Field>
      <h3>Follow-ups</h3><ul className="list">{data.followUps.map((f: any) => <li key={f.id} className="row"><span className="grow">{fmtDateTime(f.due_at)} {f.note}</span>{f.done ? <Badge kind="ok">done</Badge> : <Button sm onClick={() => act(() => call('applications.completeFollowUp', { id: f.id }))}>Done</Button>}</li>)}</ul>
      <div className="row"><input className="input" type="datetime-local" aria-label="Follow-up due" value={due} onChange={(e) => setDue(e.target.value)} /><input className="input" placeholder="Note" value={note} onChange={(e) => setNote(e.target.value)} /><Button busy={busy} disabled={!due} onClick={() => act(async () => { await call('applications.addFollowUp', { id, dueAt: new Date(due).toISOString(), note }); setDue(''); setNote('') })}>Add</Button></div>
      <h3 style={{ marginTop: 14 }}>Interviews</h3><ul className="list">{data.interviews.map((i: any) => <li key={i.id} className="row"><span className="grow">{fmtDateTime(i.scheduled_at)} {i.kind} {i.outcome && <span className="faint">· {i.outcome}</span>}</span>{!i.completed && <Button sm onClick={() => act(() => call('applications.completeInterview', { id: i.id }))}>Completed</Button>}</li>)}</ul>
      <div className="row"><input className="input" type="datetime-local" aria-label="Interview time" value={iv.at} onChange={(e) => setIv({ ...iv, at: e.target.value })} /><input className="input" placeholder="Type (phone, technical…)" value={iv.kind} onChange={(e) => setIv({ ...iv, kind: e.target.value })} /><Button busy={busy} disabled={!iv.at} onClick={() => act(async () => { await call('applications.addInterview', { id, scheduledAt: new Date(iv.at).toISOString(), kind: iv.kind }); setIv({ at: '', kind: '' }) })}>Add</Button></div>
      <h3 style={{ marginTop: 14 }}>Assessments</h3><ul className="list">{data.assessments.map((a: any) => <li key={a.id}>{a.details} <span className="faint">due {fmtDate(a.due_at)}</span></li>)}</ul>
      <div className="row"><input className="input" placeholder="Details" value={asm} onChange={(e) => setAsm(e.target.value)} /><Button busy={busy} disabled={!asm} onClick={() => act(async () => { await call('applications.addAssessment', { id, details: asm }); setAsm('') })}>Add</Button></div>
      <h3 style={{ marginTop: 14 }}>History</h3><ul className="list">{data.history.map((h: any) => <li key={h.id} className="faint">{fmtDateTime(h.changed_at ?? h.created_at)}: {h.from_status ?? '—'} → {h.to_status} {h.note}</li>)}</ul>
      <h3 style={{ marginTop: 14 }}>Emails</h3>{!data.emails.length ? <span className="muted">None linked.</span> : <ul className="list">{data.emails.map((e: any) => <li key={e.id}>{e.direction === 'in' ? '←' : '→'} {e.subject} <span className="faint">{e.status}</span></li>)}</ul>}</>}</Modal>
}

export function InterviewPrep({ initialJob }: { initialJob: number | null }) {
  const [jobId, setJobId] = useState<number | null>(initialJob); const [res, setRes] = useState<any>(null); const { busy, run } = useAction()
  return <Page title="Interview Preparation" subtitle="Generated from the posting and your profile only. Review before relying on it." actions={<><JobPicker value={jobId} onChange={(v) => { setJobId(v); setRes(null) }} /><Button primary busy={busy} disabled={!jobId} onClick={async () => { const r = await run(() => call('applications.interviewPrep', { jobId })); if (r) setRes(r) }}>Generate</Button></>}>
    {!res ? <Card><Empty title="No prep yet">Needs an AI provider (Settings). Nothing is invented about your experience: gaps are listed as gaps.</Empty></Card> : <div className="grid c2">{Object.entries(res).map(([k, v]: any) => <Card key={k} title={k.replace(/_/g, ' ')}>{Array.isArray(v) ? <ul className="list">{v.map((x: any, i: number) => <li key={i}>{typeof x === 'string' ? x : <><b>{x.question ?? x.topic}</b><div className="muted">{x.answer ?? x.talking_point ?? JSON.stringify(x)}</div></>}</li>)}</ul> : <div className="prose">{String(v)}</div>}</Card>)}</div>}</Page>
}
