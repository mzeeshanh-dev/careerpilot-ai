import { z } from 'zod'
import { Db, parseJson } from './db/database'

export const smtpSchema = z.object({
  host: z.string().min(1), port: z.number().int().min(1).max(65535), security: z.enum(['ssl', 'starttls', 'none']),
  username: z.string().min(1), fromName: z.string().min(1), fromEmail: z.string().email(), replyTo: z.string().email().optional().or(z.literal(''))
})
export const imapSchema = z.object({ host: z.string().min(1), port: z.number().int().min(1).max(65535), security: z.enum(['ssl', 'starttls', 'none']), username: z.string().min(1) })
export const aiSchema = z.object({
  provider: z.enum(['none', 'anthropic', 'openai', 'openai_compatible', 'claude_cli']), model: z.string().min(1), baseUrl: z.string().url().optional().or(z.literal(''))
})
export const emailLimitsSchema = z.object({ dailyLimit: z.number().int().min(1).max(50), minIntervalSeconds: z.number().int().min(0).max(3600) })
export const searchProviderSchema = z.object({ provider: z.enum(['none', 'claude_cli', 'brave']) })
export const emailDiscoverySchema = z.object({ provider: z.enum(['none', 'hunter']) })

export const SCHEMAS = {
  smtp: smtpSchema, imap: imapSchema, ai: aiSchema, emailLimits: emailLimitsSchema, searchProvider: searchProviderSchema, emailDiscovery: emailDiscoverySchema
} as const
export type SettingKey = keyof typeof SCHEMAS
export const DEFAULTS: Partial<Record<SettingKey, unknown>> = {
  emailLimits: { dailyLimit: 10, minIntervalSeconds: 60 },
  ai: { provider: 'none', model: 'claude-sonnet-5-5', baseUrl: '' },
  searchProvider: { provider: 'claude_cli' }, emailDiscovery: { provider: 'none' }
}
/** Names of secrets in the credential store (never in settings). */
export const SECRET_NAMES = ['smtp.password', 'imap.password', 'ai.apiKey', 'hunter.apiKey', 'brave.apiKey'] as const
export type SecretName = (typeof SECRET_NAMES)[number]

export class SettingsRepo {
  constructor(private db: Db) {}
  get<K extends SettingKey>(key: K): z.infer<(typeof SCHEMAS)[K]> | null {
    const r = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key=?', key)
    const v = r ? parseJson<unknown>(r.value, null) : DEFAULTS[key] ?? null
    if (v === null) return null
    const p = SCHEMAS[key].safeParse(v); return p.success ? (p.data as never) : null
  }
  set<K extends SettingKey>(key: K, value: unknown): z.infer<(typeof SCHEMAS)[K]> {
    const parsed = SCHEMAS[key].parse(value)
    this.db.run(`INSERT INTO settings(key,value,updated_at) VALUES (?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`, key, JSON.stringify(parsed))
    return parsed as never
  }
  raw(key: string, fallback: unknown = null) { const r = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key=?', key); return r ? parseJson(r.value, fallback) : fallback }
  setRaw(key: string, value: unknown) { this.db.run(`INSERT INTO settings(key,value,updated_at) VALUES (?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`, key, JSON.stringify(value)) }
}
