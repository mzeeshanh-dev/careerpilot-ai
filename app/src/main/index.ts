import { app, BrowserWindow, dialog, ipcMain, Notification, safeStorage, shell, session } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { createBackend, type Backend } from '../backend/app'
import { buildApi, dispatch } from '../backend/api'
import { CHANNELS } from '../shared/channels'
import { createLogger } from './logger'

const isDev = !app.isPackaged
const repoRoot = path.resolve(__dirname, '../../..')
const logger = createLogger(path.join(app.getPath('userData'), 'logs'))
let win: BrowserWindow | null = null
let backend: Backend | null = null
let quitting = false
const devUrl = process.env['ELECTRON_RENDERER_URL']

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()   // a second launch must not start a second backend on the same database
app.on('second-instance', () => { win?.show(); win?.focus() })

const box = { available: () => safeStorage.isEncryptionAvailable(), encrypt: (s: string) => safeStorage.encryptString(s), decrypt: (b: Buffer) => safeStorage.decryptString(b) }
const isAllowedUrl = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' } catch { return false } }

function notify(title: string, body: string) { if (Notification.isSupported()) new Notification({ title, body }).show(); logger.info(`notify: ${title}`) }

async function startBackend() {
  const userData = app.getPath('userData')
  const privateDir = isDev ? path.join(repoRoot, 'private') : path.join(userData, 'private')
  const templatesRoot = isDev ? repoRoot : path.join(userData, 'templates')
  if (!isDev) {   // non-personal cover-letter class and fonts ship with the app; the master CV is imported by the user
    const bundled = path.join(process.resourcesPath, 'templates')
    if (fs.existsSync(bundled) && !fs.existsSync(path.join(templatesRoot, 'cover_letters', 'cover.cls'))) fs.cpSync(bundled, templatesRoot, { recursive: true })
    fs.mkdirSync(privateDir, { recursive: true })
  }
  const legacy = path.join(repoRoot, 'job_scraper', 'seen_jobs.json')
  backend = await createBackend({ dataDir: path.join(userData, 'data'), privateDir, templatesRoot, legacyJobsFile: fs.existsSync(legacy) ? legacy : undefined, box, notify })
  backend.scheduler.start()
  logger.info(`backend started (data: ${path.join(userData, 'data')})`)
}

function registerIpc() {
  const api = buildApi(backend!, { openExternal: (u) => { if (isAllowedUrl(u)) void shell.openExternal(u) } })
  const trusted = (e: Electron.IpcMainInvokeEvent) => {
    const url = e.senderFrame?.url ?? ''
    return devUrl ? url.startsWith(devUrl) : url.startsWith('file://')
  }
  ipcMain.handle('api', async (e, channel: unknown, payload: unknown) => {
    if (!trusted(e) || typeof channel !== 'string' || !(CHANNELS as readonly string[]).includes(channel)) return { ok: false, error: 'blocked' }
    const r = await dispatch(api, channel, payload)
    if (!r.ok) logger.warn(`${channel}: ${r.error}`)
    return r
  })
  // Host features that need a native dialog. The renderer never supplies a filesystem path.
  ipcMain.handle('host.importMasterCv', async (e) => {
    if (!trusted(e)) return { ok: false, error: 'blocked' }
    const r = await dialog.showOpenDialog(win!, { title: 'Select your master CV (.tex)', filters: [{ name: 'LaTeX', extensions: ['tex'] }], properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return { ok: true, data: null }
    const dest = path.join(backend!.options.templatesRoot, 'cv', 'main_example.tex'); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(r.filePaths[0], dest)
    return { ok: true, data: dest }
  })
  ipcMain.handle('host.saveDocumentPdf', async (e, docId: unknown) => {
    if (!trusted(e) || typeof docId !== 'number') return { ok: false, error: 'blocked' }
    const d = backend!.documents.get(docId); if (!d?.pdf_path) return { ok: false, error: 'no PDF built yet' }
    const r = await dialog.showSaveDialog(win!, { defaultPath: `${String(d.title).replace(/[^\w.-]+/g, '_')}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (r.canceled || !r.filePath) return { ok: true, data: null }
    fs.copyFileSync(d.pdf_path, r.filePath); return { ok: true, data: r.filePath }
  })
  ipcMain.handle('host.saveCsv', async (e) => {
    if (!trusted(e)) return { ok: false, error: 'blocked' }
    const r = await dialog.showSaveDialog(win!, { defaultPath: 'verified-contacts.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] })
    if (r.canceled || !r.filePath) return { ok: true, data: null }
    fs.writeFileSync(r.filePath, backend!.emailDiscovery().exportVerifiedCsv(), 'utf8'); return { ok: true, data: r.filePath }
  })
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 1024, minHeight: 640, show: false, backgroundColor: '#f6f6f4', title: 'CareerPilot AI', icon: path.join(app.getAppPath(), 'resources', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false }
  })
  win.once('ready-to-show', () => win?.show())
  win.webContents.setWindowOpenHandler(({ url }) => { if (isAllowedUrl(url)) void shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, url) => { const ok = devUrl ? url.startsWith(devUrl) : url.startsWith('file://'); if (!ok) { e.preventDefault(); if (isAllowedUrl(url)) void shell.openExternal(url) } })
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  if (devUrl) void win.loadURL(devUrl); else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

/** On every launch: overdue scheduled tasks run once (Scheduler.start), and replies are pulled if IMAP is configured. */
function startupSync() {
  const b = backend!; if (!b.settings.get('imap') || !b.creds.has('imap.password')) return
  b.inbox.sync().then((r: any) => logger.info(`startup inbox sync: ${JSON.stringify(r)}`)).catch((e: Error) => logger.warn(`startup inbox sync failed: ${e.message}`))
}

if (gotLock) app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  session.defaultSession.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: { ...d.responseHeaders,
    'Content-Security-Policy': [devUrl ? "default-src 'self' 'unsafe-inline' ws: http://localhost:*; img-src 'self' data:; object-src 'none'" : "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'self' blob:; frame-src blob:; base-uri 'none'; form-action 'none'"] } }))
  try { await startBackend() } catch (e) { logger.error(`backend failed: ${(e as Error).message}`); dialog.showErrorBox('CareerPilot AI could not start', (e as Error).message); app.quit(); return }
  registerIpc(); createWindow(); startupSync()
})
app.on('before-quit', () => { quitting = true; try { backend?.close() } catch (e) { logger.error(`close: ${(e as Error).message}`) } })
app.on('window-all-closed', () => app.quit())   // closing the window stops the backend and scheduler
process.on('uncaughtException', (e) => logger.error(`uncaught: ${e.stack ?? e.message}`))
process.on('unhandledRejection', (e) => logger.error(`unhandled: ${String(e)}`))
