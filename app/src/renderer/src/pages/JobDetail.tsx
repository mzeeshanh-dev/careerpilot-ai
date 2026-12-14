import { useState } from 'react'
import { call, useAction, useCall } from '../lib/api'
import { Page } from '../lib/page'
import { Badge, Banner, Button, Card, Empty, ErrorBox, ExtLink, Loading, Score, Tabs, VerdictBadge, fmtDate, fmtDateTime, salary } from '../lib/ui'

export function JobDetail({ id, go }: { id: number; go: (t: string) => void }) {
  const { data, loading, error, reload } = useCall<any>('jobs.get', { id }, [])
  const [tab, setTab] = useState('overview'); const { busy, run } = useAction()
  if (loading && !data) return <Page title="Job"><Loading rows={8} /></Page>
  if (error || !data) return <Page title="Job"><ErrorBox message={error ?? 'Not found'} retry={reload} /></Page>
  const { job, ranking: r, requirements, evidence } = data
  const act = (fn: () => Promise<unknown>, msg: string) => run(async () => { await fn(); await reload() }, msg)
  return (
    <Page title={job.title} subtitle={<>{job.company_name} · {job.location ?? 'location not stated'} · <Badge>{job.status.replace(/_/g, ' ')}</Badge></>}
      actions={<><Button onClick={() => go('discover')}>Back</Button>
        <Button busy={busy} onClick={() => act(() => call('jobs.rank', { id }), 'Ranked from stored facts')}>Re-rank</Button>
        <Button busy={busy} title="Uses your configured AI provider" onClick={() => act(() => call('jobs.aiRank', { id }), 'AI-assisted ranking saved')}>AI rank</Button>
        {job.status !== 'shortlisted' && job.status !== 'applied' ? <Button primary busy={busy} onClick={() => act(() => call('jobs.setStatus', { id, status: 'shortlisted' }), 'Shortlisted')}>Shortlist</Button>
          : <Button primary onClick={() => go(`workspace/${id}`)}>Open workspace</Button>}<Button primary onClick={() => go(`applyhub/${id}`)}>Apply Hub</Button>
        {job.status !== 'rejected' && <Button busy={busy} onClick={() => act(() => call('jobs.setStatus', { id, status: 'rejected', reason: 'rejected by user' }), 'Rejected')}>Reject</Button>}</>}>
      {r?.vetoed ? <Banner kind="bad"><b>Hard rejection:</b> {r.hard_reject_reasons.join('; ')}. The score cannot override this.</Banner> : null}
      {r && r.location_verdict !== 'PASS' && !r.vetoed && <Banner kind="warn"><b>Not yet eligible-verified:</b> {r.location_unverified.length ? `unknown: ${r.location_unverified.join(', ')}` : r.location_reasons.join('; ')}. Check the original posting.</Banner>}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'overview', label: 'Overview' }, { id: 'match', label: 'Match & evidence' }, { id: 'company', label: 'Company & contacts' }, { id: 'history', label: 'Activity' }]} />
      {tab === 'overview' && <div className="split">
        <Card title="Description"><div className="prose">{job.description ?? <span className="muted">No description was retrieved from the source. Open the original posting.</span>}</div></Card>
        <div className="grid">
          <Card title="Facts"><dl className="kv">
            <dt>Original posting</dt><dd><ExtLink href={job.url}>{job.url ? 'Open' : ''}</ExtLink></dd><dt>Apply link</dt><dd><ExtLink href={job.application_url}>{job.application_url ? 'Open' : ''}</ExtLink></dd>
            <dt>Source</dt><dd>{data.source?.name ?? '—'} · <Badge kind={job.evidence_kind?.includes('employer') || job.evidence_kind === 'ats_page' ? 'ok' : 'info'}>{data.verificationLabel}</Badge></dd>
            <dt>Posted</dt><dd>{fmtDate(job.posted_date)} {job.date_source && <span className="faint">({job.date_source})</span>}</dd><dt>First seen</dt><dd>{fmtDate(job.first_seen)}</dd><dt>Deadline</dt><dd>{fmtDate(job.deadline)}</dd>
            <dt>Setup</dt><dd>{job.work_arrangement ?? 'not stated'}</dd><dt>Employment</dt><dd>{job.employment_type?.replace('_', ' ') ?? 'not stated'}</dd><dt>Seniority</dt><dd>{job.seniority ?? 'not stated'}</dd>
            <dt>Experience</dt><dd>{job.years_min ? `${job.years_min}+ years` : 'not stated'}</dd><dt>Salary</dt><dd>{salary(job) ?? 'not stated'}</dd>
            <dt>Working hours</dt><dd>{job.working_hours ?? 'not stated'} {job.night_shift === true && <Badge kind="bad">night shift</Badge>}</dd>
            <dt>Pakistan hiring</dt><dd>{job.pakistan_eligibility ?? 'not stated'}</dd></dl></Card>
          <Card title="Requirements">{requirements.length === 0 ? <span className="muted">None extracted. Use AI extraction.</span> :
            ['required', 'preferred', 'nice_to_have', 'deal_breaker'].map((k) => { const l = requirements.filter((x: any) => x.kind === k); return l.length ? <div key={k} style={{ marginBottom: 8 }}><h3>{k.replace('_', ' ')}</h3><div className="row wrap" style={{ marginTop: 4 }}>{l.map((x: any) => <Badge key={x.skill} kind={k === 'deal_breaker' ? 'bad' : undefined}>{x.skill}</Badge>)}</div></div> : null })}
            <Button sm busy={busy} onClick={() => act(() => call('jobs.extractRequirements', { id }), 'Requirements extracted')}>Extract with AI</Button></Card>
        </div></div>}
      {tab === 'match' && <div className="grid c2">
        <Card title="Suitability">{!r ? <Empty title="Not ranked yet">Press Re-rank. Jobs lacking skills data need AI or manual scores.</Empty> : <>
          <div className="row" style={{ marginBottom: 10 }}><span style={{ fontSize: 28 }}><Score score={r.overall} provisional={r.provisional} vetoed={r.vetoed} /></span><Badge kind="accent">{r.band}</Badge><VerdictBadge v={r.location_verdict} />{r.provisional ? <Badge kind="warn" title="Behavioral profile is pending; remaining weights were rescaled">provisional</Badge> : null}</div>
          <dl className="kv"><dt>Technical (30%)</dt><dd>{r.technical ?? '—'}</dd><dt>Experience (25%)</dt><dd>{r.experience ?? <span className="faint">unknown</span>}</dd><dt>Behavioral (15%)</dt><dd>{r.behavioral ?? <span className="faint">pending</span>}</dd><dt>Career alignment (30%)</dt><dd>{r.career ?? '—'}</dd>
            <dt>Scored by</dt><dd>{r.scorer}</dd><dt>Verification</dt><dd>{r.verification_confidence}</dd><dt>Location rules</dt><dd>{r.location_reasons.join('; ') || '—'}</dd></dl></>}</Card>
        <Card title="Strengths, gaps and concerns">{!r ? <span className="muted">—</span> : <>
          {[['Strengths', r.strengths], ['Gaps', r.gaps], ['Concerns', r.concerns], ['Missing skills', r.missing_skills]].map(([t, l]: any) => l.length ? <div key={t} style={{ marginBottom: 8 }}><h3>{t}</h3><ul className="list">{l.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div> : null)}
          {!r.strengths.length && !r.gaps.length && !r.concerns.length && <span className="muted">No notes stored for this ranking.</span>}</>}</Card>
        <Card title="Evidence"><ul className="list">{evidence.map((e: any) => <li key={e.id}>{e.field}: <ExtLink href={e.source_url}>{e.source_url ?? 'n/a'}</ExtLink> <Badge>{e.evidence_kind ?? 'n/a'}</Badge><div className="faint">{fmtDateTime(e.observed_at)}</div></li>)}</ul></Card>
        <Card title="Ranking history"><ul className="list">{data.rankingHistory.map((h: any) => <li key={h.id}>{fmtDateTime(h.created_at)} · <b>{h.overall}</b> {h.band} <span className="faint">({h.scorer}{h.provisional ? ', provisional' : ''})</span></li>)}</ul></Card>
      </div>}
      {tab === 'company' && <CompanyBlock job={job} go={go} />}
      {tab === 'history' && <Card pad={false}><table className="tbl"><tbody>{data.activity.map((a: any, i: number) => <tr key={i}><td className="muted" style={{ width: 170 }}>{fmtDateTime(a.ts)}</td><td>{a.action}</td><td className="faint mono">{a.detail}</td></tr>)}</tbody></table></Card>}
    </Page>
  )
}

