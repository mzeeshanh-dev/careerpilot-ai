import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Db } from '../src/backend/db/database'

describe('database', () => {
  it('migrates idempotently and enforces constraints', () => {
    const db = new Db(':memory:')
    expect(db.migrate()).toEqual([1, 2])
    expect(db.migrate()).toEqual([])
    expect(() => db.run(`INSERT INTO jobs(dedupe_key,title,company_name,status) VALUES('k','t','c','bogus')`)).toThrow()
    db.run(`INSERT INTO jobs(dedupe_key,title,company_name) VALUES('k','t','c')`)
    expect(() => db.run(`INSERT INTO jobs(dedupe_key,title,company_name) VALUES('k','t2','c')`)).toThrow()
    db.run(`INSERT INTO applications(job_id) VALUES(1)`)
    expect(() => db.run(`INSERT INTO applications(job_id) VALUES(1)`)).toThrow()       // no duplicate applications
    expect(() => db.run(`INSERT INTO applications(job_id) VALUES(99)`)).toThrow()       // FK enforced
    expect(() => db.run(`UPDATE applications SET status='Nope' WHERE id=1`)).toThrow()
  })
  it('rolls back failed transactions and backs up consistently', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-'))
    const db = new Db(path.join(dir, 'a.db')); db.migrate()
    expect(() => db.tx(() => { db.run(`INSERT INTO settings(key,value) VALUES('a','1')`); throw new Error('x') })).toThrow('x')
    expect(db.get(`SELECT * FROM settings`)).toBeUndefined()
    db.run(`INSERT INTO settings(key,value) VALUES('a','1')`)
    const b = db.backupTo(path.join(dir, 'bk', 'b.db'))
    const copy = new Db(b)
    expect(copy.get<{ value: string }>(`SELECT value FROM settings`)?.value).toBe('1')
    expect(copy.integrityCheck()).toBe('ok')
    copy.close(); db.close()
  })
})
