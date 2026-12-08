# CareerPilot AI: Project Status

Last audited: 2026-12-07. Audit method: repository inspection, a full test run, and a read of the tool and command sources. Nothing was changed in code during the audit.

## 1. What this repository actually is

The repo is a **Claude Code workspace**, not an application. It was started from an open-source "AI Job Search" template (MIT; see `README.md`, `AGENTS.md`, `CHANGELOG.md`). It has:

- **Prompt-driven workflows** in `.claude/commands/*.md`, `.claude/skills/**` and `.claude/agents/*.md`. Claude Code reads these and orchestrates the work.
- **Python helper tools** in `tools/*.py` and `salary_lookup.py`. They are deterministic, standard-library-first utilities that the prompts call.
- **Portal CLIs** in `.agents/skills/*/cli` (TypeScript, run with Bun).
- **LaTeX templates** in `cv/` and `cover_letters/`.
- **JSON file state** in `job_scraper/seen_jobs.json` (git-ignored).

There is **no server, no database, no scheduler, no API and no UI**. Nothing runs without a Claude Code session driving it. The "backend" in the product vision does not exist yet. Only its building blocks do.

| Item | Value |
|---|---|
| Root | `C:\Users\Zeeshan Haider\Desktop\careerpilot-ai` |
| Remote | `origin` → `github.com/mzeeshanh-dev/careerpilot-ai` (visibility not checked; `gh` is not installed) |
| Branch | `main`, one commit (`e576f5c initial MVP ready`), in sync with `origin/main` |
| Working tree | Clean at audit start |
| Toolchain present | Python 3.11.4, Node 26, lualatex, xelatex, pypdf, openpyxl |
| Toolchain missing | **Bun** (the portal CLIs are configured to run with it), **pytest**, **gh** |

## 2. Architecture today

```
Claude Code session (required)
  ├─ .claude/commands/*.md      slash-command procedures (the "controllers")
  ├─ .claude/agents/*.md        posting-fetcher, posting-scorer, application-reviewer
  ├─ .claude/skills/**          profile + evaluation rubric (markdown, human/LLM-read)
  └─ calls →
       tools/*.py               deterministic logic (state, keys, verification, guards)
       .agents/skills/*/cli     Bun/TypeScript portal search CLIs
       tools/freehire_fallback.py   Python FreeHire client (works without Bun)
       LaTeX (lualatex/xelatex) CV + cover letter compilation
  └─ state → job_scraper/seen_jobs.json (+ timestamped .bak files)
```

Business logic is split between **Python (deterministic)** and **markdown rubrics (LLM-judged)**. The scoring itself is done by an LLM agent following `04-job-evaluation.md`. Python only stores, validates and renders the results (`tools/rank_state.py`).

### Key modules

| File | Lines | Role |
|---|---|---|
| `tools/rank_state.py` | 1102 | Rank state: `candidates`, `sweep`, `apply`, `migrate`, `resolve`, `audit`, `report` |
| `tools/job_facts.py` | 478 | Structured job facts, fact-conflict handling |
| `tools/job_verify.py` | 562 | Location, working-hours and eligibility verdicts (PASS/FAIL/FLAG/UNVERIFIED) |
| `tools/scrape_state.py` | 157 | Scrape state read/write |
| `tools/job_key.py` | 214 | Cross-source dedup key |
| `tools/freehire_fallback.py` | 335 | FreeHire search and detail without Bun |
| `tools/posting_guard.py`, `fetch_page.py`, `robots_check.py`, `security_guards.py` | 463 / 241 / 211 / 724 | Prompt-injection gate, safe fetch, robots.txt check, write guards |
| `tools/verify_pdf.py`, `verify_layout.py` | 324 / 401 | CV/cover-letter PDF page-count and text-layer checks |
| `salary_lookup.py`, `tools/convert_salary_excel.py` | 402 / 391 | Salary data tooling (low relevance to Pakistan search) |

## 3. Data storage

- `job_scraper/seen_jobs.json`: one JSON file, a dict `{"seen": {<job key>: {...}}}`. **14 entries**: 12 `ranked` (FreeHire CLI source), 2 `skipped` (WebSearch source). Fields: `title, company, url, portal, source, status, scrape_status, posted_date, date_source, deadline, location, cities, country, work_arrangement, employment_type, seniority, salary_min/max/currency/period, years_required_min/max, pakistan_eligibility, working_hours, night_shift, verification, evidence, fit, first_seen`.
- Timestamped backups: `seen_jobs.json.bak-*` (two exist).
- `job_search_tracker.csv`, `documents/applications/`, `company_research/*.json`: **not present yet**. No application has been recorded.
- There is **no migration framework** beyond `rank_state.py migrate` for the job-fact fields.
- **No lifecycle model.** Statuses in use are only `ranked` and `skipped`. The vision's `discovered/enriched/verified/shortlisted/applied/closed/inaccessible/needs_manual_verification` lifecycle is not implemented.

## 4. Commands: actual status

Status is from reading the command files and the tests. Only `rank` and the Python tools were exercised in this audit, through the test suite. No command was run live against the network.

