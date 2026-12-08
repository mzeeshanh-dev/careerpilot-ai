import fs from 'node:fs'
import path from 'node:path'

const SECRET = /(sk-[A-Za-z0-9_-]{8,}|api[_-]?key["':= ]+[^\s"',}]+|password["':= ]+[^\s"',}]+|x-api-key[^\s]*|Bearer\s+[A-Za-z0-9._-]+)/gi
/** Append-only log with secret redaction and size-based rotation. */
export function createLogger(dir: string) {
  fs.mkdirSync(dir, { recursive: true }); const file = path.join(dir, 'careerpilot.log')
  const write = (level: string, msg: string) => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 2_000_000) fs.renameSync(file, path.join(dir, `careerpilot.${Date.now()}.log`))
      fs.appendFileSync(file, `${new Date().toISOString()} ${level} ${msg.replace(SECRET, '[redacted]')}\n`)
    } catch { /* logging must never crash the app */ }
  }
  return { info: (m: string) => write('INFO', m), warn: (m: string) => write('WARN', m), error: (m: string) => write('ERROR', m), file }
}
