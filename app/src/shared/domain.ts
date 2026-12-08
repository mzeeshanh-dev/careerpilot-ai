// Vocabulary shared by the backend, main process and renderer.
export const JOB_STATUSES = [
  'discovered', 'enriched', 'verified', 'ranked', 'shortlisted', 'rejected',
  'applied', 'closed', 'inaccessible', 'needs_manual_verification'
] as const
export type JobStatus = (typeof JOB_STATUSES)[number]

export const APPLICATION_STATUSES = [
  'Interested', 'Shortlisted', 'Preparing', 'Ready to Apply', 'Applied',
  'Recruiter Contacted', 'Assessment Received', 'Interview Scheduled',
  'Interview Completed', 'Rejected', 'No Response', 'Offer Received', 'Withdrawn'
] as const
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number]

export const LOCATION_VERDICTS = ['PASS', 'FAIL', 'FLAG', 'UNVERIFIED'] as const
export type LocationVerdict = (typeof LOCATION_VERDICTS)[number]

export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'contract', 'internship', 'freelance'] as const
export const WORK_ARRANGEMENTS = ['onsite', 'hybrid', 'remote'] as const
export const SENIORITIES = ['intern', 'junior', 'mid', 'senior', 'lead', 'principal'] as const
export const SALARY_PERIODS = ['hour', 'day', 'week', 'month', 'year'] as const

export const CONTACT_RELEVANCE = [
  'confirmed_job_poster', 'confirmed_recruiter', 'company_hr', 'senior_technical', 'possible'
] as const
export type ContactRelevance = (typeof CONTACT_RELEVANCE)[number]

export const EMAIL_ORIGINS = ['public', 'provider', 'manual', 'pattern_guess'] as const
export const EMAIL_VERIFICATION = ['verified', 'valid_unverified', 'risky', 'invalid', 'unknown'] as const
export type EmailVerification = (typeof EMAIL_VERIFICATION)[number]

export const OUTBOUND_STATUSES = ['draft', 'approved', 'sending', 'sent', 'failed'] as const
