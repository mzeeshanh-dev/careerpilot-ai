import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { MIGRATIONS } from './migrations'

export type Row = Record<string, any>
export type SqlValue = string | number | bigint | null | Uint8Array

/** Thin wrapper over node:sqlite with transactions, migrations and backups. */
export class Db {
  readonly raw: DatabaseSync
  constructor(readonly file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    this.raw = new DatabaseSync(file)
    this.raw.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    if (file !== ':memory:') this.raw.exec('PRAGMA journal_mode = WAL;')
  }

  run(sql: string, ...params: SqlValue[]): { changes: number; lastId: number } {
    const r = this.raw.prepare(sql).run(...params)
    return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) }
  }
  get<T = Row>(sql: string, ...params: SqlValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined
  }
  all<T = Row>(sql: string, ...params: SqlValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[]
  }
  /** Run fn atomically; nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.raw.isTransaction) return fn()
    this.raw.exec('BEGIN IMMEDIATE')
    try { const out = fn(); this.raw.exec('COMMIT'); return out } catch (e) { this.raw.exec('ROLLBACK'); throw e }
  }

  migrate(): number[] {
    this.raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))')
    const done = new Set(this.all<{ version: number }>('SELECT version FROM schema_migrations').map((r) => r.version))
    const applied: number[] = []
    for (const m of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
      if (done.has(m.version)) continue
      this.tx(() => {
        this.raw.exec(m.sql)
        this.run('INSERT INTO schema_migrations(version, name) VALUES (?, ?)', m.version, m.name)
      })
      applied.push(m.version)
    }
    return applied
  }

  /** Consistent online backup (VACUUM INTO) to a new file. */
  backupTo(dest: string): string {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    if (fs.existsSync(dest)) throw new Error(`backup target exists: ${dest}`)
    this.raw.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`)
    return dest
  }
  integrityCheck(): string { return String(this.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check) }
  close() { this.raw.close() }
}

export const nowIso = () => new Date().toISOString()
export const j = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v))
export const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback
  try { return JSON.parse(s) as T } catch { return fallback }
}
