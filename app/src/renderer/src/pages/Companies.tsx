import { useState } from 'react'
import { call, useAction, useCall } from '../lib/api'
import { Page } from '../lib/page'
import { SearchBox, matches } from '../lib/search'
import { Badge, Banner, Button, Card, Empty, ErrorBox, ExtLink, Field, Loading, fmtDate } from '../lib/ui'

export function Companies({ initialId, go }: { initialId: number | null; go: (t: string) => void }) {
  const [sel, setSel] = useState<number | null>(initialId); const list = useCall<any[]>('company.list'); const [fq, setFq] = useState('')
  return <Page title="Company Intelligence" subtitle="Verified facts carry a source URL. AI text is labelled as interpretation.">
    <div className="split" style={{ gridTemplateColumns: '360px 1fr' }}>
      <div><div style={{ marginBottom: 8 }}><SearchBox value={fq} onChange={setFq} placeholder="Search companies…" width={360} /></div><Card pad={false}>{list.loading && !list.data ? <Loading /> : list.error ? <ErrorBox message={list.error} retry={list.reload} /> : !list.data?.length ? <Empty title="No companies yet">Companies appear when jobs are discovered.</Empty> :
        <table className="tbl"><thead><tr><th>Company</th><th className="num">Jobs</th><th className="num">Contacts</th></tr></thead><tbody>
          {list.data.filter((c) => matches(c, fq, ['name'])).map((c) => <tr key={c.id} className={sel === c.id ? 'sel' : ''} onClick={() => setSel(c.id)}><td><div className="ell" style={{ maxWidth: 200 }}>{c.name}</div></td><td className="num">{c.jobs}</td><td className="num">{c.contacts}</td></tr>)}</tbody></table>}</Card></div>
      {sel ? <CompanyPanel id={sel} go={go} onChange={list.reload} /> : <Card><Empty title="Select a company" /></Card>}
    </div></Page>
}

