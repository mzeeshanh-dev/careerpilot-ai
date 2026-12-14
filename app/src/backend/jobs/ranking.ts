import { Db, j, parseJson, type Row } from '../db/database'
import { evaluateLocation, type JobFacts } from '../rules/location'
import { band, isVetoed, scoreResult, type Dimension } from '../rules/scoring'
import { JobsRepo } from './repo'
import { ProfileRepo, type CandidateProfile } from '../profile'

export interface DimensionScores { technical: number | null; experience: number | null; behavioral?: number | null; career: number | null }
export interface RankInput {
  scores: DimensionScores
  strengths?: string[]; gaps?: string[]; concerns?: string[]; missingSkills?: string[]
  scorer: string   // 'heuristic' | 'manual' | 'ai:<provider>' | 'import'
  languageGate?: 'PASS' | 'FAIL' | null
}

export const factsOf = (job: Row): JobFacts => ({
  work_arrangement: job.work_arrangement ?? null,
  cities: Array.isArray(job.cities) ? job.cities : parseJson<string[] | null>(job.cities, null),
  country: job.country ?? null,
  night_shift: job.night_shift === null || job.night_shift === undefined ? null : !!job.night_shift,
  pakistan_eligibility: job.pakistan_eligibility ?? null
})

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]/g, '')
const ALIASES: Record<string, string> = { expressjs: 'express', reactjs: 'react', nextjs: 'nextjs', postgres: 'postgresql', mongo: 'mongodb' }
const canon = (s: string) => { const n = norm(s); return ALIASES[n] ?? n }

/** Rough years of experience a seniority label implies (null when the title says nothing about level). */
export function impliedYears(title: string | null | undefined, seniority: string | null | undefined): number | null {
  const t = `${seniority ?? ''} ${title ?? ''}`.toLowerCase()
  if (/\b(staff|principal|distinguished|architect|head of|director|vp)\b/.test(t)) return 8
  if (/\blead\b|\bmanager\b/.test(t)) return 6
  if (/\bsenior\b|\bsr\.?(?=\s|$)/.test(t)) return 5
  if (/\b(junior|jr\.?|entry|graduate|intern(ship)?|trainee|fresher)\b/.test(t)) return 0
  if (/\bmid\b|\bintermediate\b/.test(t)) return 3
  return null
}

export class RankingService {
  private jobs: JobsRepo
  constructor(private db: Db) { this.jobs = new JobsRepo(db) }

