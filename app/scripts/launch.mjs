// `npm run app`: rebuild only if the source changed, then start the desktop app detached and return immediately.
// Used by the desktop shortcut, so one click always runs the latest code. Closing the app window stops everything.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const force = process.argv.includes('--rebuild')
const logDir = path.join(process.env.APPDATA ?? os.homedir(), 'CareerPilot AI', 'logs'); fs.mkdirSync(logDir, { recursive: true })
const logFile = path.join(logDir, 'launch.log')
const log = (m) => fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`)
const fail = (m) => { log(`ERROR ${m}`); console.error(m); process.exit(1) }

function newest(p) {
  const st = fs.statSync(p); if (!st.isDirectory()) return st.mtimeMs
  return fs.readdirSync(p).reduce((m, f) => Math.max(m, newest(path.join(p, f))), 0)
}
const outputs = ['out/main/index.js', 'out/preload/index.cjs', 'out/renderer/index.html'].map((f) => path.join(ROOT, f))
const sources = ['src', 'package.json', 'electron.vite.config.ts', 'tsconfig.json'].map((f) => path.join(ROOT, f)).filter(fs.existsSync)
const stale = force || outputs.some((o) => !fs.existsSync(o)) || newest(sources.reduce((a, b) => (newest(a) > newest(b) ? a : b))) > Math.min(...outputs.map((o) => fs.statSync(o).mtimeMs))

if (!fs.existsSync(path.join(ROOT, 'node_modules'))) fail('Dependencies are missing. Run "npm install" in the app folder first.')
const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
if (!fs.existsSync(electron)) { log('downloading electron binary'); spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'electron', 'install.js')], { cwd: ROOT, stdio: 'ignore' }) }
if (!fs.existsSync(electron)) fail('Electron binary is missing. Run "node node_modules/electron/install.js" in the app folder.')

if (stale) {
  log('sources changed: building')
  const r = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'], { cwd: ROOT, encoding: 'utf8' })
  if (r.status !== 0) fail(`Build failed:\n${(r.stdout + r.stderr).slice(-1500)}`)
  log('build ok')
}
const child = spawn(electron, [ROOT, ...(process.env.CP_DEBUG_PORT ? [`--remote-debugging-port=${process.env.CP_DEBUG_PORT}`] : [])], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: false }); child.unref()
log(`started (${stale ? 'rebuilt' : 'up to date'})`)
console.log(stale ? 'Rebuilt and started CareerPilot AI.' : 'Started CareerPilot AI (already up to date).')