function CompanyBlock({ job, go }: { job: any; go: (t: string) => void }) {
  const co = useCall<any>('company.get', { id: job.company_id }); const ct = useCall<any[]>('contacts.list', { companyId: job.company_id })
  if (co.loading || ct.loading) return <Loading />
  const c = co.data?.company
  return <div className="grid c2">
    <Card title="Company" actions={<Button sm onClick={() => go(`companies/${job.company_id}`)}>Open intelligence</Button>}>
      <dl className="kv"><dt>Name</dt><dd>{c?.name}</dd><dt>Website</dt><dd><ExtLink href={c?.website}>{c?.website ?? ''}</ExtLink>{!c?.website && <span className="muted">not set</span>}</dd><dt>LinkedIn</dt><dd><ExtLink href={c?.linkedin_url}>{c?.linkedin_url ?? ''}</ExtLink></dd>
        <dt>Last verified</dt><dd>{fmtDate(c?.verified_at)}</dd></dl></Card>
    <Card title="Contacts" actions={<Button sm onClick={() => go(`recruiters/${job.company_id}`)}>Recruiters & HR</Button>}>
      {!ct.data?.length ? <span className="muted">No contacts recorded. Missing contacts are a valid result.</span> : <ul className="list">{ct.data.map((p) => <li key={p.id}>{p.full_name} <span className="muted">{p.title}</span> <Badge kind={p.relevance.startsWith('confirmed') ? 'ok' : undefined}>{p.relevance.replace(/_/g, ' ')}</Badge></li>)}</ul>}</Card>
  </div>
}
