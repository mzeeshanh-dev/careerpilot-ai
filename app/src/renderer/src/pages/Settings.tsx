import { useEffect, useState } from 'react'
import { call, useAction, useCall } from '../lib/api'
import { Page } from '../lib/page'
import { Badge, Banner, Button, Card, ErrorBox, Field, Loading, fmtDateTime } from '../lib/ui'

export function Automation() {
  const st = useCall<any[]>('automation.state'); const hist = useCall<any[]>('automation.history'); const { busy, run } = useAction()
  const reload = async () => { await st.reload(); await hist.reload() }
  return <Page title="Automation & Scheduler" subtitle="Runs only while the app is open. No Claude Code session is needed.">
    <Banner>Everything runs inside the app: opening it starts the backend and scheduler (tasks missed while it was closed run once), closing it stops everything. A failed task retries up to 3 times, 15 minutes apart.</Banner>
    {st.error && <ErrorBox message={st.error} retry={st.reload} />}
    <Card pad={false}>{!st.data ? <Loading /> : <table className="tbl"><thead><tr><th>Task</th><th>On</th><th>Schedule</th><th>Last run</th><th>Next run</th><th>Status</th><th /></tr></thead><tbody>{st.data.map((t) => <tr key={t.id} style={{ cursor: 'default' }}>
      <td><b>{t.label}</b><div className="faint">{t.description}</div></td>
      <td><input type="checkbox" aria-label={`Enable ${t.label}`} checked={t.enabled} onChange={(e) => run(async () => { await call('automation.configure', { id: t.id, enabled: e.target.checked }); await reload() })} /></td>
      <td>{t.schedule?.type === 'daily' ? <input className="input" style={{ width: 90 }} type="time" aria-label="Daily time" value={t.schedule.time} onChange={(e) => e.target.value && run(async () => { await call('automation.configure', { id: t.id, schedule: { type: 'daily', time: e.target.value } }); await reload() })} />
        : <span className="row"><input className="input" style={{ width: 70 }} type="number" min={1} aria-label="Every N minutes" defaultValue={t.schedule?.minutes} onBlur={(e) => Number(e.target.value) > 0 && Number(e.target.value) !== t.schedule?.minutes && run(async () => { await call('automation.configure', { id: t.id, schedule: { type: 'interval', minutes: Number(e.target.value) } }); await reload() })} /> min</span>}</td>
      <td className="muted">{fmtDateTime(t.last_run_at)}</td><td className="muted">{t.enabled ? fmtDateTime(t.next_run_at) : '—'}</td>
      <td><Badge kind={t.last_status === 'failed' ? 'bad' : t.last_status === 'ok' ? 'ok' : undefined} title={t.last_message}>{t.last_status ?? 'never run'}</Badge></td>
      <td className="right"><Button sm busy={busy} onClick={() => run(async () => { await call('automation.run', { id: t.id }); await reload() }, 'Task finished')}>Run now</Button></td></tr>)}</tbody></table>}</Card>
    <h2 style={{ margin: '18px 0 8px' }}>Run history</h2>
    <Card pad={false}><table className="tbl"><thead><tr><th>Task</th><th>Started</th><th>Trigger</th><th>Result</th><th>Message</th></tr></thead><tbody>{hist.data?.map((r) => <tr key={r.id} style={{ cursor: 'default' }}><td>{r.task_id}</td><td className="muted">{fmtDateTime(r.started_at)}</td><td>{r.trigger}</td><td><Badge kind={r.status === 'failed' ? 'bad' : r.status === 'ok' ? 'ok' : undefined}>{r.status}</Badge></td><td className="muted"><div className="ell">{r.message}</div></td></tr>)}</tbody></table></Card>
  </Page>
}

