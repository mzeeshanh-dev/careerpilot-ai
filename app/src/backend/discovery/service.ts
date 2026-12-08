import { Db, nowIso } from '../db/database'
import { JobsRepo } from '../jobs/repo'
import { RankingService } from '../jobs/ranking'
import { ProfileRepo } from '../profile'
import { RobotsGate, type HttpOptions } from '../net/http'
import type { SourceAdapter, SearchQuery } from './types'
import { freehire } from './sources/freehire'
import { remoteok } from './sources/remoteok'
import { weworkremotely } from './sources/weworkremotely'
import { careerpage } from './sources/careerpage'
import { restricted } from './sources/restricted'
import { remotive } from './sources/remotive'
import { himalayas } from './sources/himalayas'
import { claudeweb } from './sources/claudeweb'
import type { RawJob } from '../jobs/types'

export const ADAPTERS: SourceAdapter[] = [freehire, remoteok, weworkremotely, remotive, himalayas, claudeweb, careerpage, ...restricted]

export const TARGET_ROLES = [
  'Backend Developer', 'Node.js Developer', 'Express.js Developer', 'NestJS Developer', 'MERN Stack Developer', 'Full Stack Developer',
  'Software Engineer', 'Applied AI Engineer', 'AI Integration Engineer', 'LLM Engineer', 'AI Agent Developer', 'RAG Developer'
]
export const TARGET_LOCATIONS = ['', 'Rawalpindi', 'Islamabad', 'Lahore', 'remote']   // '' = Pakistan-wide

export interface RunSummary { runId: number; status: 'ok' | 'partial' | 'failed'; found: number; created: number; updated: number; sources: { name: string; status: string; found: number; error?: string }[]; newHighFit: number[] }

export interface DiscoveryDeps {
  db: Db; http?: HttpOptions; adapters?: SourceAdapter[]; limit?: number; interQueryDelayMs?: number
  notify?: (title: string, body: string) => void
  sleep?: (ms: number) => Promise<void>
}

export class DiscoveryService {
  private jobs: JobsRepo; private ranking: RankingService; private running = false
  constructor(private d: DiscoveryDeps) { this.jobs = new JobsRepo(d.db); this.ranking = new RankingService(d.db) }

  /** Create source rows for every adapter (idempotent) and seed default queries. */
  seed() {
    const db = this.d.db
    for (const a of this.d.adapters ?? ADAPTERS) {
      db.run(`INSERT INTO sources(name,kind,access,note,enabled) VALUES (?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET kind=excluded.kind, access=excluded.access, note=excluded.note`,
        a.name, a.kind, a.access, a.note ?? null, a.access === 'open' && a.name !== 'Employer career pages' && a.name !== 'Web search (Claude)' ? 1 : 0)   // web-search jobs are opt-in: slow, low yield
    }
    for (const role of TARGET_ROLES) for (const loc of TARGET_LOCATIONS) db.run('INSERT OR IGNORE INTO search_queries(query,location,category) VALUES (?,?,?)', role, loc, 'target')
  }

  private queriesFor(sourceName: string): SearchQuery[] {
    const all = this.d.db.all<{ query: string; location: string }>('SELECT query, location FROM search_queries WHERE enabled=1')
    // RSS / full-feed sources ignore location; one pass per distinct role is enough.
    // Whole-feed sources: one request is enough, filtering happens locally.
    if (sourceName === 'Remotive' || sourceName === 'Himalayas') return [{ query: '', location: '' }]
    // Web-search source: a few targeted searches (each takes a while), not the whole role x city matrix.
    if (sourceName === 'Web search (Claude)') return [
      { query: 'software developer', location: 'Rawalpindi' }, { query: 'software developer backend full stack', location: 'Islamabad' },
      { query: 'software developer backend full stack', location: 'Lahore' }, { query: 'remote backend developer Node.js AI', location: '' }]
    if (sourceName === 'We Work Remotely' || sourceName === 'Remote OK' || sourceName === 'Employer career pages') {
      const seen = new Set<string>(); return all.filter((q) => !seen.has(q.query) && seen.add(q.query)).map((q) => ({ query: q.query, location: '' }))
    }
    return all
  }

