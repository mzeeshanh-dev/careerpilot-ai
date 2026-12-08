import { useEffect, useState } from 'react'
import { call, toast, useAction, useCall } from '../lib/api'
import { JobPicker } from '../lib/pickers'
import { Page } from '../lib/page'
import { Badge, Banner, Button, Card, Empty, ErrorBox, Loading, Tabs, fmtDateTime } from '../lib/ui'

export function Workspace({ initialJob, go }: { initialJob: number | null; go: (t: string) => void }) {
  const [jobId, setJobId] = useState<number | null>(initialJob)
  const d = useCall<any>('jobs.get', jobId ? { id: jobId } : null, [jobId]); const { busy, run } = useAction()
  const job = jobId ? d.data : null
  return <Page title="Application Workspace" subtitle="One job, its documents, contacts and emails in one place." actions={<JobPicker value={jobId} onChange={setJobId} />}>
    {!jobId ? <Card><Empty title="Pick a job">Shortlisted jobs are listed first.</Empty></Card> : d.loading && !d.data ? <Loading /> : d.error || !job ? <ErrorBox message={d.error ?? 'not found'} retry={d.reload} /> : <div className="grid c2">
      <Card title={job.job.title} actions={<Button sm onClick={() => go(`job/${jobId}`)}>Job details</Button>}>
        <p className="muted" style={{ marginTop: 0 }}>{job.job.company_name} · {job.job.location ?? 'location not stated'}</p>
        {job.ranking?.vetoed ? <Banner kind="bad">Hard-rejected: {job.ranking.hard_reject_reasons.join('; ')}</Banner> : null}
        {job.application ? <p>Application: <Badge kind="accent">{job.application.status}</Badge> <a href={`#/tracker/${job.application.id}`}>open in tracker</a></p> :
          <Button primary busy={busy} onClick={() => run(async () => { await call('applications.create', { jobId }); await d.reload() }, 'Application created')}>Start application</Button>}
        <p className="faint">Checklist</p>
        <ul className="list">{[['CV built & approved', job.documents.some((x: any) => x.kind === 'cv' && x.approved)], ['Cover letter built & approved', job.documents.some((x: any) => x.kind === 'cover_letter' && x.approved)], ['Application record', !!job.application]].map(([l, ok]: any) => <li key={l}>{ok ? '✓' : '○'} {l}</li>)}</ul>
        <div className="row"><Button onClick={() => go(`documents/${jobId}`)}>CV & cover letter</Button><Button onClick={() => go(`composer/${jobId}`)}>Write email</Button><Button onClick={() => go(`interview/${jobId}`)}>Interview prep</Button></div>
      </Card>
      <Card title="Documents">{!job.documents.length ? <span className="muted">No documents yet.</span> : <ul className="list">{job.documents.map((x: any) => <li key={x.id}>{x.kind === 'cv' ? 'CV' : 'Cover letter'} v{x.version} <Badge kind={x.approved ? 'ok' : undefined}>{x.approved ? 'approved' : x.status}</Badge><div className="faint">{x.pages ? `${x.pages} page(s)` : 'not built'} · {fmtDateTime(x.created_at)}</div></li>)}</ul>}</Card>
    </div>}</Page>
}

