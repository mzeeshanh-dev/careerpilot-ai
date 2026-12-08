import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { Db, j, type Row } from '../db/database'
import { SKILL_VOCAB } from '../jobs/facts'

export type Compiler = (a: { engine: 'lualatex' | 'xelatex'; cwd: string; texFile: string; timeoutMs: number }) => Promise<{ ok: boolean; log: string }>

/** Fixed command, fixed arguments, no shell, shell-escape disabled. The .tex content never reaches a command line. */
export const runLatex: Compiler = ({ engine, cwd, texFile, timeoutMs }) => new Promise((resolve) => {
  const child = spawn(engine, ['-interaction=nonstopmode', '-halt-on-error', '-no-shell-escape', texFile], { cwd, shell: false, windowsHide: true })
  let out = ''; child.stdout.on('data', (d) => { out += d; if (out.length > 400000) out = out.slice(-200000) })
  const timer = setTimeout(() => { child.kill(); resolve({ ok: false, log: out + '\n[timed out]' }) }, timeoutMs)
  child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, log: `could not start ${engine}: ${e.message}. Install MiKTeX or TeX Live and make sure ${engine} is on PATH.` }) })
  child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, log: out }) })
})

const FORBIDDEN = [/\\write18/i, /\\immediate\s*\\write/i, /\\openout/i, /\\openin/i, /\\read\b/, /\\catcode/, /\\input\s*\{?\s*[\\/]/, /\\input\s*\{?\s*\.\./, /\\include\s*\{?\s*(\.\.|[\\/])/, /\\usepackage\s*(\[[^\]]*\])?\s*\{[^}]*(shellesc|minted|pythontex|sagetex)/i]
export function assertSafeTex(tex: string) {
  for (const re of FORBIDDEN) if (re.test(tex)) throw new Error(`LaTeX source rejected: contains a disallowed construct (${re.source})`)
  if (tex.length > 400_000) throw new Error('LaTeX source too large')
}

/** Heuristic fact guard: flags numbers and technologies that appear in the tailored text but in neither the master document nor the profile. */
export function unsupportedClaims(tailored: string, master: string, profileText: string): string[] {
  const known = `${master}\n${profileText}`.toLowerCase(); const out: string[] = []
  const nums = new Set(tailored.match(/\b\d[\d,.]*\s?(%|\+|k\b|years?|months?)?/gi) ?? [])
  for (const n of nums) { const t = n.trim().toLowerCase(); if (t.length >= 2 && /\d{2}|%|\+|years?/.test(t) && !known.includes(t)) out.push(`number/metric not in master or profile: "${n.trim()}"`) }
  for (const s of SKILL_VOCAB) {
    const re = new RegExp(`(^|[^a-z0-9])${s.replace(/[.+/]/g, '\\$&')}([^a-z0-9]|$)`, 'i')
    if (re.test(tailored) && !re.test(known)) out.push(`technology not in master or profile: "${s}"`)
  }
  return out
}

export class DocumentsService {
  constructor(private db: Db, private o: { dataDir: string; templatesRoot: string; compile?: Compiler }) {}
  private compile() { return this.o.compile ?? runLatex }

  list(jobId: number) { return this.db.all('SELECT id,job_id,kind,version,title,pdf_path,pages,approved,created_at,build_log FROM documents WHERE job_id=? ORDER BY kind, version DESC', jobId) }
  get(id: number) { return this.db.get<Row>('SELECT * FROM documents WHERE id=?', id) }

  masterTex(kind: 'cv' | 'cover_letter'): string {
    const f = kind === 'cv' ? path.join(this.o.templatesRoot, 'cv', 'main_example.tex') : path.join(this.o.templatesRoot, 'cover_letters', 'cover_example.tex')
    if (!fs.existsSync(f)) throw new Error(`master ${kind === 'cv' ? 'CV' : 'cover letter template'} not found at ${f}. Set the templates folder in Settings.`)
    return fs.readFileSync(f, 'utf8')
  }

  /** Save a new version (the master is never modified). */
  saveVersion(jobId: number, kind: 'cv' | 'cover_letter', tex: string, opts: { title?: string; warnings?: string[]; changes?: string[] } = {}): number {
    assertSafeTex(tex)
    const version = (this.db.get<{ v: number }>('SELECT COALESCE(MAX(version),0)+1 v FROM documents WHERE job_id=? AND kind=?', jobId, kind)!).v
    const job = this.db.get<Row>('SELECT title, company_name FROM jobs WHERE id=?', jobId); if (!job) throw new Error('job not found')
    return this.db.run('INSERT INTO documents(job_id,kind,version,title,tex_source,build_log) VALUES (?,?,?,?,?,?)', jobId, kind, version,
      opts.title ?? `${kind === 'cv' ? 'CV' : 'Cover letter'} - ${job.company_name} - ${job.title} (v${version})`, tex, j({ warnings: opts.warnings ?? [], changes: opts.changes ?? [] })).lastId
  }
  edit(id: number, tex: string) {
    assertSafeTex(tex); const d = this.get(id); if (!d) throw new Error('document not found')
    // Any content change invalidates approval and the old PDF.
    this.db.run('UPDATE documents SET tex_source=?, approved=0, pdf_path=NULL, pages=NULL WHERE id=?', tex, id)
  }
  approve(id: number) {
    const d = this.get(id); if (!d) throw new Error('document not found')
    if (!d.pdf_path || !fs.existsSync(d.pdf_path)) throw new Error('build the PDF and review it before approving')
    if (d.kind === 'cv' && d.pages !== 2) throw new Error(`the CV must be exactly 2 pages (built: ${d.pages})`)
    if (d.kind === 'cover_letter' && d.pages !== 1) throw new Error(`the cover letter must be exactly 1 page (built: ${d.pages})`)
    this.db.run('UPDATE documents SET approved=1 WHERE id=?', id)
  }

  async build(id: number): Promise<{ ok: boolean; pages: number | null; pdfPath: string | null; log: string }> {
    const d = this.get(id); if (!d) throw new Error('document not found'); assertSafeTex(d.tex_source)
    const dir = path.join(this.o.dataDir, 'documents', `job-${d.job_id}`, `${d.kind}-v${d.version}`); fs.mkdirSync(dir, { recursive: true })
    if (d.kind === 'cover_letter') {   // cover.cls and fonts live next to the template
      const src = path.join(this.o.templatesRoot, 'cover_letters'); const cls = path.join(src, 'cover.cls'); if (fs.existsSync(cls)) fs.copyFileSync(cls, path.join(dir, 'cover.cls'))
      const fonts = path.join(src, 'OpenFonts'); if (fs.existsSync(fonts)) fs.cpSync(fonts, path.join(dir, 'OpenFonts'), { recursive: true })
    }
    fs.writeFileSync(path.join(dir, 'main.tex'), d.tex_source, 'utf8')
    const r = await this.compile()({ engine: d.kind === 'cv' ? 'lualatex' : 'xelatex', cwd: dir, texFile: 'main.tex', timeoutMs: 180000 })
    const pdf = path.join(dir, 'main.pdf'); const pages = Number(/Output written on .*?\((\d+) pages?/.exec(r.log)?.[1] ?? NaN)
    const ok = r.ok && fs.existsSync(pdf)
    this.db.run('UPDATE documents SET pdf_path=?, pages=?, approved=0 WHERE id=?', ok ? pdf : null, ok && Number.isFinite(pages) ? pages : null, id)
    return { ok, pages: ok && Number.isFinite(pages) ? pages : null, pdfPath: ok ? pdf : null, log: r.log.slice(-4000) }
  }
}
