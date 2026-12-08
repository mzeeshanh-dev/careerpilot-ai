import { call, useAction } from '../lib/api'
import { Page } from '../lib/page'
import { Badge, Banner, Button, Card, Empty, ErrorBox, Loading, Score, Stat, VerdictBadge, fmtDateTime } from '../lib/ui'

export function Dashboard({ go, data, loading, error, reload }: { go: (t: string) => void; data: any; loading: boolean; error: string | null; reload: () => void }) {
  const { busy, run } = useAction()
  if (loading && !data) return <Page title="Dashboard"><Loading rows={6} /></Page>
  if (error || !data) return <Page title="Dashboard"><ErrorBox message={error ?? 'No data'} retry={reload} /></Page>
  const lr = data.lastRun
  return (
    <Page title="Dashboard" subtitle={lr ? `Last discovery: ${fmtDateTime(lr.finished_at ?? lr.started_at)} (${lr.status})` : 'No discovery run yet'}
      actions={<Button primary busy={busy} onClick={() => run(async () => { const r = await call('discovery.run'); reload(); return r }, 'Discovery finished')}>Run discovery now</Button>}>
      {!data.profileLoaded && <Banner kind="warn">No candidate profile loaded. Put your profile files in the private folder (Settings shows the path) and press “Import profile”.</Banner>}
      {!data.aiConfigured && <Banner>AI features are off. Add your own provider API key in Settings → AI. (A Claude Pro subscription does not include API access.) Ranking still works from stored facts.</Banner>}
      <div className="grid c4" style={{ marginBottom: 14 }}>
        <Stat label="Jobs discovered" value={data.totalJobs} sub={`${data.newToday} new today`} onClick={() => go('discover')} />
        <Stat label="High-fit (75+, eligible)" value={data.highFit} onClick={() => go('discover')} />
        <Stat label="Need verification" value={data.needsVerification} sub="location / hours / eligibility unknown" onClick={() => go('discover')} />
        <Stat label="Applications in progress" value={data.inProgress} onClick={() => go('tracker')} />
      </div>
      <div className="split">
        <Card title="Top matches" actions={<Button sm ghost onClick={() => go('discover')}>All jobs</Button>} pad={false}>
          {data.topJobs.length === 0 ? <Empty title="No ranked jobs yet">Run discovery, or add a job manually from Discover Jobs.</Empty> :
            <table className="tbl"><thead><tr><th>Role</th><th>Company</th><th>Eligibility</th><th className="num">Score</th></tr></thead><tbody>
              {data.topJobs.map((j: any) => <tr key={j.id} onClick={() => go(`job/${j.id}`)}><td><div className="ell">{j.title}</div></td><td className="muted">{j.company_name}</td><td><VerdictBadge v={j.location_verdict} /></td><td className="num"><Score score={j.score} provisional={j.provisional} vetoed={j.vetoed} /></td></tr>)}</tbody></table>}
        </Card>
        <div className="grid">
          <Card title="Follow-ups due">
            {data.followUps.length === 0 ? <span className="muted">Nothing due.</span> : <ul className="list">{data.followUps.map((f: any) =>
              <li key={f.id}><a href={`#/tracker/${f.application_id}`}>{f.title}</a> <span className="muted">· {f.company_name}</span><div className="faint">due {fmtDateTime(f.due_at)} {f.note && `· ${f.note}`}</div></li>)}</ul>}
          </Card>
          <Card title="Recent replies">
            {data.recentReplies.length === 0 ? <span className="muted">No replies synced. {data.smtpConfigured ? 'Configure IMAP in Settings to read replies.' : ''}</span> :
              <ul className="list">{data.recentReplies.map((r: any) => <li key={r.id}>{r.subject}<div className="faint">{r.from_addr} · {fmtDateTime(r.received_at)} <Badge kind={r.match_confidence === 'none' ? 'warn' : 'ok'}>{r.match_confidence}</Badge></div></li>)}</ul>}
          </Card>
          <Card title="Automation">
            <ul className="list">{data.automation.map((t: any) => <li key={t.id} className="row"><span className="grow">{t.label}</span>{t.enabled ? <Badge kind={t.last_status === 'failed' ? 'bad' : 'ok'}>{t.last_status ?? 'scheduled'}</Badge> : <Badge>off</Badge>}</li>)}</ul>
          </Card>
        </div>
      </div>
    </Page>
  )
}
