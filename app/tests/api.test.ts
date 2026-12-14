import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBackend } from '../src/backend/app'
import { buildApi, dispatch } from '../src/backend/api'
import { fakeBox, SMTP } from './helpers'

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-')); const priv = path.join(dir, 'private'); fs.mkdirSync(priv)
  fs.writeFileSync(path.join(priv, 'CLAUDE.profile.md'), '- **Name:** Test Person\n- **Primary:** Node.js, Express.js, MongoDB\nTarget titles: Backend Developer, Node.js Developer.')
  const sent: any[] = []
  const b = await createBackend({ dataDir: path.join(dir, 'data'), privateDir: priv, templatesRoot: dir, box: fakeBox(), transportFactory: () => ({ verify: async () => true, sendMail: async (m) => { sent.push(m); return { messageId: '<a@b>' } } }) })
  const api = buildApi(b, { openExternal() {} }); const call = (c: string, p?: unknown) => dispatch(api, c, p)
  return { b, call, sent, dir }
}
const ok = async (p: Promise<any>) => { const r = await p; if (!r.ok) throw new Error(r.error); return r.data }

describe('IPC API end to end', () => {
  it('rejects unknown channels and invalid input; does not leak secrets', async () => {
    const { call, b } = await boot()
    expect(await call('nope.nothing')).toMatchObject({ ok: false }); expect(await call('__proto__')).toMatchObject({ ok: false })
    expect(await call('jobs.get', { id: 'x' })).toMatchObject({ ok: false, error: expect.stringMatching(/invalid input/) })
    await ok(call('settings.setSecret', { name: 'smtp.password', value: 'topsecret' }))
    expect(JSON.stringify(await ok(call('settings.get')))).not.toContain('topsecret'); b.close()
  })
  it('manual job -> rank (heuristic) -> shortlist -> application -> approved email -> sent only after approval', async () => {
    const { call, b, sent } = await boot()
    await ok(call('settings.save', { key: 'smtp', value: SMTP })); await ok(call('settings.setSecret', { name: 'smtp.password', value: 'pw' }))
    await ok(call('settings.save', { key: 'emailLimits', value: { dailyLimit: 5, minIntervalSeconds: 0 } }))
    const job = await ok(call('jobs.addManual', { title: 'Node.js Developer', company: 'Acme', description: 'Build APIs with Node.js, Express and MongoDB. Office in Islamabad.', workArrangement: 'onsite' }))
    await ok(call('profile.save', { yearsExperience: 2 }))
    const r = await ok(call('jobs.rank', { id: job.id })); expect(r.provisional).toBe(true); expect(r.locationVerdict).toBe('UNVERIFIED')
    await ok(call('jobs.setStatus', { id: job.id, status: 'shortlisted' }))
    const detail = await ok(call('jobs.get', { id: job.id })); expect(detail.application.status).toBe('Shortlisted'); expect(detail.verificationLabel).toBe('unverified')
    const co = detail.job.company_id
    const cid = await ok(call('contacts.addManual', { companyId: co, fullName: 'Sam Lee', title: 'Recruiter', linkedinUrl: 'https://www.linkedin.com/in/sam-lee' }))
    await ok(call('emails.addManual', { email: 'sam@acme.com', contactId: cid, companyId: co }))
    const draft = await ok(call('mail.createDraft', { to: 'sam@acme.com', subject: 'Node.js Developer role', bodyText: 'Dear Sam, I am interested in the Node.js role at Acme.', jobId: job.id, applicationId: detail.application.id, contactId: cid, kind: 'recruiter_outreach' }))
    expect((await call('mail.send', { id: draft })).ok).toBe(false); expect(sent).toHaveLength(0)
    await ok(call('mail.approve', { id: draft })); expect((await ok(call('mail.send', { id: draft }))).status).toBe('sent'); expect(sent).toHaveLength(1)
    expect((await ok(call('applications.get', { id: detail.application.id }))).emails).toHaveLength(1)
    const dash = await ok(call('dashboard.summary')); expect(dash.totalJobs).toBe(1); expect((await ok(call('emails.exportCsv')))).toMatch(/^company,/)
    b.close()
  })
  it('AI features report "not configured" instead of faking output; blocked sources cannot be enabled', async () => {
    const { call, b } = await boot()
    await ok(call('settings.save', { key: 'ai', value: { provider: 'none', model: 'x', baseUrl: '' } }))
    const job = await ok(call('jobs.addManual', { title: 'Dev', company: 'X', description: 'text' }))
    expect(await call('jobs.aiRank', { id: job.id })).toMatchObject({ ok: false, error: expect.stringMatching(/No AI provider/) })
    const src = (await ok(call('discovery.sources'))).find((s: any) => s.name === 'Rozee.pk')
    expect(await call('discovery.updateSource', { id: src.id, enabled: true })).toMatchObject({ ok: false }); b.close()
  })
  it('persists across restarts', async () => {
    const { b, dir } = await boot(); b.jobs.upsert({ title: 'Keep me', company: 'Z' }, null); b.close()
    const b2 = await createBackend({ dataDir: path.join(dir, 'data'), privateDir: path.join(dir, 'private'), templatesRoot: dir, box: fakeBox() })
    expect(b2.jobs.list().map((j) => j.title)).toContain('Keep me'); expect(b2.profile.get().profile.name).toBe('Test Person'); b2.close()
  })
})

import { claudeCliArgs, createProvider } from '../src/backend/ai/provider'
describe('Claude CLI provider', () => {
  it('always disables tools, skills, MCP, sessions and settings', () => {
    const a = claudeCliArgs('sonnet', 'sys'); expect(a).toEqual(expect.arrayContaining(['-p', '--tools', '', '--no-session-persistence', '--disable-slash-commands', '--strict-mcp-config', '--model', 'sonnet', '--system-prompt', 'sys']))
    expect(claudeCliArgs('default')).not.toContain('--model')
  })
  it.skipIf(!process.env.CP_LIVE_CLI)('live: answers through the installed claude CLI', async () => {
    const r = await createProvider({ provider: 'claude_cli', model: 'default' }).complete({ messages: [{ role: 'user', content: 'Reply with the single word: ok' }] })
    expect(r.toLowerCase()).toContain('ok')
  }, 120000)
})
