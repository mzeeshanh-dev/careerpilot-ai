import { useState } from 'react'
import { call, useAction, useCall } from '../lib/api'
import { Page } from '../lib/page'
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Score, VerdictBadge, fmtDate, salary } from '../lib/ui'

const STATUSES = ['discovered', 'enriched', 'verified', 'ranked', 'shortlisted', 'rejected', 'applied', 'closed', 'inaccessible', 'needs_manual_verification']
const evidenceLabel = (k?: string | null) => k === 'employer_page' || k === 'ats_page' ? <Badge kind="ok" title="Seen on the employer's own page">employer</Badge> : k === 'aggregator_page' ? <Badge kind="info" title="Verified on an aggregator only; the employer's site was NOT checked">aggregator</Badge> : <Badge title="Not verified">unverified</Badge>

export function Discover({ go }: { go: (t: string) => void }) {
  const [f, setF] = useState<any>({ sort: 'newest', postedWithinDays: 7, scope: 'pakistan', hideIneligible: true, openOnly: true }); const [q, setQ] = useState(''); const [adding, setAdding] = useState(false)
  const { data, loading, error, reload } = useCall<any[]>('jobs.list', { ...f, q: f.q || undefined, limit: 500 })
  const { busy, run } = useAction(); const [setup, setSetup] = useState(false); const status = useCall<any>('profile.status')
  const runDiscovery = () => run(async () => { const r = await call('discovery.run'); reload(); return r }, 'Discovery finished')
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v === '' ? undefined : v }))
  return (
    <>{setup && <SetupFirst onClose={() => setSetup(false)} onDone={() => { setSetup(false); void status.reload(); void runDiscovery() }} />}
    <Page title="Discover Jobs" subtitle={data ? `${data.length} shown${f.postedWithinDays ? ` · posted in the last ${f.postedWithinDays} day(s); undated jobs are shown by first-seen date (italic)` : ''}` : ''}
      actions={<><Button onClick={() => setAdding(true)}>Add job</Button><Button primary busy={busy} onClick={() => (status.data && !status.data.ready ? setSetup(true) : void runDiscovery())}>Run discovery</Button></>}>
      <form className="row wrap" style={{ marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); set('q', q) }} role="search">
        <input className="input" style={{ width: 260 }} placeholder="Search title, company, description" aria-label="Search jobs" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="select" style={{ width: 150 }} aria-label="Posted within" value={f.postedWithinDays ?? ''} onChange={(e) => set('postedWithinDays', e.target.value ? Number(e.target.value) : '')}><option value="1">Last 24 hours</option><option value="3">Last 3 days</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="">Any time</option></select>
        <select className="select" style={{ width: 190 }} aria-label="Scope" value={f.scope ?? 'all'} onChange={(e) => set('scope', e.target.value)}><option value="pakistan">Pakistan + remote-eligible</option><option value="all">Everywhere</option></select>
        <Button type="button" primary={f.minScore === 70 && f.sort === 'score'} onClick={() => setF((x: any) => (x.minScore === 70 && x.sort === 'score' ? { ...x, minScore: undefined, sort: 'newest' } : { ...x, minScore: 70, sort: 'score' }))}>★ High match</Button>
        <label className="row" style={{ gap: 5 }}><input type="checkbox" checked={!!f.openOnly} onChange={(e) => set('openOnly', e.target.checked)} />Open only</label>
        <label className="row" style={{ gap: 5 }}><input type="checkbox" checked={!!f.hideIneligible} onChange={(e) => set('hideIneligible', e.target.checked)} />Hide rejected</label>
        <select className="select" style={{ width: 150 }} aria-label="Status" value={f.status ?? ''} onChange={(e) => set('status', e.target.value)}><option value="">Any status</option>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
        <select className="select" style={{ width: 150 }} aria-label="Eligibility" value={f.verdict ?? ''} onChange={(e) => set('verdict', e.target.value)}><option value="">Any eligibility</option><option value="PASS">Eligible</option><option value="FLAG">Conditional</option><option value="UNVERIFIED">Unverified</option><option value="FAIL">Rejected</option></select>
        <select className="select" style={{ width: 130 }} aria-label="Arrangement" value={f.arrangement ?? ''} onChange={(e) => set('arrangement', e.target.value)}><option value="">Any setup</option><option value="onsite">Onsite</option><option value="hybrid">Hybrid</option><option value="remote">Remote</option></select>
        <select className="select" style={{ width: 160 }} aria-label="Minimum score" value={f.minScore ?? ''} onChange={(e) => set('minScore', e.target.value ? Number(e.target.value) : '')}><option value="">Any score</option><option value="45">45+</option><option value="60">60+</option><option value="70">High match (70+)</option><option value="85">Top match (85+)</option></select>
        <select className="select" style={{ width: 120 }} aria-label="Sort" value={f.sort} onChange={(e) => set('sort', e.target.value)}><option value="newest">Newest</option><option value="score">Best score</option><option value="company">Company</option></select>
        <Button type="submit">Search</Button>
      </form>
      <Card pad={false}>
        {loading && !data ? <Loading rows={8} /> : error ? <ErrorBox message={error} retry={reload} /> : !data?.length ? <Empty title="No jobs match">Run discovery, relax the filters, or add a job you found elsewhere.</Empty> :
          <table className="tbl"><thead><tr><th>Role</th><th>Company</th><th>Location</th><th>Setup</th><th>Salary</th><th>Posted</th><th>Source</th><th>Eligibility</th><th className="num">Score</th><th>Status</th></tr></thead><tbody>
            {data.map((j) => <tr key={j.id} tabIndex={0} onClick={() => go(`job/${j.id}`)} onKeyDown={(e) => e.key === 'Enter' && go(`job/${j.id}`)}>
              <td><div className="ell" style={{ maxWidth: 280, fontWeight: 600 }}>{j.title}</div></td><td className="muted"><div className="ell" style={{ maxWidth: 160 }}>{j.company_name}</div></td>
              <td className="muted"><div className="ell" style={{ maxWidth: 140 }}>{j.location ?? '—'}</div></td><td>{j.work_arrangement ?? <span className="faint">—</span>}</td>
              <td className="muted">{salary(j) ?? '—'}</td><td className="muted" title={j.posted_date ? `posted; date source: ${j.date_source ?? 'listing'}` : 'The source gives no posting date; this is when the app first saw it'}>{j.posted_date ? fmtDate(j.posted_date) : <i>seen {fmtDate(j.first_seen)}</i>}</td>
              <td>{j.source_name} {evidenceLabel(j.evidence_kind)}</td><td><VerdictBadge v={j.location_verdict} /></td><td className="num"><Score score={j.score} provisional={j.provisional} vetoed={j.vetoed} /></td>
              <td><Badge kind={j.status === 'shortlisted' || j.status === 'applied' ? 'accent' : j.status === 'rejected' ? 'bad' : j.status === 'needs_manual_verification' || j.status === 'inaccessible' ? 'warn' : undefined}>{j.status.replace(/_/g, ' ')}</Badge></td></tr>)}</tbody></table>}
      </Card>
      {adding && <AddJob onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); go(`job/${id}`) }} />}
    </Page></>
  )
}