  /** Dimension scores computable from stored facts alone. Returns null for a dimension that cannot be assessed. */
  heuristicScores(job: Row, profile: CandidateProfile): { scores: DimensionScores; strengths: string[]; gaps: string[]; missingSkills: string[] } {
    const reqs = this.db.all<{ skill: string }>(`SELECT skill FROM job_requirements WHERE job_id=? AND kind IN ('required','preferred')`, job.id).map((r) => r.skill)
    const primary = new Set(profile.primarySkills.map(canon)); const secondary = new Set(profile.secondarySkills.map(canon))
    let technical: number | null = null; const strengths: string[] = []; const gaps: string[] = []; const missing: string[] = []
    if (reqs.length && (primary.size || secondary.size)) {
      let got = 0
      for (const r of reqs) {
        if (primary.has(canon(r))) { got += 1; strengths.push(`${r} (primary skill)`) }
        else if (secondary.has(canon(r))) { got += 0.6; strengths.push(`${r} (secondary skill)`) }
        else { missing.push(r) }
      }
      technical = Math.round((got / reqs.length) * 100)
      if (missing.length) gaps.push(`not on profile: ${missing.join(', ')}`)
    }
    let experience: number | null = null
    const yrs = profile.yearsExperience
    const stated = job.years_min ?? job.years_max ?? null
    const implied = stated === null ? impliedYears(job.title, job.seniority) : null   // a "Senior"/"Staff" title is a seniority claim even when no years are written
    const need = stated ?? implied
    if (yrs !== null && need !== null) {
      experience = yrs >= need ? 90 : Math.max(10, Math.round((yrs / need) * 80))
      if (yrs < need) gaps.push(implied !== null ? `title implies about ${need}+ years (inferred from "${job.seniority ?? 'title'}"); profile states ${yrs}` : `asks ${need}+ years; profile states ${yrs}`)
    }
    const titleTokens = new Set(norm(job.title).length ? job.title.toLowerCase().split(/[^a-z0-9.+#]+/).filter((t: string) => t.length > 2) : [])
    let career: number | null = null
    if (profile.targetTitles.length) {
      const best = Math.max(...profile.targetTitles.map((t) => {
        const tt = t.toLowerCase().split(/[^a-z0-9.+#]+/).filter((x) => x.length > 2)
        return tt.length ? tt.filter((x) => titleTokens.has(x)).length / tt.length : 0
      }))
      career = best >= 0.99 ? 90 : best >= 0.5 ? 65 : best > 0 ? 45 : 25
    }
    return { scores: { technical, experience, career }, strengths, gaps, missingSkills: missing }
  }

  /** Re-score jobs whose only score is a provisional heuristic (or none), e.g. after the profile changed. AI and manual scores are never touched. */
  rescoreProvisional(profile: CandidateProfile): { rescored: number; skipped: number } {
    const ids = this.db.all<{ id: number }>(`SELECT j.id FROM jobs j LEFT JOIN job_rankings r ON r.job_id=j.id AND r.is_current=1 WHERE r.id IS NULL OR r.scorer='heuristic'`)
    let rescored = 0, skipped = 0
    for (const { id } of ids) {
      try { const job = this.jobs.get(id)!; const h = this.ranking_h(job, profile); this.rank(id, { scores: h.scores, strengths: h.strengths, gaps: h.gaps, missingSkills: h.missingSkills, scorer: 'heuristic' }); rescored++ } catch { skipped++ }
    }
    return { rescored, skipped }
  }
  private ranking_h(job: Row, profile: CandidateProfile) { return this.heuristicScores(job, profile) }

  /** Persist a ranking. Eligibility is computed here, in code; the scores supplied (AI or heuristic) can never lift a veto. */
  rank(jobId: number, input: RankInput, now = new Date()) {
    const job = this.jobs.get(jobId); if (!job) throw new Error(`job ${jobId} not found`)
    const { behavioralPending } = new ProfileRepo(this.db).get()
    const s = input.scores
    const unavailable: Dimension[] = (['technical', 'experience', 'career'] as Dimension[]).filter((d) => s[d] === null || s[d] === undefined)
    if (unavailable.includes('technical') || unavailable.length > 1) {
      throw new Error(`cannot rank: insufficient data for ${unavailable.join(', ')} (provide manual/AI scores)`)
    }
    const result = scoreResult({ ...s }, behavioralPending, unavailable)
    const loc = evaluateLocation(factsOf(job))
    const vetoed = isVetoed({ locationVerdict: loc.verdict, languageGate: input.languageGate })
    const hard = [...(loc.verdict === 'FAIL' ? loc.reasons : []), ...(input.languageGate === 'FAIL' ? ['language requirement not met'] : [])]
    const provisional = result.provisional
    return this.db.tx(() => {
      this.db.run('UPDATE job_rankings SET is_current=0 WHERE job_id=?', jobId)
      const id = this.db.run(
        `INSERT INTO job_rankings(job_id,created_at,is_current,technical,experience,behavioral,career,overall,band,provisional,location_verdict,location_reasons,location_unverified,
           vetoed,hard_reject_reasons,strengths,gaps,concerns,missing_skills,verification_confidence,scorer)
         VALUES (?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        jobId, now.toISOString(), s.technical ?? null, s.experience ?? null, result.scores.behavioral, s.career ?? null, result.score, band(result.score),
        provisional ? 1 : 0, loc.verdict, j(loc.reasons), j(loc.unverified), vetoed ? 1 : 0, j(hard), j(input.strengths ?? []), j(input.gaps ?? []),
        j(input.concerns ?? []), j(input.missingSkills ?? []), this.confidence(job), input.scorer).lastId
      if (job.status !== 'shortlisted' && job.status !== 'applied' && job.status !== 'rejected') {
        const target = loc.verdict === 'UNVERIFIED' || loc.verdict === 'FLAG' ? 'needs_manual_verification' : 'ranked'
        if (job.status !== target) {
          try { this.jobs.setStatus(jobId, target, `ranking: location ${loc.verdict}`) } catch { /* transition not allowed: leave status */ }
        }
      }
      this.jobs.log('job', jobId, 'ranked', { overall: result.score, provisional, verdict: loc.verdict, vetoed, scorer: input.scorer })
      return { id, overall: result.score, band: band(result.score), provisional, locationVerdict: loc.verdict, vetoed, reasons: loc.reasons, unverified: loc.unverified, hardRejectReasons: hard }
    })
  }

  /** How strong the evidence behind this job's facts is. Aggregator evidence is never called employer verification. */
  confidence(job: Row): string {
    if (job.evidence_kind === 'employer_page' || job.evidence_kind === 'ats_page') return 'employer-verified'
    if (job.evidence_kind === 'aggregator_page') return 'aggregator-only'
    return 'unverified'
  }
}
