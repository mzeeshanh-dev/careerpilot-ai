# CareerPilot AI: Roadmap

Status key: ☐ not started · ◐ partial · ✔ done. Update this file whenever a milestone changes state.

## Guiding decisions (proposed, awaiting approval)

- **Core in a standalone library first, UI last.** A `careerpilot/` Python package (or equivalent) owns domain logic, storage and sources. The existing `tools/*.py` are reused by import, not rewritten.
- **SQLite** for persistence (single file, no server, easy Electron packaging). `seen_jobs.json` is imported once, then kept as a backup format.
- **A local HTTP API (loopback only)** between the Electron app and the core, documented with OpenAPI. Chosen over spawning CLIs because it is testable independently of the UI.
- **Deterministic rules stay in code. LLM judgments sit behind a provider interface** that can be a Claude/OpenAI API key, or Ollama locally. Claude Code is dev tooling only.
- No Redis, queues or microservices. A scheduler inside the core process, or a Windows Task Scheduler entry created by the app, is enough.

## Milestone 0: Privacy and baseline  ◐ (blocking)

| # | Task | Acceptance | Status |
|---|---|---|---|
| 0.1 | Verify GitHub repo visibility; decide private vs. profile-data relocation | Owner decision recorded; if public, remediation plan agreed | ☐ |
| 0.2 | Git-ignore (or relocate) personal profile files; add a `profile.example` pattern | `git ls-files` shows no personal data; app reads profile from a user-data directory | ☐ |
| 0.3 | Fix or remove the 7 upstream-CI tests | `unittest discover` passes with 0 failures, or the tests are explicitly skipped with a reason | ☐ |
| 0.4 | Add `pytest` or document `unittest` as the runner; add `requirements-dev` | One documented test command | ☐ |
| 0.5 | Install Bun, re-test LinkedIn and FreeHire CLIs live | A recorded pass/fail per source in PROJECT_STATUS.md | ☐ |
| 0.6 | Audit docs (`PROJECT_STATUS.md`, `ROADMAP.md`) | Created | ✔ |

## Milestone 1: Domain model and storage  ☐

Dependencies: M0.2.

- SQLite schema + versioned migrations: `jobs`, `job_sources`, `job_events` (status history), `companies`, `contacts`, `applications`, `documents`, `drafts`, `search_runs`.
- Lifecycle enum: `discovered → enriched → verified → ranked → shortlisted → applied`, plus `rejected`, `closed`, `inaccessible`, `needs_manual_verification`. Inaccessible is never auto-converted to closed.
- Importer for `seen_jobs.json` that keeps every field and writes a backup first.
- Acceptance: importer round-trips all 14 existing jobs; migrations are idempotent; unit tests cover transitions and duplicate-application prevention.

## Milestone 2: Discovery engine (Phase 1)  ☐

Dependencies: M1.

- Source adapter interface; adapters for FreeHire (Python), LinkedIn (after M0.5), WebSearch/company pages. Rozee stays excluded while robots.txt forbids automation.
- Search matrix: locations (Rawalpindi, Islamabad, Lahore, remote-PK, international-remote) × role categories from `search-queries.md`.
- Cross-source dedup (reuse `job_key.py`), repost/change detection, posted-date vs. listing-date handling, link verification, retries with limits, per-source failure report, search history.
- Scheduler in the core process with configurable times; manual refresh; idempotent runs.
- Acceptance: a scheduled run twice in a row yields no duplicates; a dead source is reported and does not abort the run; works with no Claude Code process.

## Milestone 3: Evaluation service  ☐

Dependencies: M1; provider interface from M2.

- Port the rubric into code: deterministic gates (location, night shift, eligibility, language) and weighted scoring (30/25/15/30, renormalized while the behavioral profile is pending).
- LLM provider interface for requirement classification (required / preferred / nice-to-have / deal-breaker), with stored evidence and an explanation.
- Acceptance: a high score can never override a failed deal-breaker (test); evidence is stored with its source URL.

## Milestone 4: Company and recruiter research (Phase 2)  ☐

- Company profile, official site, careers page, employer-side posting, hiring status, all with source URL and verification status.
- Contact records with the four-state email classification: verified public email, public contact form, unverified, none found. **No guessed emails.**
- Acceptance: "no contact found" is a first-class result; nothing is stored without a source URL.

## Milestone 5: Application workspace (Phase 3)  ☐

- Per-job tailored CV and cover letter from the existing LaTeX templates, plus a recruiter email draft. Master CV is never modified.
- Reuse `verify_pdf.py` / `verify_layout.py` (2-page CV, 1-page letter, ATS text layer).
- Profile facts change only through an explicit user-approved edit.
- Acceptance: drafts saved against the job; export/copy works; no send path exists.

## Milestone 6: Application tracking (Phase 4)  ☐

- Statuses and history per the vision (Interested → … → Offer/Withdrawn), follow-up reminders, duplicate-application guard, analytics computed only from real records.

## Milestone 7: API layer  ☐

- Loopback HTTP API over M1–M6, OpenAPI spec, input validation, structured error model, structured logging with secret redaction.

## Milestone 8: Electron desktop app  ☐

Dependencies: M7 stable. Pending approval of the stack. UI skill (`ui-ux-pro-max` / `ui-styling`) to be read before the design system is set.

- Context isolation on, node integration off, preload bridge with validated IPC, restricted navigation, OS-keychain credential storage, a packaged Windows installer, background scheduling, backup/recovery docs.
- Screens: Dashboard, Discover, Job Details, Company Intelligence, Application Workspace, Tracker, Profile & Settings. Every control wired to the API.

## Milestone 9: Email integration (Phase 5)  ☐

- SMTP and/or Gmail API with secure credential storage, drafts, sent history, reply sync. **Every send needs explicit per-message user approval.** No bulk sending.

## Open questions for the owner

1. Is the GitHub repo public? (M0.1)
2. Which LLM provider should the standalone app use: a paid API key, or local Ollama (you already use it at work)?
3. Is the repo to remain a fork of the open-source template (keep upstream tests/CI) or become its own project?