export function DocumentsEditor({ initialJob }: { initialJob: number | null }) {
  const [jobId, setJobId] = useState<number | null>(initialJob); const [kind, setKind] = useState<'cv' | 'cover_letter'>('cv')
  const list = useCall<any[]>('documents.list', jobId ? { jobId } : undefined, [jobId]); const [selId, setSelId] = useState<number | null>(null)
  const doc = useCall<any>('documents.get', selId ? { id: selId } : null, [selId]); const [tex, setTex] = useState(''); const [pdf, setPdf] = useState<string | null>(null); const { busy, run } = useAction()
  const versions = (list.data ?? []).filter((d) => d.kind === kind)
  useEffect(() => { if (versions.length && !versions.find((v) => v.id === selId)) setSelId(versions[0].id); if (!versions.length) setSelId(null) }, [list.data, kind])  // eslint-disable-line
  useEffect(() => { setTex(doc.data?.tex ?? ''); setPdf(null); if (doc.data?.pdf_path) call<string>('documents.pdf', { id: doc.data.id }).then(setPdf).catch(() => {}) }, [doc.data?.id, doc.data?.updated_at, doc.data?.pdf_path]) // eslint-disable-line
  const d = doc.data; const dirty = d && tex !== d.tex; const warnings: string[] = d?.warnings ?? []
  const after = async () => { await list.reload(); await doc.reload() }
  return <Page title="CV & Cover Letter" subtitle="The master CV is never modified. Each job gets its own versions." actions={<JobPicker value={jobId} onChange={setJobId} />}>
    {!jobId ? <Card><Empty title="Pick a job" /></Card> : <>
      <div className="row" style={{ marginBottom: 10 }}><Tabs value={kind} onChange={(k) => setKind(k as any)} tabs={[{ id: 'cv', label: 'CV (2 pages)' }, { id: 'cover_letter', label: 'Cover letter (1 page)' }]} />
        <span className="right row"><Button busy={busy} onClick={() => run(async () => { const r = await call('documents.generate', { jobId, kind, useAi: false }); await list.reload(); setSelId(r.id ?? r) }, 'Copied from master')}>New from master</Button>
          <Button primary busy={busy} onClick={() => run(async () => { const r = await call('documents.generate', { jobId, kind, useAi: true }); await list.reload(); setSelId(r.id ?? r) }, 'Tailored draft saved')}>Tailor with AI</Button></span></div>
      {list.error && <ErrorBox message={list.error} retry={list.reload} />}
      {!versions.length ? <Card><Empty title="No version yet">Create one from your master template, or let AI tailor it. AI output is checked for claims not in your profile.</Empty></Card> : <div className="grid c2">
        <Card title={<>Version <select className="select" style={{ width: 90, display: 'inline-block' }} aria-label="Version" value={selId ?? ''} onChange={(e) => setSelId(Number(e.target.value))}>{versions.map((v) => <option key={v.id} value={v.id}>v{v.version}</option>)}</select></>}
          actions={<><Button sm busy={busy} disabled={!dirty} onClick={() => run(async () => { await call('documents.edit', { id: d.id, tex }); await after() }, 'Saved (approval reset)')}>Save</Button>
            <Button sm busy={busy} disabled={!d || !!dirty} onClick={() => run(async () => { const r = await call('documents.build', { id: d.id }); await after(); if (!r?.ok && r?.error) toast(r.error, 'err') }, 'Built')}>Build PDF</Button></>}>
          {warnings.length > 0 && <Banner kind="warn"><b>Check these claims against your profile:</b><ul style={{ margin: '4px 0 0 16px', padding: 0 }}>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></Banner>}
          {d?.changes?.length > 0 && <p className="faint">Changes: {d.changes.join(' · ')}</p>}
          <textarea className="textarea mono" aria-label="LaTeX source" spellCheck={false} value={tex} onChange={(e) => setTex(e.target.value)} />
          {d?.build_log && <details><summary className="faint">Build log</summary><pre className="mono" style={{ whiteSpace: 'pre-wrap', maxHeight: 200, overflow: 'auto' }}>{d.build_log}</pre></details>}</Card>
        <Card title="Preview" actions={<>{d && <Badge kind={d.pages === (kind === 'cv' ? 2 : 1) ? 'ok' : d.pages ? 'bad' : undefined}>{d.pages ? `${d.pages} page(s)` : 'not built'}</Badge>}
          <Button sm disabled={!pdf} onClick={async () => { const r = await window.careerpilot.saveDocumentPdf(d.id); if (r.data) toast(`Saved ${r.data}`) }}>Export PDF</Button>
          <Button sm primary busy={busy} disabled={!d || !!dirty || !d.pdf_path} onClick={() => run(async () => { await call('documents.approve', { id: d.id }); await after() }, 'Approved')}>{d?.approved ? 'Approved' : 'Approve'}</Button></>}>
          {pdf ? <iframe className="pdf" title="PDF preview" src={`data:application/pdf;base64,${pdf}`} /> : <Empty title="No preview">Build the PDF to preview it. Approval requires the exact page count.</Empty>}</Card></div>}</>}</Page>
}