function CompanyPanel({ id, go, onChange }: { id: number; go: (t: string) => void; onChange: () => void }) {
  const { data, loading, error, reload } = useCall<any>('company.get', { id }); const { busy, run } = useAction()
  const [liSugg, setLiSugg] = useState<any[] | null>(null); const [site, setSite] = useState(''); const [li, setLi] = useState(''); const [sugg, setSugg] = useState<any[] | null>(null); const [found, setFound] = useState<any>(null)
  if (loading && !data) return <Card><Loading /></Card>
  if (error || !data) return <ErrorBox message={error ?? 'Not found'} retry={reload} />
  const { company: c, verifiedFacts, openJobs, interpretation } = data; const after = async () => { await reload(); onChange() }
  return <div className="grid">
    <Card title={c.name} actions={<><Button sm onClick={() => go(`recruiters/${id}`)}>Recruiters</Button><Button sm onClick={() => go(`research/${id}`)}>Emails</Button></>}>
      <dl className="kv"><dt>Website</dt><dd><ExtLink href={c.website}>{c.website ?? ''}</ExtLink>{!c.website && <span className="muted">not set</span>}</dd><dt>LinkedIn page</dt><dd><ExtLink href={c.linkedin_url}>{c.linkedin_url ?? ''}</ExtLink>{!c.linkedin_url && <span className="muted">not set</span>}</dd><dt>Last verified</dt><dd>{fmtDate(c.verified_at)}</dd></dl>
      <div className="row wrap" style={{ marginTop: 12 }}>
        <input className="input grow" aria-label="Company website URL" placeholder="https://company.com" value={site} onChange={(e) => setSite(e.target.value)} />
        <Button busy={busy} disabled={!site} onClick={async () => { await run(async () => { await call('company.setWebsite', { id, url: site }); setSite(''); await after() }, 'Website saved') }}>Set website</Button></div>
      <div className="row wrap" style={{ marginTop: 8 }}>
        <input className="input grow" aria-label="Company LinkedIn URL" placeholder="https://www.linkedin.com/company/…" value={li} onChange={(e) => setLi(e.target.value)} />
        <Button busy={busy} disabled={!li} onClick={async () => { await run(async () => { await call('company.setLinkedIn', { id, url: li }); setLi(''); await after() }, 'LinkedIn saved') }}>Save</Button>
        <Button busy={busy} onClick={async () => { const r = await run(() => call('company.suggestLinkedIn', { id })); if (r) setLiSugg(r) }}>Find page</Button></div>
      {liSugg && <div style={{ marginTop: 8 }}>{!liSugg.length ? <Banner>No LinkedIn company page found in the search results.</Banner> : <ul className="list">{liSugg.map((s: any) => <li key={s.url} className="row"><span className="grow"><ExtLink href={s.url}>{s.title || s.url}</ExtLink><div className="faint">{s.url}</div></span><Button sm onClick={() => run(async () => { await call('company.setLinkedIn', { id, url: s.url }); setLiSugg(null); await after() }, 'LinkedIn saved')}>Use</Button></li>)}</ul>}</div>}
      <div className="row" style={{ marginTop: 12 }}>
        <Button busy={busy} onClick={async () => { const r = await run(() => call('company.suggestWebsite', { id })); if (r) setSugg(r) }}>Suggest website (search)</Button>
        <Button primary busy={busy} disabled={!c.website} title={c.website ? '' : 'Set the website first'} onClick={() => run(async () => { await call('company.research', { id }); await after() }, 'Research complete')}>Research from website</Button>
        <Button busy={busy} disabled={!c.website} onClick={async () => { const r = await run(() => call('company.publicEmails', { id })); if (r) setFound(r) }}>Find public emails</Button></div>
      {sugg && <div style={{ marginTop: 10 }}>{!sugg.length ? <Banner>No candidates found (or no search provider configured: see Settings).</Banner> : <><h3>Candidates: confirm before use</h3><ul className="list">{sugg.map((s: any) => <li key={s.url} className="row"><span className="grow"><ExtLink href={s.url}>{s.title || s.url}</ExtLink><div className="faint">{s.url}</div></span><Button sm onClick={() => run(async () => { await call('company.setWebsite', { id, url: s.url }); setSugg(null); await after() }, 'Website saved')}>Use</Button></li>)}</ul></>}</div>}
      {found && <div style={{ marginTop: 10 }}><h3>Public emails on the company site</h3>{!found.length ? <span className="muted">None found.</span> : <ul className="list">{found.map((e: any, i: number) => <li key={i} className="mono">{e.email ?? JSON.stringify(e)} <span className="faint">{e.source_url ?? ''}</span></li>)}</ul>}</div>}
    </Card>
    <Card title="Verified facts"><p className="faint" style={{ marginTop: 0 }}>Every row links to the page it came from.</p>{!verifiedFacts.length ? <span className="muted">None yet.</span> : <ul className="list">{verifiedFacts.map((f: any, i: number) => <li key={i}><b>{f.field}:</b> {f.value}<div className="faint"><ExtLink href={f.source_url}>{f.source_url}</ExtLink> · {fmtDate(f.observed_at)}</div></li>)}</ul>}</Card>
    <Card title="AI interpretation" actions={<Button sm busy={busy} onClick={() => run(async () => { await call('company.summarize', { id }); await after() }, 'Summary saved')}>Generate</Button>}>
      <Badge kind="warn">not verified</Badge>{interpretation.summary ? <><p>{interpretation.summary}</p><p className="muted">{interpretation.relevance}</p></> : <p className="muted">No summary. It is built only from the verified facts above.</p>}</Card>
    <Card title="Jobs at this company">{openJobs.length ? <ul className="list">{openJobs.map((j: any) => <li key={j.id}><a href={`#/job/${j.id}`}>{j.title}</a> <Badge>{j.status.replace(/_/g, ' ')}</Badge></li>)}</ul> : <span className="muted">None.</span>}</Card>
  </div>
}
