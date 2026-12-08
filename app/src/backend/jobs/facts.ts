// Fact extraction rules: only what the text or the board states; never inferred.
import { stripInvisible } from '../util'

export function validDate(value: string | null | undefined, now = new Date()): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '')
  if (!m) return null
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== `${m[1]}-${m[2]}-${m[3]}`) return null
  if (d.getTime() > now.getTime() + 24 * 3600e3) return null            // future dates are not publication dates
  if (d.getTime() < now.getTime() - 3 * 365 * 24 * 3600e3) return null  // implausibly old
  return d.toISOString().slice(0, 10)
}

/** True only when the posting explicitly states a night/graveyard shift. Absence is null, never false. */
export function nightShiftFromText(text: string): boolean | null {
  const t = stripInvisible(text).toLowerCase()
  if (/\b(night shift|night shifts|graveyard shift|overnight shift|night[- ]time shift)\b/.test(t)) return true
  if (/\b(no night shifts?|day shift only|day shift)\b/.test(t)) return false
  return null
}

/** Pakistan hiring eligibility only when stated in words. */
export function pakistanEligibilityFromText(text: string): 'allowed' | 'not_allowed' | null {
  const t = stripInvisible(text).toLowerCase()
  if (/(open to|hiring (from|in)|candidates? (from|based in)|available (to|in)|based in)\s+pakistan/.test(t) ||
      /pakistan[- ]based (candidates|applicants|talent)/.test(t) || /\bpk\b[^.]{0,20}\bremote\b|remote[^.]{0,20}\(?pakistan\)?/.test(t)) return 'allowed'
  if (/(not (open|available) to|cannot hire|unable to hire|no)\s+(candidates?\s+)?(from|in)\s+pakistan/.test(t)) return 'not_allowed'
  return null
}

const PK_CITIES = ['rawalpindi', 'islamabad', 'lahore', 'karachi', 'peshawar', 'faisalabad', 'multan', 'quetta', 'sialkot', 'gujranwala']
export function citiesFromLocation(location: string | null | undefined): string[] | null {
  if (!location) return null
  const found = PK_CITIES.filter((c) => new RegExp(`\\b${c}\\b`, 'i').test(location)).map((c) => c[0].toUpperCase() + c.slice(1))
  return found.length ? found : null
}

export const SKILL_VOCAB = [
  'node.js', 'nodejs', 'express', 'nestjs', 'typescript', 'javascript', 'react', 'next.js', 'nextjs', 'mongodb', 'postgresql', 'mysql',
  'redis', 'docker', 'kubernetes', 'aws', 'graphql', 'rest', 'python', 'django', 'fastapi', 'llm', 'rag', 'langchain', 'openai',
  'react native', 'socket.io', 'sequelize', 'ci/cd', 'git', 'microservices', 'java', 'golang', 'php', 'laravel', '.net'
]
/** Skills a posting mentions, matched against a fixed vocabulary (no AI, no inference). */
export function skillsFromText(text: string): string[] {
  const t = text.toLowerCase()
  return SKILL_VOCAB.filter((s) => new RegExp(`(^|[^a-z0-9])${s.replace(/[.+/]/g, '\\$&')}([^a-z0-9]|$)`).test(t))
}

/** Region text of a remote listing -> Pakistan eligibility. 'Worldwide' stays unknown (it does not prove Pakistan is hired);
 *  an explicit other region/country ("USA Only", "Europe") is a rejection. */
export function eligibilityFromRegion(region: string | null | undefined): 'allowed' | 'not_allowed' | null {
  const t = (region ?? '').toLowerCase().trim(); if (!t) return null
  if (/pakistan/.test(t)) return 'allowed'
  if (/worldwide|anywhere|global|any location|all countries/.test(t)) return null
  if (/\b(only|exclusively|residents?|based|citizens?)\b/.test(t) || /\b(usa|u\.s\.a?|us|united states|canada|uk|united kingdom|europe|eu|emea|latam|latin america|north america|germany|france|spain|australia|new zealand|brazil|mexico|argentina|india|philippines|nigeria|south africa|israel|japan|singapore)\b/.test(t)) return 'not_allowed'
  return null
}

