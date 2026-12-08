// Versioned, forward-only migrations. Each runs in a transaction and is recorded
// in schema_migrations. Never edit a released migration; add a new one.
import { APPLICATION_STATUSES, CONTACT_RELEVANCE, EMAIL_ORIGINS, EMAIL_VERIFICATION, JOB_STATUSES, OUTBOUND_STATUSES } from '../../shared/domain'

const list = (xs: readonly string[]) => xs.map((x) => `'${x.replace(/'/g, "''")}'`).join(', ')

export interface Migration { version: number; name: string; sql: string }

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE candidate_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,                 -- JSON; verified facts only, edited by the user, never by AI
  behavioral_pending INTEGER NOT NULL DEFAULT 1,
  source_path TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sources (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, access TEXT NOT NULL DEFAULT 'open'
    CHECK (access IN ('open','api_key','manual_only','blocked')),
  note TEXT, config TEXT NOT NULL DEFAULT '{}',
  runs_ok INTEGER NOT NULL DEFAULT 0, runs_failed INTEGER NOT NULL DEFAULT 0,
  last_status TEXT, last_error TEXT, last_run_at TEXT
);

CREATE TABLE companies (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
  website TEXT, linkedin_url TEXT, careers_url TEXT, industry TEXT, headquarters TEXT,
  locations TEXT, description TEXT, products TEXT, size TEXT,
  ai_summary TEXT, ai_relevance TEXT,  -- interpretation, kept apart from verified facts
  verified_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE company_facts (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  field TEXT NOT NULL, value TEXT NOT NULL, source_url TEXT NOT NULL,
  observed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_company_facts_company ON company_facts(company_id);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL, company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL, company_name TEXT NOT NULL,
  url TEXT, source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL, source_job_id TEXT,
  description TEXT, location TEXT, cities TEXT, country TEXT,
  work_arrangement TEXT CHECK (work_arrangement IS NULL OR work_arrangement IN ('onsite','hybrid','remote')),
  employment_type TEXT CHECK (employment_type IS NULL OR employment_type IN ('full_time','part_time','contract','internship','freelance')),
  seniority TEXT CHECK (seniority IS NULL OR seniority IN ('intern','junior','mid','senior','lead','principal')),
  salary_min REAL, salary_max REAL, salary_currency TEXT, salary_period TEXT,
  years_min REAL, years_max REAL,
  posted_date TEXT, date_source TEXT, listing_seen_date TEXT, deadline TEXT,
  pakistan_eligibility TEXT CHECK (pakistan_eligibility IS NULL OR pakistan_eligibility IN ('allowed','not_allowed')),
  working_hours TEXT, night_shift INTEGER CHECK (night_shift IS NULL OR night_shift IN (0,1)),
  status TEXT NOT NULL DEFAULT 'discovered' CHECK (status IN (${list(JOB_STATUSES)})),
  verification TEXT, evidence_kind TEXT,         -- evidence_kind: aggregator_page | employer_page | ats_page | unclassified_page
  application_url TEXT, application_url_checked_at TEXT,
  content_hash TEXT, change_count INTEGER NOT NULL DEFAULT 0,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  closed_reason TEXT, raw TEXT
);
CREATE INDEX idx_jobs_status ON jobs(status);
CREATE INDEX idx_jobs_company ON jobs(company_id);
CREATE INDEX idx_jobs_posted ON jobs(posted_date);
CREATE INDEX idx_jobs_source ON jobs(source_id);

CREATE TABLE job_requirements (
  id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('required','preferred','nice_to_have','deal_breaker')),
  skill TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'source' CHECK (origin IN ('source','ai','manual')),
  UNIQUE (job_id, kind, skill)
);
CREATE TABLE job_evidence (
  id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  field TEXT NOT NULL, value TEXT, source_url TEXT, evidence_kind TEXT,
  observed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_job_evidence_job ON job_evidence(job_id);

CREATE TABLE job_rankings (
  id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), is_current INTEGER NOT NULL DEFAULT 1,
  technical REAL, experience REAL, behavioral REAL, career REAL,
  overall INTEGER NOT NULL CHECK (overall BETWEEN 0 AND 100), band TEXT NOT NULL,
  provisional INTEGER NOT NULL DEFAULT 0,
  location_verdict TEXT NOT NULL CHECK (location_verdict IN ('PASS','FAIL','FLAG','UNVERIFIED')),
  location_reasons TEXT, location_unverified TEXT,
  vetoed INTEGER NOT NULL DEFAULT 0, hard_reject_reasons TEXT,
  strengths TEXT, gaps TEXT, concerns TEXT, missing_skills TEXT,
  salary_note TEXT, verification_confidence TEXT, scorer TEXT NOT NULL DEFAULT 'manual'  -- 'manual' | 'ai:<provider>' | 'import'
);
CREATE INDEX idx_rankings_job ON job_rankings(job_id, is_current);