| Command | Status | Notes |
|---|---|---|
| `/setup` | Implemented (prompt) | Profile onboarding. Behavioral interview **not completed**: `02-behavioral-profile.md` is `PENDING`. |
| `/scrape` | Implemented (prompt + tools) | Uses portal CLIs, then WebSearch fallback. LinkedIn and FreeHire enabled. **Bun is not installed, so the CLI path is untested here.** FreeHire works through the Python fallback. |
| `/rank` | Implemented, best-tested | Weights 30/25/15/30 plus pass/fail location gate, as documented in `04-job-evaluation.md`. Behavioral dimension is provisional, so weights are renormalized. |
| `/apply` | Implemented (prompt) | Drafter/reviewer workflow, LaTeX CV and cover letter, mandatory PDF checks. No application has been generated yet. |
| `/interview`, `/upskill`, `/outcome`, `/expand` | Implemented (prompt) | Not exercised. |
| `/gmail-sync` | Needs a **Gmail MCP connector inside Claude Code** | Cannot run standalone. |
| `/notion-sync` | Needs a **Notion MCP server** | Cannot run standalone. |
| `/html-report` | Implemented (prompt) | Static HTML tracker; not an app. |
| `/add-portal`, `/add-template`, `/reset` | Implemented (prompt) | Maintenance. |

## 5. Job sources

| Source | Status |
|---|---|
| FreeHire | **Working** through `tools/freehire_fallback.py` (search + detail). Aggregator only, so verification is aggregator-level, not employer-level. |
| LinkedIn Jobs | Portal CLI configured (`enabled: true`, no auth). **Untested** (needs Bun). Earlier session notes said it was not enabled; the config now says enabled, so re-test. |
| Rozee.pk | **Blocked for automation** (robots.txt). WebSearch fallback only. |
| Indeed Pakistan | Not integrated. No CLI. |
| Company career pages | WebSearch fallback only. |
| Jobbank / Jobdanmark / Jobindex / Jobnet | Denmark-market template CLIs. Disabled for this profile. |

## 6. Tests (run 2026-12-07)

Command: `python -m unittest discover -s tests -t .` (pytest is not installed)

- **1020 tests, 18 skipped, 1 failure, 6 errors, 286 s.**
- All 7 non-passing tests fail for one reason: they expect `.github/workflows/*.yml` files (`upstream-watch.yml`, release workflow) that do not exist in this repo. They guard the upstream template's CI and do not test project functionality.
  - `test_release_workflow` ×3, `test_upstream_triage.WorkflowGuardTests` ×3, `test_workflow_hardening.test_workflows_found` ×1.
- `tests/test_rank_improvements.py` and the other rank/scrape/verify tests **pass**.
- The suite is strong on the Python tools and weak on end-to-end behavior: nothing tests the scoring agents, the network sources or the LaTeX output.

## 7. Security and privacy findings

1. **HIGH: personal profile files are tracked and already pushed to `origin`.** `01-candidate-profile.md`, `02-behavioral-profile.md`, `03-writing-style.md`, `07-interview-prep.md`, `04/05/06`, `search-queries.md`, `CLAUDE.md`, `README.md`, `cv/main_example.tex`, and some tests mention the candidate by name, location, links and salary expectation. `.gitignore` covers generated CVs, documents and job state, but **not** these. Repo visibility is unverified. If the repo is public, this data is public. **Action for the owner:** check visibility now. Decide whether to make the repo private or to move profile data to a git-ignored location. A history rewrite would be needed to remove what is already pushed. I have not touched this.
2. `CLAUDE.md` and the profile files contain the salary expectation and the employment-end date. Treat as sensitive.
3. `.claude/settings.json` pre-approves running `bun run .agents/skills/*/cli/src/cli.ts`. Those CLIs are third-party-style code. Review before enabling Bun.
4. Good: `.env*`, PDFs, job state, tracker, Gmail sync output, `documents/**` are git-ignored. `security_guards.py` and `posting_guard.py` add prompt-injection and write guards for untrusted posting text.
5. No secrets found in tracked files during the audit (not a full secret scan; run a dedicated scanner before any public release).
6. LLM agents currently write job facts such as evidence and eligibility. Evidence sources are **not independently validated** (known limitation carried over).

## 8. Known limitations (carry-over, status checked)

| Limitation | Status |
|---|---|
| Agent-provided evidence not validated | Still open |
| Manual scores instead of posting-scorer agents | Still open (agents exist; not shown to be used) |
| Bun integration untested | Still open (Bun not installed) |
| Unknown cities return UNVERIFIED | Still open (by design, but needs a city list for PK) |
| Stale facts cannot be cleared by writing null | Not re-verified; `rank_state.py resolve` exists for conflicts |
| Behavioral profile pending | Still open |
| All 12 stored jobs are aggregator-verified only; none passed the location check (working hours missing) | Matches stored data |

## 9. What is missing for the product vision

Nothing in these areas exists yet: lifecycle/status model, application records, company/recruiter research store, daily scheduler, notifications, any HTTP/IPC API, a real database, standalone (Claude-free) AI calls, email send/sync, Electron shell, packaging. Features currently reachable only through Claude Code (LLM scoring, drafting, research) need a **model-provider abstraction** before the app can run without Claude Code.

## 10. Next milestone

See `docs/ROADMAP.md`. In short: **Milestone 0 (privacy and baseline)**, then **Milestone 1 (core domain model and storage)**.
