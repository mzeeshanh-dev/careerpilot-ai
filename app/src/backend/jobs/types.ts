export interface RawJob {
  sourceJobId?: string | null
  title: string
  company: string
  url?: string | null
  description?: string | null
  location?: string | null
  cities?: string[] | null
  country?: string | null
  workArrangement?: 'onsite' | 'hybrid' | 'remote' | null
  employmentType?: string | null
  seniority?: string | null
  salary?: { min?: number | null; max?: number | null; currency?: string | null; period?: string | null } | null
  postedDate?: string | null     // as stated by the source; validated before storage
  dateSource?: 'posting' | 'aggregator' | 'search_result' | null
  skills?: string[]
  closedAt?: string | null       // only set when the SOURCE says the job is closed
  evidenceKind?: 'aggregator_page' | 'employer_page' | 'ats_page' | 'unclassified_page' | null
  applicationUrl?: string | null
  nightShift?: boolean | null
  pakistanEligibility?: 'allowed' | 'not_allowed' | null
  workingHours?: string | null
  raw?: unknown
}