function AddJob({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const [v, setV] = useState<any>({ title: '', company: '', url: '', location: '', description: '' }); const { busy, run } = useAction()
  const s = (k: string) => (e: any) => setV({ ...v, [k]: e.target.value })
  return <Modal title="Add a job manually" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button primary busy={busy} disabled={!v.title || !v.company} onClick={async () => {
    const r = await run(() => call('jobs.addManual', { ...v, workArrangement: v.workArrangement || undefined, employmentType: v.employmentType || undefined }), 'Job added'); if (r) onDone(r.id) }}>Add job</Button></>}>
    <p className="muted" style={{ marginTop: 0 }}>For postings on sources that cannot be searched automatically (LinkedIn, Indeed, Rozee, Wellfound). Only enter what the posting states.</p>
    <Field label="Title" id="t"><input id="t" className="input" value={v.title} onChange={s('title')} autoFocus /></Field>
    <Field label="Company" id="c"><input id="c" className="input" value={v.company} onChange={s('company')} /></Field>
    <Field label="Posting URL" id="u"><input id="u" className="input" value={v.url} onChange={s('url')} placeholder="https://…" /></Field>
    <div className="grid c2"><Field label="Location"><input className="input" value={v.location} onChange={s('location')} /></Field>
      <Field label="Setup"><select className="select" value={v.workArrangement ?? ''} onChange={s('workArrangement')}><option value="">Not stated</option><option value="onsite">Onsite</option><option value="hybrid">Hybrid</option><option value="remote">Remote</option></select></Field></div>
    <Field label="Description" hint="Paste the full text. Night shifts and Pakistan hiring are only detected if the text says so."><textarea className="textarea" value={v.description} onChange={s('description')} /></Field>
  </Modal>
}

function SetupFirst({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const cur = useCall<any>('profile.get'); const { busy, run } = useAction()
  const [titles, setTitles] = useState<string | null>(null); const [skills, setSkills] = useState<string | null>(null); const [years, setYears] = useState<string | null>(null)
  const p = cur.data?.profile ?? {}; const list = (t: string) => t.split(',').map((x) => x.trim()).filter(Boolean)
  const tv = titles ?? (p.targetTitles ?? []).join(', '); const sv = skills ?? (p.primarySkills ?? []).join(', '); const yv = years ?? (p.yearsExperience ?? '')
  return <Modal title="Set up your profile first" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button primary busy={busy} disabled={!list(tv).length || !list(sv).length || yv === ''} onClick={async () => { if (await run(() => call('profile.save', { targetTitles: list(tv), primarySkills: list(sv), yearsExperience: yv === '' ? null : Number(yv) }), 'Profile saved') !== undefined) onDone() }}>Save and run discovery</Button></>}>
    <p className="muted" style={{ marginTop: 0 }}>Jobs are matched and scored against these three things, so they are needed before searching. It takes a minute and you can change them later in Settings.</p>
    <Field label="Job titles you want" hint="Comma separated, e.g. Backend Developer, Node.js Developer, Full Stack Developer"><input className="input" value={tv} onChange={(e) => setTitles(e.target.value)} autoFocus /></Field>
    <Field label="Your main skills" hint="Comma separated, e.g. Node.js, TypeScript, React, MongoDB"><input className="input" value={sv} onChange={(e) => setSkills(e.target.value)} /></Field>
    <Field label="Years of professional experience" hint="Used to push jobs asking for far more experience down the list"><input className="input" type="number" min={0} max={60} value={yv} onChange={(e) => setYears(e.target.value)} /></Field></Modal>
}