/** Software-engineering title gate for sources that cannot filter by query (feeds, search results). */
const SOFTWARE_TITLE = /\b(developer|engineer|programmer|software|backend|back-end|frontend|front-end|full[- ]?stack|devops|sre|mern|mean|node(\.?js)?|react|python|typescript|javascript|golang|java|php|laravel|django|\.net|llm|rag|ai|ml|machine learning|data engineer|mlops|platform|integration|automation|qa|sdet)\b/i
const NOT_SOFTWARE_TITLE = /\b(sales|account executive|accountant|recruiter|marketing|customer (success|support)|support specialist|hr\b|human resources|attorney|legal|nurse|driver|designer|copywriter|content writer|bookkeeper|talent|operations analyst|strategy)\b/i
export function isSoftwareRole(title: string): boolean {
  if (/sales engineer|solutions? engineer|support engineer/i.test(title)) return false
  return SOFTWARE_TITLE.test(title) && !NOT_SOFTWARE_TITLE.test(title)
}

const PK_SIGNAL = /pakistan|\bpk\b|punjab|sindh|khyber|pakhtunkhwa|balochistan|gilgit|azad kashmir|islamabad|rawalpindi|lahore|karachi|peshawar|faisalabad|multan|quetta|sialkot|gujranwala|bahawalpur|sargodha|abbottabad|gujrat|sahiwal/i
const GENERIC_WORDS = new Set(['remote', 'worldwide', 'anywhere', 'in', 'the', 'world', 'global', 'globally', 'work', 'from', 'home', 'wfh', 'based', 'distributed', 'virtual', 'online', 'asia', 'apac', 'hybrid', 'onsite', 'flexible', 'any', 'location', 'locations', 'or', 'and', 'fully', 'nationwide'])
const isGenericLocation = (loc: string) => loc.toLowerCase().split(/[^a-z]+/).filter(Boolean).every((w) => GENERIC_WORDS.has(w))
/** 1 when the listing names a specific place that shows no sign of Pakistan (a foreign city or country, remote or not).
 *  Blank or generic places ("Remote", "Anywhere in the World") are NOT foreign: their Pakistan eligibility simply stays unverified. */
export function foreignLocation(location: string | null | undefined, country: string | null | undefined, cities: unknown, elig: string | null | undefined): number {
  if (!location || country === 'Pakistan' || elig === 'allowed') return 0
  if (PK_SIGNAL.test(location) || (Array.isArray(cities) && cities.some((c) => PK_SIGNAL.test(String(c))))) return 0
  return isGenericLocation(location) ? 0 : 1
}

/** Map free-text employment/seniority from any source onto the stored enums (unknown text -> null, never a guess). */
export function normEmployment(v: unknown): string | null {
  const t = String(v ?? '').toLowerCase().replace(/[_-]/g, ' ')
  if (/full ?time/.test(t)) return 'full_time'; if (/part ?time/.test(t)) return 'part_time'; if (/contract|temporary/.test(t)) return 'contract'
  if (/intern/.test(t)) return 'internship'; if (/freelance/.test(t)) return 'freelance'; return null
}
export function normSeniority(v: unknown): string | null {
  const t = (Array.isArray(v) ? v.join(' ') : String(v ?? '')).toLowerCase()
  if (/intern/.test(t)) return 'intern'; if (/junior|entry|graduate|associate/.test(t)) return 'junior'; if (/principal|staff/.test(t)) return 'principal'
  if (/lead|manager|head|director/.test(t)) return 'lead'; if (/senior|\bsr\b/.test(t)) return 'senior'; if (/\bmid|intermediate|regular/.test(t)) return 'mid'; return null
}