export function Settings() {
  const { data, error, reload } = useCall<any>('settings.get'); const info = useCall<any>('system.info'); const backups = useCall<string[]>('system.backups'); const { busy, run } = useAction()
  if (error) return <Page title="Settings & Integrations"><ErrorBox message={error} retry={reload} /></Page>
  if (!data) return <Page title="Settings & Integrations"><Loading rows={8} /></Page>
  return <Page title="Settings & Integrations" subtitle="Secrets are encrypted with Windows DPAPI and never shown again after saving.">
    <div className="grid c2">
      <SmtpForm d={data} reload={reload} />
      <ImapForm d={data} reload={reload} />
      <AiForm d={data} reload={reload} />
      <ProviderForm d={data} reload={reload} />
      <ProfileCard />
      <Card title="Sending limits"><Limits d={data} reload={reload} /></Card>
      <Card title="Data & backups">
        <dl className="kv"><dt>Data folder</dt><dd className="mono">{data.dataDir}</dd><dt>Private profile folder</dt><dd className="mono">{data.privateDir}</dd><dt>Database</dt><dd>{info.data ? <Badge kind={info.data.db === 'ok' ? 'ok' : 'bad'}>integrity: {info.data.db}</Badge> : '…'} · {info.data?.jobs} jobs</dd><dt>Backups</dt><dd>{backups.data?.length ?? 0} {backups.data?.[0] && <span className="faint">(latest {backups.data[0]})</span>}</dd></dl>
        <div className="row wrap" style={{ marginTop: 10 }}>
          <Button busy={busy} onClick={() => run(async () => { const r = await call('system.backup'); await backups.reload(); return r }, 'Backup created')}>Back up now</Button>
          <Button busy={busy} onClick={() => run(() => call('profile.import'), 'Profile re-imported')}>Import profile</Button>
          <Button busy={busy} onClick={() => run(async () => { const r = await window.careerpilot.importMasterCv(); if (!r.ok) throw new Error(r.error); if (!r.data) throw new Error('cancelled') }, 'Master CV imported')}>Import master CV…</Button>
          <Button busy={busy} onClick={() => run(() => call('system.importLegacy'), 'Legacy jobs imported')}>Import legacy jobs</Button></div>
        <p className="faint">Restore: quit the app, copy a file from the backups folder over <span className="mono">careerpilot.db</span>.</p>
      </Card>
    </div></Page>
}

function SecretField({ name, label, set, reload, hint }: { name: string; label: string; set: boolean; reload: () => void; hint?: string }) {
  const [v, setV] = useState(''); const { busy, run } = useAction()
  return <Field label={label} hint={hint}><div className="row"><input className="input" type="password" autoComplete="off" placeholder={set ? '•••••••• (saved)' : 'not set'} value={v} onChange={(e) => setV(e.target.value)} />
    <Button busy={busy} disabled={!v} onClick={() => run(async () => { await call('settings.setSecret', { name, value: v }); setV(''); reload() }, 'Saved securely')}>Save</Button>
    {set && <Button busy={busy} danger onClick={() => run(async () => { await call('settings.deleteSecret', { name }); reload() }, 'Removed')}>Remove</Button>}</div></Field>
}
const Status = ({ ok, label }: { ok: boolean; label?: string }) => <Badge kind={ok ? 'ok' : 'warn'}>{ok ? (label ?? 'configured') : 'awaiting credentials'}</Badge>