CREATE TABLE contacts (
  id INTEGER PRIMARY KEY, company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL, title TEXT, department TEXT, linkedin_url TEXT,
  relevance TEXT NOT NULL DEFAULT 'possible' CHECK (relevance IN (${list(CONTACT_RELEVANCE)})),
  relationship TEXT, evidence_url TEXT, evidence_note TEXT,
  origin TEXT NOT NULL DEFAULT 'discovered' CHECK (origin IN ('discovered','manual')),
  verified_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (company_id, linkedin_url)
);
CREATE INDEX idx_contacts_company ON contacts(company_id);

CREATE TABLE contact_emails (
  id INTEGER PRIMARY KEY, contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  origin TEXT NOT NULL CHECK (origin IN (${list(EMAIL_ORIGINS)})),
  provider TEXT, verification TEXT NOT NULL DEFAULT 'unknown' CHECK (verification IN (${list(EMAIL_VERIFICATION)})),
  confidence REAL CHECK (confidence IS NULL OR (confidence BETWEEN 0 AND 100)),
  source_url TEXT, checked_at TEXT, do_not_contact INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_contact_emails_company ON contact_emails(company_id);

CREATE TABLE documents (
  id INTEGER PRIMARY KEY, job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
  application_id INTEGER, kind TEXT NOT NULL CHECK (kind IN ('cv','cover_letter')),
  version INTEGER NOT NULL DEFAULT 1, title TEXT NOT NULL,
  tex_source TEXT NOT NULL, pdf_path TEXT, pages INTEGER, build_log TEXT,
  approved INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (job_id, kind, version)
);

CREATE TABLE applications (
  id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'Interested' CHECK (status IN (${list(APPLICATION_STATUSES)})),
  applied_at TEXT, application_url TEXT,
  cv_document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  cover_document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  outreach_email_id INTEGER, follow_up_at TEXT, outcome TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_applications_status ON applications(status);
CREATE TABLE application_status_history (
  id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_status TEXT, to_status TEXT NOT NULL, note TEXT, changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE interviews (
  id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  scheduled_at TEXT, kind TEXT, location TEXT, interviewers TEXT, notes TEXT, prep TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed','cancelled')), outcome TEXT
);
CREATE TABLE assessments (
  id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  received_at TEXT, due_at TEXT, details TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','submitted','reviewed'))
);
CREATE TABLE follow_ups (
  id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  due_at TEXT NOT NULL, note TEXT, done INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_followups_due ON follow_ups(due_at, done);

CREATE TABLE email_templates (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('recruiter_outreach','job_application','follow_up','interview_follow_up','thank_you','custom')),
  subject TEXT NOT NULL, body_text TEXT NOT NULL, body_html TEXT, builtin INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE emails (
  id INTEGER PRIMARY KEY, direction TEXT NOT NULL CHECK (direction IN ('out','in')),
  message_id TEXT, in_reply_to TEXT, thread_key TEXT,
  job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL, application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  from_addr TEXT, to_addr TEXT, cc TEXT, subject TEXT, body_text TEXT, body_html TEXT, attachments TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (${list(OUTBOUND_STATUSES)}, 'received')),
  error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  approved_at TEXT, sent_at TEXT, received_at TEXT, match_confidence TEXT CHECK (match_confidence IS NULL OR match_confidence IN ('certain','probable','manual','none')),
  classification TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_emails_message_id ON emails(message_id) WHERE message_id IS NOT NULL;
CREATE INDEX idx_emails_app ON emails(application_id);
CREATE INDEX idx_emails_thread ON emails(thread_key);

CREATE TABLE discovery_runs (
  id INTEGER PRIMARY KEY, trigger TEXT NOT NULL CHECK (trigger IN ('manual','schedule')),
  started_at TEXT NOT NULL, finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','partial','failed')),
  jobs_found INTEGER NOT NULL DEFAULT 0, jobs_new INTEGER NOT NULL DEFAULT 0, jobs_updated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE discovery_run_sources (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES discovery_runs(id) ON DELETE CASCADE,
  source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL, source_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok','failed','skipped')), found INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 1, error TEXT
);
CREATE TABLE search_queries (
  id INTEGER PRIMARY KEY, query TEXT NOT NULL, location TEXT NOT NULL DEFAULT '', category TEXT,
  enabled INTEGER NOT NULL DEFAULT 1, UNIQUE (query, location)
);

CREATE TABLE automation_tasks (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
  schedule TEXT NOT NULL, last_run_at TEXT, next_run_at TEXT, last_status TEXT
);
CREATE TABLE automation_runs (
  id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES automation_tasks(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, message TEXT, trigger TEXT NOT NULL DEFAULT 'schedule'
);
CREATE TABLE activity_log (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL DEFAULT (datetime('now')), entity TEXT NOT NULL, entity_id INTEGER, action TEXT NOT NULL, detail TEXT
);
CREATE INDEX idx_activity_entity ON activity_log(entity, entity_id);
`
  },
  {
    version: 2, name: 'foreign_location',
    sql: `ALTER TABLE jobs ADD COLUMN foreign_location INTEGER NOT NULL DEFAULT 0;`
  }
]
