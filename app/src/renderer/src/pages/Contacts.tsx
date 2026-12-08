import { useEffect, useState } from 'react'
import { call, toast, useAction, useCall } from '../lib/api'
import { Page } from '../lib/page'
import { Combo } from '../lib/combo'
import { SearchBox, matches } from '../lib/search'
import { Badge, Banner, Button, Card, Empty, ErrorBox, ExtLink, Field, Loading, Modal } from '../lib/ui'

function CompanyPicker({ value, onChange }: { value: number | null; onChange: (n: number | null) => void }) {
  const { data } = useCall<any[]>('company.list')
  return <Combo id="cp" label="Company" value={value} onChange={onChange} options={(data ?? []).map((c) => ({ value: c.id, label: c.name, hint: c.jobs ? `${c.jobs} job${c.jobs > 1 ? 's' : ''}` : undefined }))} placeholder="Type a company name…" />
}
const REL = ['possible', 'company_hr', 'senior_technical', 'confirmed_recruiter', 'confirmed_job_poster'] as const
const REL_LABEL: Record<string, string> = { possible: 'possible (unchecked)', company_hr: 'HR / talent (unchecked)', senior_technical: 'engineering lead (unchecked)', confirmed_recruiter: 'confirmed recruiter', confirmed_job_poster: 'confirmed: posted this job' }

