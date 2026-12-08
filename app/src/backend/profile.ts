// Candidate profile: facts live in the git-ignored private/ files. The app imports
// them into the DB read-mostly; only the user edits facts (never AI).
import fs from 'node:fs'
import { Db, parseJson } from './db/database'

export interface CandidateProfile {
  name: string | null
  email: string | null
  phone: string | null
  links: { linkedin?: string; github?: string; portfolio?: string }
  primarySkills: string[]
  secondarySkills: string[]
  targetTitles: string[]
  yearsExperience: number | null   // only set by the user; never inferred
  salaryExpectation: string | null
  profileText: string              // verbatim private profile markdown, used as grounding for AI prompts
}
export const emptyProfile = (): CandidateProfile => ({
  name: null, email: null, phone: null, links: {}, primarySkills: [], secondarySkills: [], targetTitles: [],
  yearsExperience: null, salaryExpectation: null, profileText: ''
})

const splitList = (s: string) => s.split(/,|;/).map((x) => x.replace(/\(.*?\)/g, '').replace(/\band\b/gi, ',').trim()).flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean)

/** Parse the private CLAUDE.profile.md / 01-candidate-profile.md format. Missing fields stay null/empty. */
export function parseProfileMarkdown(md: string): CandidateProfile {
  const p = emptyProfile(); p.profileText = md
  const line = (label: RegExp) => md.split(/\r?\n/).find((l) => label.test(l))?.replace(label, '').trim() ?? null
  p.name = line(/^\s*-\s*\*\*Name:\*\*\s*/)
  p.email = line(/^\s*-\s*\*\*Email:\*\*\s*/)
  p.phone = line(/^\s*-\s*\*\*Phone:\*\*\s*/)
  const links = line(/^\s*-\s*\*\*Links:\*\*\s*/) ?? ''
  p.links = {
    linkedin: /https:\/\/www\.linkedin\.com\/in\/[^\s|)]+/.exec(links)?.[0],
    github: /https:\/\/github\.com\/[^\s|)]+/.exec(links)?.[0],
    portfolio: /https:\/\/[^\s|)]*vercel\.app\/?/.exec(links)?.[0]
  }
  const primary = line(/^\s*-\s*\*\*Primary:\*\*\s*/); if (primary) p.primarySkills = splitList(primary)
  const secondary = line(/^\s*-\s*\*\*Secondary:\*\*\s*/); if (secondary) p.secondarySkills = splitList(secondary)
  const titles = /Target titles:\s*([^\n]+)/.exec(md)?.[1]; if (titles) p.targetTitles = titles.split(/,|\./).map((x) => x.replace(/\band\b/i, '').trim()).filter((x) => x.length > 2)
  const sal = line(/^\s*-\s*\*\*Salary expectation:\*\*\s*/); if (sal) p.salaryExpectation = sal
  return p
}

export class ProfileRepo {
  constructor(private db: Db) {}
  get(): { profile: CandidateProfile; behavioralPending: boolean } {
    const r = this.db.get<{ data: string; behavioral_pending: number }>('SELECT data, behavioral_pending FROM candidate_profile WHERE id=1')
    return r ? { profile: { ...emptyProfile(), ...parseJson<Partial<CandidateProfile>>(r.data, {}) }, behavioralPending: !!r.behavioral_pending }
             : { profile: emptyProfile(), behavioralPending: true }
  }
  save(profile: CandidateProfile, behavioralPending: boolean, sourcePath?: string) {
    this.db.run(
      `INSERT INTO candidate_profile(id,data,behavioral_pending,source_path,updated_at) VALUES (1,?,?,?,datetime('now'))
       ON CONFLICT(id) DO UPDATE SET data=excluded.data, behavioral_pending=excluded.behavioral_pending, source_path=COALESCE(excluded.source_path,source_path), updated_at=datetime('now')`,
      JSON.stringify(profile), behavioralPending ? 1 : 0, sourcePath ?? null)
  }
  /** Import from the git-ignored private/ folder. yearsExperience is preserved if the user already set it. */
  importFromPrivateDir(dir: string): { imported: boolean; reason?: string } {
    const profilePath = [`${dir}/CLAUDE.profile.md`, `${dir}/01-candidate-profile.md`].find((f) => fs.existsSync(f))
    if (!profilePath) return { imported: false, reason: `no profile files found in ${dir}` }
    const parsed = parseProfileMarkdown(fs.readFileSync(profilePath, 'utf8'))
    const prev = this.get().profile
    parsed.yearsExperience = prev.yearsExperience
    const bp = `${dir}/02-behavioral-profile.md`
    const pending = fs.existsSync(bp) ? /STATUS:\s*PENDING/i.test(fs.readFileSync(bp, 'utf8')) : true
    this.save(parsed, pending, profilePath)
    return { imported: true }
  }
}
