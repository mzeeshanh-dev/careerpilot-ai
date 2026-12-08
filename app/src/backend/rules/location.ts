// Deterministic location / eligibility rules. Port of tools/job_facts.py
// (evaluate_location, classify_city). Parity is enforced by tests/parity.test.ts
// against golden output generated from the Python implementation.
import type { LocationVerdict } from '../../shared/domain'

export interface JobFacts {
  work_arrangement: 'onsite' | 'hybrid' | 'remote' | null
  cities: string[] | null
  country: string | null
  night_shift: boolean | null
  pakistan_eligibility: 'allowed' | 'not_allowed' | null
}
export interface LocationResult { verdict: LocationVerdict; reasons: string[]; unverified: string[] }

const PREFERRED = new Set(['rawalpindi', 'islamabad'])
const CONDITIONAL = new Set(['lahore'])
const OTHER_PK = new Set([
  'karachi', 'peshawar', 'faisalabad', 'multan', 'quetta', 'sialkot', 'gujranwala', 'gujrat',
  'hyderabad', 'abbottabad', 'bahawalpur', 'sargodha', 'sukkur', 'larkana', 'mardan', 'jhelum',
  'sahiwal', 'rahim yar khan', 'mirpur', 'muzaffarabad', 'gilgit', 'wah cantt', 'taxila'
])
const FOREIGN = new Set([
  'bangkok', 'kuala lumpur', 'shah alam', 'petaling jaya', 'dubai', 'abu dhabi', 'riyadh', 'jeddah',
  'doha', 'singapore', 'london', 'berlin', 'mohali', 'chandigarh', 'bangalore', 'bengaluru', 'mumbai',
  'delhi', 'new delhi', 'gurgaon', 'noida', 'pune', 'dhaka', 'colombo', 'manila', 'jakarta'
])
type CityKind = 'preferred' | 'conditional' | 'other_pk' | 'foreign' | 'unknown'
const RANK: Record<CityKind, number> = { preferred: 0, conditional: 1, other_pk: 2, foreign: 3, unknown: 4 }

export function classifyCity(cities: string[] | null, country: string | null): [CityKind, string | null] {
  let best: [CityKind, string | null] = ['unknown', null]
  for (const raw of cities ?? []) {
    const name = String(raw).trim().toLowerCase().replace(/\s+/g, ' ')
    const kind: CityKind = PREFERRED.has(name) ? 'preferred' : CONDITIONAL.has(name) ? 'conditional'
      : OTHER_PK.has(name) ? 'other_pk' : FOREIGN.has(name) ? 'foreign' : 'unknown'
    if (best[1] === null || RANK[kind] < RANK[best[0]]) best = [kind, String(raw).trim()]
  }
  if (best[0] === 'unknown' && !(cities && cities.length) && country && country.toLowerCase() !== 'pakistan') {
    return ['foreign', country]
  }
  return best
}

export function evaluateLocation(f: JobFacts): LocationResult {
  const reasons: string[] = []
  const missing: string[] = []
  const arrangement = f.work_arrangement
  const [kind, city] = classifyCity(f.cities, f.country)
  if (f.night_shift === true) {
    return { verdict: 'FAIL', reasons: ['a night shift is stated (deal-breaker)'], unverified: [] }
  }
  let verdict: LocationVerdict = 'PASS'
  if (arrangement === 'remote') {
    if (f.pakistan_eligibility === 'not_allowed') {
      return { verdict: 'FAIL', reasons: ['remote role does not allow Pakistan-based hiring'], unverified: [] }
    }
    if (f.pakistan_eligibility === 'allowed') reasons.push('remote, Pakistan-based hiring stated as allowed')
    else { verdict = 'UNVERIFIED'; missing.push('whether Pakistan-based candidates may be hired') }
  } else if (arrangement === 'onsite' || arrangement === 'hybrid') {
    if (kind === 'preferred') reasons.push(`${arrangement} in ${city} (preferred)`)
    else if (kind === 'conditional') {
      verdict = 'FLAG'
      reasons.push(`${arrangement} in ${city}: Lahore is conditional on the offer`)
    } else if (kind === 'other_pk' || kind === 'foreign') {
      return { verdict: 'FAIL', reasons: [`${arrangement} in ${city} requires relocation`], unverified: [] }
    } else {
      verdict = 'UNVERIFIED'
      missing.push(!city ? 'the city' : `whether '${city}' is acceptable (not a recognized Pakistan city)`)
    }
  } else {
    verdict = 'UNVERIFIED'
    missing.push('work arrangement (onsite, hybrid or remote)')
    if (kind === 'other_pk' || kind === 'foreign') reasons.push(`city ${city} would require relocation if the role is onsite`)
    else if (kind === 'conditional') reasons.push(`city ${city} is Lahore (conditional) if the role is onsite`)
  }
  if (f.night_shift === null || f.night_shift === undefined) {
    if (verdict === 'PASS') verdict = 'UNVERIFIED'
    missing.push('working hours')
  } else reasons.push('stated hours avoid night work')
  return { verdict, reasons, unverified: missing }
}

const SEVERITY: Record<LocationVerdict, number> = { PASS: 0, UNVERIFIED: 1, FLAG: 2, FAIL: 3 }
export function mergeVerdicts(...v: (LocationVerdict | null | undefined)[]): LocationVerdict | null {
  const present = v.filter((x): x is LocationVerdict => !!x && x in SEVERITY)
  return present.length ? present.reduce((a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a)) : null
}