export function Recruiters({ initialCompany }: { initialCompany: number | null }) {
  const [co, setCo] = useState<number | null>(initialCompany); useEffect(() => setCo(initialCompany), [initialCompany]); const { busy, run } = useAction(); const [adding, setAdding] = useState(false); const [conf, setConf] = useState<any>(null); const [fq, setFq] = useState('')
  const list = useCall<any[]>('contacts.list', co ? { companyId: co } : undefined, [co])
  return <Page title="Recruiter & HR Discovery" subtitle="Search results are candidates, not proof. Mark someone confirmed only with evidence you checked."
    actions={<><Button disabled={!co} onClick={() => setAdding(true)}>Add by URL</Button><Button primary busy={busy} disabled={!co} onClick={() => run(async () => { const r = await call('contacts.discover', { companyId: co }); await list.reload(); return r }, 'Search finished')}>Search public sources</Button></>}>
    <div className="row wrap" style={{ marginBottom: 12, alignItems: 'flex-end' }}><CompanyPicker value={co} onChange={setCo} />{co && <SearchBox value={fq} onChange={setFq} placeholder="Filter these contacts…" />}</div>
    <Banner>“Search public sources” looks the company up on the public web (free, through your Claude login) and lists real LinkedIn profiles it finds. Nothing is guessed, and every result needs your check before use. Adding someone by URL is optional.</Banner>
    <Card pad={false}>{!co ? <Empty title="Choose a company" /> : list.loading && !list.data ? <Loading /> : list.error ? <ErrorBox message={list.error} retry={list.reload} /> : !list.data?.length ? <Empty title="No contacts found">That is a valid result. Add a person manually if you know one.</Empty> :
      <table className="tbl"><thead><tr><th>Name</th><th>Title</th><th>Profile</th><th>Relevance</th><th>Evidence</th><th /></tr></thead><tbody>{list.data.filter((p) => matches(p, fq, ['full_name', 'title', 'relevance', 'linkedin_url'])).map((p) => <tr key={p.id} style={{ cursor: 'default' }}>
        <td style={{ fontWeight: 600 }}>{p.full_name}</td><td className="muted"><div className="ell">{p.title ?? '—'}</div></td><td><ExtLink href={p.linkedin_url}>{p.linkedin_url ? 'LinkedIn' : ''}</ExtLink></td>
        <td><Badge kind={p.relevance.startsWith('confirmed') ? 'ok' : 'warn'}>{REL_LABEL[p.relevance] ?? p.relevance.replace(/_/g, ' ')}</Badge></td><td><ExtLink href={p.evidence_url}>{p.evidence_url ? 'source' : ''}</ExtLink>{!p.evidence_url && <span className="faint">none</span>}</td>
        <td className="right"><Button sm onClick={() => setConf(p)}>Review</Button> <Button sm danger onClick={() => run(async () => { await call('contacts.delete', { id: p.id }); await list.reload() })}>Remove</Button></td></tr>)}</tbody></table>}</Card>
    {adding && co && <AddContact companyId={co} onClose={() => setAdding(false)} onDone={() => { setAdding(false); void list.reload() }} />}
    {conf && <Review p={conf} onClose={() => setConf(null)} onDone={() => { setConf(null); void list.reload() }} />}
  </Page>
}
function AddContact({ companyId, onClose, onDone }: { companyId: number; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState<any>({ fullName: '', title: '', linkedinUrl: '', evidenceUrl: '' }); const { busy, run } = useAction(); const s = (k: string) => (e: any) => setV({ ...v, [k]: e.target.value })
  return <Modal title="Add a contact" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button primary busy={busy} disabled={v.fullName.length < 2} onClick={async () => { if (await run(() => call('contacts.addManual', { companyId, fullName: v.fullName, title: v.title || null, linkedinUrl: v.linkedinUrl || null, evidenceUrl: v.evidenceUrl || null }), 'Contact added') !== undefined) onDone() }}>Add</Button></>}>
    <Field label="Full name"><input className="input" value={v.fullName} onChange={s('fullName')} autoFocus /></Field><Field label="Title"><input className="input" value={v.title} onChange={s('title')} /></Field>
    <Field label="LinkedIn profile URL" hint="Paste a real URL you copied. Nothing is guessed."><input className="input" value={v.linkedinUrl} onChange={s('linkedinUrl')} placeholder="https://www.linkedin.com/in/…" /></Field>
    <Field label="Evidence URL" hint="Page showing this person's role at the company"><input className="input" value={v.evidenceUrl} onChange={s('evidenceUrl')} /></Field></Modal>
}
function Review({ p, onClose, onDone }: { p: any; onClose: () => void; onDone: () => void }) {
  const [rel, setRel] = useState<string>(p.relevance); const [ev, setEv] = useState(p.evidence_url ?? ''); const [note, setNote] = useState(p.note ?? ''); const { busy, run } = useAction()
  return <Modal title={`Review ${p.full_name}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button primary busy={busy} onClick={async () => { if (await run(() => call('contacts.confirm', { id: p.id, relevance: rel, evidenceUrl: ev || null, note }), 'Saved') !== undefined) onDone() }}>Save</Button></>}>
    <Field label="Relevance"><select className="select" value={rel} onChange={(e) => setRel(e.target.value)}>{REL.map((r) => <option key={r} value={r}>{REL_LABEL[r]}</option>)}</select></Field>
    <Field label="Evidence URL" hint="Required to mark someone as a confirmed recruiter, HR or hiring manager"><input className="input" value={ev} onChange={(e) => setEv(e.target.value)} /></Field>
    <Field label="Note"><textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} /></Field></Modal>
}

const VKIND: Record<string, any> = { verified: 'ok', valid_unverified: 'info', risky: 'warn', invalid: 'bad', unknown: undefined }
export function EmailResearch({ initialCompany }: { initialCompany: number | null }) {
  const [co, setCo] = useState<number | null>(initialCompany); useEffect(() => setCo(initialCompany), [initialCompany]); const { busy, run } = useAction(); const [manual, setManual] = useState(''); const [pat, setPat] = useState<any>(null); const [fq, setFq] = useState(''); const [auto, setAuto] = useState<any>(null)
  const list = useCall<any[]>('emails.list', co ? { companyId: co } : undefined, [co]); const contacts = useCall<any[]>('contacts.list', co ? { companyId: co } : undefined, [co]); const [cid, setCid] = useState<number | null>(null)
  return <Page title="Contact & Email Research" subtitle="Only publicly available business emails. Guessed addresses are never marked verified."
    actions={<Button onClick={async () => { const r = await window.careerpilot.saveCsv(); if (r.data) toast(`Saved ${r.data}`); else if (!r.ok) toast(r.error ?? 'failed', 'err') }}>Export verified CSV</Button>}>
    <div className="row wrap" style={{ marginBottom: 12, alignItems: 'flex-end' }}><CompanyPicker value={co} onChange={setCo} />
      <Button primary busy={busy} disabled={!co} onClick={async () => { setAuto(null); const r = await run(async () => { const r = await call('company.autoResearch', { id: co }); await list.reload(); await contacts.reload(); return r }); if (r) setAuto(r) }}>Research this company automatically</Button>
      {co && <SearchBox value={fq} onChange={setFq} placeholder="Filter these emails…" />}</div>
    <Banner>One click does everything: finds the company website, reads it, collects the business emails it publishes, and searches public LinkedIn profiles of recruiters, HR and engineering leads. You do not have to type anything. Anything it cannot find is reported below instead of invented.</Banner>
    {auto && <Card title="What the research did"><ul className="list">{auto.steps.map((x: any, i: number) => <li key={i}><Badge kind={x.ok ? 'ok' : 'warn'}>{x.ok ? 'done' : 'problem'}</Badge> <b>{x.step}</b><div className="faint">{x.note}</div></li>)}</ul>
      <p className="faint">{auto.emails} email(s), {auto.contacts} contact(s) found. Contacts are on the Recruiters &amp; HR page.</p></Card>}
    <div className="grid c2">
      <Card pad={false}>{!co ? <Empty title="Choose a company" /> : list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty title="No emails recorded" /> :
        <table className="tbl"><thead><tr><th>Email</th><th>Contact</th><th>Origin</th><th>Status</th><th /></tr></thead><tbody>{list.data.filter((e) => matches(e, fq, ['email', 'full_name', 'origin', 'verification'])).map((e) => <tr key={e.id} style={{ cursor: 'default' }}><td className="mono">{e.email}</td><td className="muted">{e.full_name ?? '—'}</td>
          <td><Badge kind={e.origin === 'pattern_guess' ? 'warn' : undefined}>{e.origin.replace('_', ' ')}</Badge></td><td><Badge kind={VKIND[e.verification]}>{e.verification.replace('_', ' ')}</Badge></td>
          <td className="right"><Button sm busy={busy} onClick={() => run(async () => { await call('emails.verify', { id: e.id }); await list.reload() }, 'Verification updated')}>Verify</Button></td></tr>)}</tbody></table>}</Card>
      <Card title="Add an email yourself (optional)">
        <Field label="Email address" hint="Record the page where you found it as the source."><input className="input" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="name@company.com" /></Field>
        <Field label="Belongs to"><select className="select" value={cid ?? ''} onChange={(e) => setCid(e.target.value ? Number(e.target.value) : null)}><option value="">Company (generic)</option>{contacts.data?.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}</select></Field>
        <Button busy={busy} disabled={!co || !manual} onClick={() => run(async () => { await call('emails.addManual', { email: manual, contactId: cid, companyId: co }); setManual(''); await list.reload() }, 'Email added')}>Add</Button>
        <hr style={{ border: 0, borderTop: '1px solid var(--line)', margin: '14px 0' }} />
        <h3>Pattern suggestions</h3><p className="faint">Guesses from common formats. They stay “pattern guess” and cannot be emailed until verified.</p>
        <Button disabled={!cid} busy={busy} onClick={async () => { const r = await run(() => call('emails.suggestPatterns', { contactId: cid })); if (r) { setPat(r); await list.reload() } }}>Suggest for selected contact</Button>
        {pat && <p className="faint">{Array.isArray(pat) ? `${pat.length} suggestions added.` : 'Done.'}</p>}</Card>
    </div></Page>
}
