import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Db } from '../src/backend/db/database'
import { CredentialStore, type SecretBox } from '../src/backend/credentials'
import { SettingsRepo } from '../src/backend/settings'

export const fakeBox = (available = true): SecretBox => ({ available: () => available, encrypt: (s) => Buffer.from('ENC:' + Buffer.from(s).reverse().toString('hex')), decrypt: (b) => Buffer.from(b.toString().slice(4), 'hex').reverse().toString() })
export function env() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-')); const db = new Db(':memory:'); db.migrate()
  const settings = new SettingsRepo(db); const creds = new CredentialStore(path.join(dir, 'cred.json'), fakeBox())
  return { dir, db, settings, creds }
}
export const SMTP = { host: 'smtp.example.com', port: 587, security: 'starttls' as const, username: 'me@example.com', fromName: 'Test User', fromEmail: 'me@example.com', replyTo: '' }
