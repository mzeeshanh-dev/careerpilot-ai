import { Db, nowIso, parseJson, type Row } from '../db/database'

export type Schedule = { type: 'daily'; time: string } | { type: 'interval'; minutes: number }
export interface TaskDef { id: string; label: string; defaultSchedule: Schedule; defaultEnabled: boolean; run: () => Promise<string> }

export function nextRun(s: Schedule, from: Date): Date {
  if (s.type === 'interval') return new Date(from.getTime() + Math.max(1, s.minutes) * 60000)
  const [h, m] = s.time.split(':').map(Number); const d = new Date(from); d.setHours(h, m, 0, 0)
  if (d.getTime() <= from.getTime()) d.setDate(d.getDate() + 1); return d
}
export const validSchedule = (s: any): s is Schedule =>
  (s?.type === 'daily' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)) || (s?.type === 'interval' && Number.isInteger(s.minutes) && s.minutes >= 5 && s.minutes <= 10080)

const RETRY_DELAY_MIN = 15, MAX_RETRIES = 3

/** In-process scheduler (no external infrastructure). Runs independently of any terminal or Claude Code session.
 *  Tasks never send email: outbound mail always requires an explicit approval click. */
export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null; private busy = new Set<string>(); private failures = new Map<string, number>()
  constructor(private db: Db, private tasks: TaskDef[], private now: () => Date = () => new Date()) {}

  init() {
    for (const t of this.tasks) {
      if (!this.db.get('SELECT 1 FROM automation_tasks WHERE id=?', t.id)) {
        this.db.run('INSERT INTO automation_tasks(id,label,enabled,schedule,next_run_at) VALUES (?,?,?,?,?)', t.id, t.label, t.defaultEnabled ? 1 : 0, JSON.stringify(t.defaultSchedule), t.defaultEnabled ? nextRun(t.defaultSchedule, this.now()).toISOString() : null)
      }
    }
  }
  start(everyMs = 30000) { this.stop(); void this.tick(); this.timer = setInterval(() => void this.tick(), everyMs) }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null }

  configure(id: string, patch: { enabled?: boolean; schedule?: Schedule }) {
    const row = this.db.get<Row>('SELECT * FROM automation_tasks WHERE id=?', id); if (!row) throw new Error('unknown task')
    if (patch.schedule && !validSchedule(patch.schedule)) throw new Error('invalid schedule')
    const schedule = patch.schedule ?? parseJson<Schedule>(row.schedule, { type: 'daily', time: '08:00' }); const enabled = patch.enabled ?? !!row.enabled
    this.db.run('UPDATE automation_tasks SET enabled=?, schedule=?, next_run_at=? WHERE id=?', enabled ? 1 : 0, JSON.stringify(schedule), enabled ? nextRun(schedule, this.now()).toISOString() : null, id)
  }

  /** Run every due task once. A task missed while the app was closed runs once at the next start (no flood of catch-ups). */
  async tick() {
    const now = this.now().toISOString()
    for (const r of this.db.all<Row>(`SELECT id FROM automation_tasks WHERE enabled=1 AND next_run_at IS NOT NULL AND next_run_at<=?`, now)) await this.runTask(r.id, 'schedule')
  }

  async runTask(id: string, trigger: 'schedule' | 'manual'): Promise<{ status: string; message: string }> {
    const def = this.tasks.find((t) => t.id === id); const row = this.db.get<Row>('SELECT * FROM automation_tasks WHERE id=?', id)
    if (!def || !row) throw new Error('unknown task'); if (this.busy.has(id)) throw new Error('task already running')
    this.busy.add(id); const started = this.now().toISOString()
    const runId = this.db.run(`INSERT INTO automation_runs(task_id,started_at,status,trigger) VALUES (?,?, 'running', ?)`, id, started, trigger).lastId
    let status = 'ok'; let message = ''
    try { message = await def.run(); this.failures.set(id, 0) } catch (e) { status = 'failed'; message = (e as Error).message; this.failures.set(id, (this.failures.get(id) ?? 0) + 1) }
    finally { this.busy.delete(id) }
    const schedule = parseJson<Schedule>(row.schedule, def.defaultSchedule); const fails = this.failures.get(id) ?? 0
    const next = status === 'failed' && fails <= MAX_RETRIES ? new Date(this.now().getTime() + RETRY_DELAY_MIN * 60000) : nextRun(schedule, this.now())
    this.db.run('UPDATE automation_runs SET finished_at=?, status=?, message=? WHERE id=?', this.now().toISOString(), status, message.slice(0, 2000), runId)
    this.db.run('UPDATE automation_tasks SET last_run_at=?, last_status=?, next_run_at=CASE WHEN enabled=1 THEN ? ELSE next_run_at END WHERE id=?', nowIso(), status, next.toISOString(), id)
    return { status, message }
  }
  state(): Row[] {
    return this.db.all(`SELECT t.*, (SELECT message FROM automation_runs r WHERE r.task_id=t.id ORDER BY r.id DESC LIMIT 1) AS last_message FROM automation_tasks t ORDER BY t.id`).map((r) => ({ ...r, enabled: !!r.enabled, schedule: parseJson(r.schedule, null) }))
  }
  history(limit = 100) { return this.db.all('SELECT * FROM automation_runs ORDER BY id DESC LIMIT ?', limit) }
}