function SmtpForm({ d, reload }: { d: any; reload: () => void }) {
  const [v, setV] = useState<any>(d.smtp ?? { host: '', port: 465, security: 'ssl', username: '', fromName: '', fromEmail: '', replyTo: '' }); const { busy, run } = useAction(); const s = (k: string, n?: boolean) => (e: any) => setV({ ...v, [k]: n ? Number(e.target.value) : e.target.value })
  return <Card title="Email sending (SMTP)" actions={<Status ok={!!d.smtp && d.secrets['smtp.password']} />}>
    <div className="grid c2"><Field label="Host"><input className="input" value={v.host} onChange={s('host')} placeholder="smtp.gmail.com" /></Field><Field label="Port"><input className="input" type="number" value={v.port} onChange={s('port', true)} /></Field></div>
    <div className="grid c2"><Field label="Security"><select className="select" value={v.security} onChange={s('security')}><option value="ssl">SSL/TLS</option><option value="starttls">STARTTLS</option><option value="none">None (not recommended)</option></select></Field><Field label="Username"><input className="input" value={v.username} onChange={s('username')} /></Field></div>
    <div className="grid c2"><Field label="From name"><input className="input" value={v.fromName} onChange={s('fromName')} /></Field><Field label="From email"><input className="input" value={v.fromEmail} onChange={s('fromEmail')} /></Field></div>
    <SecretField name="smtp.password" label="Password / app password" set={d.secrets['smtp.password']} reload={reload} hint="Gmail needs an app password; your normal password will not work." />
    <div className="row"><Button primary busy={busy} onClick={() => run(async () => { await call('settings.save', { key: 'smtp', value: { ...v, replyTo: v.replyTo || '' } }); reload() }, 'SMTP settings saved')}>Save settings</Button>
      <Button busy={busy} onClick={() => run(() => call('mail.testConnection'), 'Connection OK')}>Test connection</Button></div></Card>
}
function ImapForm({ d, reload }: { d: any; reload: () => void }) {
  const [v, setV] = useState<any>(d.imap ?? { host: '', port: 993, security: 'ssl', username: '' }); const { busy, run } = useAction(); const s = (k: string, n?: boolean) => (e: any) => setV({ ...v, [k]: n ? Number(e.target.value) : e.target.value })
  return <Card title="Inbox sync (IMAP)" actions={<Status ok={!!d.imap && d.secrets['imap.password']} />}>
    <div className="grid c2"><Field label="Host"><input className="input" value={v.host} onChange={s('host')} placeholder="imap.gmail.com" /></Field><Field label="Port"><input className="input" type="number" value={v.port} onChange={s('port', true)} /></Field></div>
    <div className="grid c2"><Field label="Security"><select className="select" value={v.security} onChange={s('security')}><option value="ssl">SSL/TLS</option><option value="starttls">STARTTLS</option><option value="none">None</option></select></Field><Field label="Username"><input className="input" value={v.username} onChange={s('username')} /></Field></div>
    <SecretField name="imap.password" label="Password / app password" set={d.secrets['imap.password']} reload={reload} />
    <Button primary busy={busy} onClick={() => run(async () => { await call('settings.save', { key: 'imap', value: v }); reload() }, 'IMAP settings saved')}>Save settings</Button>
    <p className="faint">Read-only: the app searches your inbox for replies and never deletes or sends from it. Gmail API OAuth is not implemented.</p></Card>
}
function AiForm({ d, reload }: { d: any; reload: () => void }) {
  const [v, setV] = useState<any>(d.ai ?? { provider: 'none', model: '', baseUrl: '' }); const { busy, run } = useAction()
  return <Card title="AI provider" actions={<Status ok={!!d.ai && d.ai.provider !== 'none' && (d.secrets['ai.apiKey'] || d.ai.provider === 'openai_compatible' || d.ai.provider === 'claude_cli')} />}>
    <Banner>{v.provider === 'claude_cli' ? 'Uses the Claude Code CLI already installed and logged in on this PC (your Claude subscription, no API key). It runs with all tools disabled. Model: “default” or an alias such as sonnet. Base URL/path is optional.' : null} {v.provider !== 'claude_cli' && <>An API key is required and billed separately. A Claude Pro/Max subscription does not include API access. For Groq or a local model choose “OpenAI-compatible”.</>}</Banner>
    <Field label="Provider"><select className="select" value={v.provider} onChange={(e) => setV({ ...v, provider: e.target.value })}><option value="none">None</option><option value="anthropic">Anthropic</option><option value="openai">OpenAI</option><option value="openai_compatible">OpenAI-compatible (Groq, Ollama…)</option><option value="claude_cli">Claude Code CLI (uses your Claude login)</option></select></Field>
    <div className="grid c2"><Field label="Model"><input className="input" value={v.model} onChange={(e) => setV({ ...v, model: e.target.value })} placeholder="model id" /></Field><Field label="Base URL (compatible only)"><input className="input" value={v.baseUrl ?? ''} onChange={(e) => setV({ ...v, baseUrl: e.target.value })} placeholder="http://localhost:11434/v1" /></Field></div>
    <SecretField name="ai.apiKey" label="API key" set={d.secrets['ai.apiKey']} reload={reload} />
    <div className="row"><Button primary busy={busy} disabled={v.provider === 'none' || !v.model} onClick={() => run(async () => { await call('settings.save', { key: 'ai', value: { ...v, baseUrl: v.baseUrl || '' } }); reload() }, 'AI settings saved')}>Save settings</Button>
      <Button busy={busy} onClick={() => run(async () => { const r = await call('settings.testAi'); return r }, 'AI provider responded')}>Test</Button></div></Card>
}
function ProviderForm({ d, reload }: { d: any; reload: () => void }) {
  const [sp, setSp] = useState(d.searchProvider?.provider ?? 'claude_cli'); const [ed, setEd] = useState(d.emailDiscovery?.provider ?? 'none'); const { busy, run } = useAction()
  return <Card title="Research providers">
    <Banner>Default is free: web research runs through your own Claude Code login (read-only web search, no API key). Brave and Hunter are optional paid-key alternatives.</Banner>
    <Field label="Web search (company website, LinkedIn pages, recruiters)"><div className="row"><select className="select" value={sp} onChange={(e) => setSp(e.target.value)}><option value="claude_cli">Claude Code web search (free)</option><option value="brave">Brave Search API (key)</option><option value="none">None</option></select><Status ok={sp === 'claude_cli' || (sp === 'brave' && d.secrets['brave.apiKey'])} label={sp === 'claude_cli' ? 'free, no key' : 'configured'} /></div></Field>
    {sp === 'brave' && <SecretField name="brave.apiKey" label="Brave Search API key" set={d.secrets['brave.apiKey']} reload={reload} />}
    <Field label="Email discovery"><div className="row"><select className="select" value={ed} onChange={(e) => setEd(e.target.value)}><option value="none">Public pages of the company site (free)</option><option value="hunter">Hunter (key)</option></select><Status ok={ed === 'none' || (ed === 'hunter' && d.secrets['hunter.apiKey'])} label={ed === 'none' ? 'free, no key' : 'configured'} /></div></Field>
    {ed === 'hunter' && <SecretField name="hunter.apiKey" label="Hunter API key" set={d.secrets['hunter.apiKey']} reload={reload} hint="Snov and Apollo adapters are not implemented." />}
    <Button primary busy={busy} onClick={() => run(async () => { await call('settings.save', { key: 'searchProvider', value: { provider: sp } }); await call('settings.save', { key: 'emailDiscovery', value: { provider: ed } }); reload() }, 'Saved')}>Save selection</Button></Card>
}
function ProfileCard() {
  const { data, reload } = useCall<any>('profile.get'); const { busy, run } = useAction(); const [v, setV] = useState<any>(null)
  useEffect(() => { if (data) setV({ years: data.profile.yearsExperience ?? '', titles: (data.profile.targetTitles ?? []).join(', '), primary: (data.profile.primarySkills ?? []).join(', '), secondary: (data.profile.secondarySkills ?? []).join(', ') }) }, [data])
  if (!v) return <Card title="Candidate profile"><Loading rows={2} /></Card>
  const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)
  return <Card title="Candidate profile (used for ranking)">
    <p className="faint" style={{ marginTop: 0 }}>{data.profile.name ? `Loaded: ${data.profile.name}.` : 'No profile loaded: press Import profile below.'} Ranking needs your years of experience; leave it empty and experience-fit stays "unknown".</p>
    <Field label="Years of professional experience"><input className="input" type="number" min={0} step={0.5} value={v.years} onChange={(e) => setV({ ...v, years: e.target.value })} /></Field>
    <Field label="Target job titles (comma separated)"><input className="input" value={v.titles} onChange={(e) => setV({ ...v, titles: e.target.value })} /></Field>
    <Field label="Primary skills"><input className="input" value={v.primary} onChange={(e) => setV({ ...v, primary: e.target.value })} /></Field>
    <Field label="Secondary skills"><input className="input" value={v.secondary} onChange={(e) => setV({ ...v, secondary: e.target.value })} /></Field>
    <Button primary busy={busy} onClick={() => run(async () => { await call('profile.save', { yearsExperience: v.years === '' ? null : Number(v.years), targetTitles: list(v.titles), primarySkills: list(v.primary), secondarySkills: list(v.secondary) }); await reload() }, 'Profile saved')}>Save profile</Button></Card>
}
function Limits({ d, reload }: { d: any; reload: () => void }) {
  const [v, setV] = useState(d.emailLimits ?? { dailyLimit: 10, minIntervalSeconds: 60 }); const { busy, run } = useAction(); useEffect(() => { if (d.emailLimits) setV(d.emailLimits) }, [d.emailLimits])
  return <><div className="grid c2"><Field label="Max emails per day"><input className="input" type="number" min={1} max={50} value={v.dailyLimit} onChange={(e) => setV({ ...v, dailyLimit: Number(e.target.value) })} /></Field><Field label="Min seconds between emails"><input className="input" type="number" min={0} value={v.minIntervalSeconds} onChange={(e) => setV({ ...v, minIntervalSeconds: Number(e.target.value) })} /></Field></div>
    <Button primary busy={busy} onClick={() => run(async () => { await call('settings.save', { key: 'emailLimits', value: v }); reload() }, 'Limits saved')}>Save limits</Button>
    <p className="faint">Every email needs your approval. Bulk sending does not exist. The same address is blocked for 30 days after a send.</p></>
}