  async run(trigger: 'manual' | 'schedule'): Promise<RunSummary> {
    if (this.running) throw new Error('a discovery run is already in progress')
    this.running = true
    const db = this.d.db; const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    const runId = db.run('INSERT INTO discovery_runs(trigger, started_at) VALUES (?,?)', trigger, nowIso()).lastId
    const summary: RunSummary = { runId, status: 'ok', found: 0, created: 0, updated: 0, sources: [], newHighFit: [] }
    try {
      const robots = new RobotsGate(this.d.http)
      for (const adapter of this.d.adapters ?? ADAPTERS) {
        const src = db.get<{ id: number; enabled: number; config: string; access: string }>('SELECT id, enabled, config, access FROM sources WHERE name=?', adapter.name)
        if (!src) continue
        if (!src.enabled || adapter.access !== 'open') {
          db.run(`INSERT INTO discovery_run_sources(run_id,source_id,source_name,status,found,error) VALUES (?,?,?,?,0,?)`, runId, src.id, adapter.name, 'skipped',
            adapter.access !== 'open' ? `not searched automatically (${adapter.access})` : 'disabled')
          summary.sources.push({ name: adapter.name, status: 'skipped', found: 0 }); continue
        }
        this.rowErrors = []
        let found = 0; let error: string | undefined; let attempts = 0; let okQueries = 0; let failedQueries = 0
        const config = JSON.parse(src.config || '{}')
        const seenInRun = new Set<string>()
        for (const q of this.queriesFor(adapter.name)) {
          attempts++
          try {
            const raws = await adapter.search(q, { http: this.d.http ?? {}, robots, config, limit: this.d.limit ?? 50 })
            okQueries++
            for (const raw of raws) {
              if (!raw.title || !raw.company) continue
              const id = this.safeUpsert(raw, src.id, summary, seenInRun)
              if (id) found++
            }
          } catch (e) {
            failedQueries++; error = (e as Error).message
            // robots / auth blocks apply to the whole source: stop asking.
            if (/robots\.txt/.test(error)) break
          }
          if (this.d.interQueryDelayMs) await sleep(this.d.interQueryDelayMs)
        }
        const status = okQueries > 0 ? 'ok' : 'failed'
        if (this.rowErrors.length) { error = `${this.rowErrors.length} listing(s) could not be stored: ${this.rowErrors[0]}`; failedQueries = failedQueries || 1 }
        db.run(`INSERT INTO discovery_run_sources(run_id,source_id,source_name,status,found,attempts,error) VALUES (?,?,?,?,?,?,?)`,
          runId, src.id, adapter.name, status, found, attempts, failedQueries ? error ?? null : null)
        db.run(`UPDATE sources SET runs_ok=runs_ok+?, runs_failed=runs_failed+?, last_status=?, last_error=?, last_run_at=? WHERE id=?`,
          status === 'ok' ? 1 : 0, status === 'ok' ? 0 : 1, status, failedQueries ? error ?? null : null, nowIso(), src.id)
        summary.sources.push({ name: adapter.name, status, found, error: failedQueries ? error : undefined })
        summary.found += found
      }
      const failed = summary.sources.filter((s) => s.status === 'failed').length
      const ok = summary.sources.filter((s) => s.status === 'ok').length
      summary.status = failed === 0 ? 'ok' : ok > 0 ? 'partial' : 'failed'
      this.rankNew(summary)
      if (summary.newHighFit.length) this.d.notify?.('New high-fit jobs', `${summary.newHighFit.length} new job(s) scored 75+ and passed eligibility rules`)
    } catch (e) {
      summary.status = 'failed'
      db.run(`INSERT INTO discovery_run_sources(run_id,source_name,status,error) VALUES (?,?,?,?)`, runId, 'discovery', 'failed', (e as Error).message)
    } finally {
      db.run('UPDATE discovery_runs SET finished_at=?, status=?, jobs_found=?, jobs_new=?, jobs_updated=? WHERE id=?', nowIso(), summary.status, summary.found, summary.created, summary.updated, runId)
      this.running = false
    }
    return summary
  }

  private newIds: number[] = []; private rowErrors: string[] = []
  private safeUpsert(raw: RawJob, sourceId: number, s: RunSummary, seen: Set<string>): number | null {
    try {
      const r = this.jobs.upsert(raw, sourceId)
      const marker = String(r.id); if (seen.has(marker)) return null; seen.add(marker)   // same job seen twice in one run counts once
      if (r.created) { s.created++; this.newIds.push(r.id) } else if (r.changed) s.updated++
      return r.id
    } catch (e) { this.rowErrors.push((e as Error).message); return null }   // one malformed listing must not abort the source, but it is reported
  }

  /** Rank new jobs from stored facts alone (no AI). Jobs without enough data stay unranked. */
  private rankNew(s: RunSummary) {
    const { profile } = new ProfileRepo(this.d.db).get()
    const ids = this.newIds; this.newIds = []
    for (const id of ids) {
      try {
        const job = this.jobs.get(id)!
        const h = this.ranking.heuristicScores(job, profile)
        const r = this.ranking.rank(id, { scores: h.scores, strengths: h.strengths, gaps: h.gaps, missingSkills: h.missingSkills, scorer: 'heuristic' })
        if (r.overall >= 75 && !r.vetoed && r.locationVerdict !== 'UNVERIFIED') s.newHighFit.push(id)
      } catch { /* insufficient data: leaves the job 'enriched'/'discovered' for AI or manual ranking */ }
    }
  }
}
