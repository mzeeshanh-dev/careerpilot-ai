// Secret storage. Values are encrypted by the OS (Electron safeStorage -> Windows DPAPI) and kept in a
// separate file, never in the SQLite DB, never logged, never sent to the renderer.
import fs from 'node:fs'
import path from 'node:path'

export interface SecretBox { available(): boolean; encrypt(plain: string): Buffer; decrypt(cipher: Buffer): string }

export class CredentialStore {
  private data: Record<string, string> = {}
  constructor(private file: string, private box: SecretBox) {
    if (fs.existsSync(file)) { try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { this.data = {} } }
  }
  private persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 }); fs.renameSync(tmp, this.file)
  }
  set(name: string, value: string) {
    if (!this.box.available()) throw new Error('secure credential storage is not available on this system; refusing to store the secret in plaintext')
    this.data[name] = this.box.encrypt(value).toString('base64'); this.persist()
  }
  get(name: string): string | null {
    const c = this.data[name]; if (!c) return null
    try { return this.box.decrypt(Buffer.from(c, 'base64')) } catch { return null }
  }
  has(name: string) { return name in this.data }
  delete(name: string) { delete this.data[name]; this.persist() }
  names() { return Object.keys(this.data) }
}
