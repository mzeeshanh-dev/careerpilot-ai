<h1 align="center">CareerPilot AI</h1>

<p align="center">
  <b>A Windows desktop app for the whole job hunt: find fresh jobs, research companies and HR contacts, tailor your CV and cover letter, and send applications you have approved, all from one place.</b><br>
  Free to run. Your data stays on your computer.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/desktop-Electron-47848F?style=flat&logo=electron&logoColor=white" alt="Electron" height="20">
  &nbsp;
  <img src="https://img.shields.io/badge/TypeScript-React_19-3178C6?style=flat&logo=typescript&logoColor=white" alt="TypeScript and React" height="20">
  &nbsp;
  <img src="https://img.shields.io/badge/AI-Claude_Code_(free_login)-2A9D8F?style=flat" alt="Claude Code" height="20">
  &nbsp;
  <img src="https://img.shields.io/badge/LaTeX-CV_%26_cover_letter-008080?style=flat&logo=latex&logoColor=white" alt="LaTeX" height="20">
  &nbsp;
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2A9D8F?style=flat" alt="MIT license" height="20"></a>
</p>

<p align="center">
  <img src="assets/readme/app-dashboard.png" alt="CareerPilot AI dashboard: jobs discovered, high-fit matches, jobs needing verification and automation status" width="100%">
</p>

<p align="center">
  <a href="#the-desktop-app"><b>Desktop app</b></a> &nbsp;·&nbsp;
  <a href="#screenshots"><b>Screenshots</b></a> &nbsp;·&nbsp;
  <a href="#run-the-desktop-app"><b>Run it</b></a> &nbsp;·&nbsp;
  <a href="#email-and-ai-setup"><b>Email and AI setup</b></a> &nbsp;·&nbsp;
  <a href="#the-claude-code-workflow-cli"><b>Claude Code workflow</b></a>
</p>

> [!NOTE]
> This is an independent open-source project. It is not affiliated with, endorsed by, or maintained by Anthropic. Claude Code is referenced only to describe the toolchain it can use.

This repository holds **two ways to work**, sharing the same rules about honesty and privacy:

1. **The desktop app** (`app/`): a standalone Windows application. Open it from a desktop shortcut and everything is on screen.
2. **The Claude Code workflow** (slash commands, Python tools and LaTeX templates in the repository root): the original command-line workflow the app grew out of. See [the Claude Code workflow](#the-claude-code-workflow-cli).

## Table of contents

- [The desktop app](#the-desktop-app): [what it does](#what-it-does), [screenshots](#screenshots), [job sources](#where-the-jobs-come-from), [run it](#run-the-desktop-app), [email and AI setup](#email-and-ai-setup), [architecture](#desktop-app-architecture), [tests](#desktop-app-tests)
- [The Claude Code workflow (CLI)](#the-claude-code-workflow-cli): [about](#about), [features](#features), [how it works](#how-it-works), [tech stack](#tech-stack), [quick start](#quick-start), [commands](#commands)
- [Project structure](#project-structure)
- [Customization](#customization)
- [Testing](#testing)
- [Privacy and safety](#privacy-and-safety)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [Credits and license](#credits-and-license)

---

## The desktop app

### What it does

| | |
|---|---|
| **Discover Jobs** | Pulls fresh Pakistan jobs from free sources. The default view is the last 7 days, open jobs only, Pakistan or remote-eligible. A **★ High match** button and a 24-hour filter find the best new roles fast. Jobs aimed at other countries are hidden. |
| **Honest scoring** | Each job is scored on technical, experience, behavioral and career fit. A "Senior" or "Staff" title lowers the experience score for a junior profile even when no years are written. Scores are provisional estimates and are labelled as such. |
| **Company Intelligence** | Every company with facts taken from its own website, each with the page it came from. Nothing is guessed. |
| **Recruiters & HR** | Public LinkedIn profiles of recruiters, HR and engineering leads, found by web search. They are candidates: you check each one before use. |
| **Contact & Email Research** | One click finds the company website, reads it, collects the business emails it publishes and searches public profiles. Guessed addresses are never marked verified. |
| **Apply Hub** | Everything for one job on one page: apply link, HR contacts and LinkedIn links, the tailored CV and cover letter (build, preview, approve) and the email draft with both PDFs attached. |
| **CV & Cover Letter** | Tailors LaTeX versions per job with AI, checks claims against your profile, builds PDFs and enforces 2 pages for the CV and 1 for the cover letter. Your master CV is never changed. |
| **Email** | Composer, history and inbox sync (IMAP). Every email needs your approval of the exact message, goes to one recipient, and is rate limited with a 30-day duplicate guard. |
| **Tracker** | Board, table and analytics for each application, with follow-ups and interview records. |
| **Search everywhere** | Press **Ctrl+K** to search jobs, companies, contacts and applications at once. Every list also has its own search bar and typeable dropdowns. |
| **Guided tour** | A 15-step walkthrough on first launch, and any time from "Take a tour". |
| **Automation** | Optional daily discovery, backups and reminders. They run only while the app is open. |

### Screenshots

<p align="center">
  <img src="assets/readme/app-discover.png" alt="Discover Jobs: filters for time window, scope, score and status above a table of fresh Pakistan jobs with source, eligibility and score" width="100%"><br>
  <sub><b>Discover Jobs.</b> Fresh, open jobs with filters, sources and provisional scores.</sub>
</p>

<p align="center">
  <img src="assets/readme/app-apply-hub.png" alt="Apply Hub: checklist, apply links, company details and HR contacts for one job" width="100%"><br>
  <sub><b>Apply Hub.</b> The apply link, HR contacts, CV, cover letter and email for one job in one place.</sub>
</p>

<p align="center">
  <img src="assets/readme/app-search.png" alt="Ctrl+K search dialog listing matching jobs" width="49%">
  <img src="assets/readme/app-tour.png" alt="The guided tour highlighting Contact and Email Research" width="49%"><br>
  <sub><b>Search everything (Ctrl+K)</b> and the <b>guided tour</b>.</sub>
</p>

> [!NOTE]
> Screenshots show public job listings only, taken from a demo copy of the app. No personal data is shown.

### Where the jobs come from

Everything below is free: no paid keys are needed. Claude Code's own web search does the company, website and recruiter research through your existing Claude login.

| Source | How it is used |
|---|---|
| **FreeHire** | Aggregates LinkedIn, Indeed and other boards for Pakistan. Marked "aggregator": it is not employer-verified. |
| **We Work Remotely**, **Remotive**, **Himalayas**, **Remote OK** | Free remote-job feeds. Himalayas is searched for jobs open to Pakistan. |
| **Web search (Claude)** | Optional and slow. Keeps only single postings that name an employer. |
| **LinkedIn, Indeed, Wellfound** | Manual only: the app does not scrape them. Add those jobs with **Add job**. |
| **Rozee.pk** | Blocked by its robots.txt, so it is not fetched. |

The app respects `robots.txt` and rate limits, never solves CAPTCHAs, and never invents a posting date, a LinkedIn URL or an email address. Missing facts stay "unverified".

### Run the desktop app

You need Windows, [Node.js](https://nodejs.org) 22 or newer, and a LaTeX distribution that provides `lualatex` and `xelatex` (for PDF building). For free AI features, install [Claude Code](https://claude.com/claude-code) and log in.

```bash
cd app
npm install
npm run app            # builds if needed, then opens the app detached
npm run shortcut       # creates a Desktop shortcut that opens the app (and rebuilds after code changes)
```

| Command | What it does |
|---|---|
| `npm run app` | Opens the app. It rebuilds first when the source changed. Closing the window stops the app and its local server. |
| `npm run app:rebuild` | Forces a rebuild, then opens the app. |
| `npm run shortcut` | Creates the Desktop shortcut. |
| `npm run dev` | Development mode with hot reload. |
| `npm run dist` | Builds the Windows installer (`app/dist/CareerPilot AI Setup 0.1.0.exe`). |
| `npm run typecheck` / `npm test` | Type check and the test suite. |

Your data lives in `%APPDATA%\CareerPilot AI\` (a SQLite database, generated documents and logs). Only one copy of the app runs at a time.

### Email and AI setup

Open **Settings & Integrations**.

- **Your profile.** Fill in the job titles you want, your skills and your years of experience. Scores depend on these, and Discover asks for them before the first run.
- **AI.** The default is the **Claude Code CLI** (free with your Claude login). Groq and other providers are optional. Run "test" to check it.
- **Sending email (SMTP).** Enter host, port, security, username, password and your From address. Use "Send test to myself" first.
- **Reading replies (IMAP).** Optional. Lets the app sync replies and link them to applications.
- **Where secrets go.** Passwords and keys are stored with Windows secure storage (DPAPI). They are never written to the database in plain text, never logged, and never sent to the user interface.

> [!IMPORTANT]
> The app never sends email on its own. Documents are approved by you, then the exact email is approved by you. There is no bulk sending.

### Desktop app architecture

| Layer | Technology |
|---|---|
| Shell | Electron 45 with context isolation, sandbox, a content-security policy, restricted navigation and an allow-list of IPC channels |
| UI | React 19 and TypeScript, built with electron-vite |
| Backend | TypeScript services in the main process: discovery, ranking, companies, contacts, email, documents, scheduler |
| Storage | SQLite (`node:sqlite`) with versioned migrations and backups |
| AI | Claude Code CLI by default, or an HTTP provider; web research through Claude Code's search tool |
| Documents | LaTeX: `lualatex` for the CV and `xelatex` for the cover letter |
| Email | Nodemailer (SMTP) and ImapFlow (IMAP) |
| Validation | Zod schemas on every IPC call |
| Tests | Vitest, including a parity suite against the Python rules (1,264 golden cases) |

```text
app/
├── src/main/        # Electron main process, window, single-instance lock, secure logger
├── src/preload/     # The only bridge to the UI (allow-listed channels)
├── src/backend/     # Services and the API: jobs, discovery, company, contacts, email, documents, ai
├── src/renderer/    # React screens
├── src/shared/      # Channel list and shared types
├── scripts/         # Launcher, shortcut and installer helpers
└── tests/           # Vitest suites
```

### Desktop app tests

```bash
cd app
npm run typecheck
npm test
```

Live checks against real websites and the Claude CLI are skipped unless you set `CP_LIVE=1`.

---

## The Claude Code workflow (CLI)

The original workflow: slash commands run inside [Claude Code](https://claude.com/claude-code), backed by Python tools and LaTeX templates. It needs no desktop app.

## About

Applying for jobs well means doing the same careful work again and again: reading a posting closely, deciding whether it really fits, rewriting a CV and cover letter for it, and keeping track of what you sent. **AI Job Search** turns that into a repeatable workflow inside [Claude Code](https://claude.com/claude-code).

You describe yourself once (skills, experience, deal-breakers, the roles you want). From then on you can search job portals, rank what comes back, and generate a tailored CV and cover letter. Both are compiled to PDF and checked, and the workflow is built never to invent a skill or an achievement you don't have.

It is designed for people who want the speed of AI **without** giving up control: every claim is checked against your own profile, and everything stays in plain files on your machine.

The command-line workflow builds on the MIT-licensed [ai-job-search](https://github.com/ai-job-search-dev/ai-job-search) framework and extends its **scraping and ranking** parts. See [The ranking engine](#the-ranking-engine) and [Credits and license](#credits-and-license).

## Features

| | |
|---|---|
| **Profile-driven** | `/setup` builds your profile from your documents, a pasted CV, or a short interview. |
| **Job discovery** | `/scrape` searches job portals through small CLIs, deduplicates against everything seen before, and gives a quick fit read. |
| **Honest ranking** | `/rank` scores every stored job on technical, experience, behavioral and career fit, with strengths, gaps and veto reasons. |
| **Evidence-based location checks** | PASS / FAIL / FLAG / UNVERIFIED verdicts. Missing information is never treated as a pass. |
| **Tailored documents** | `/apply` drafts a LaTeX CV and cover letter, has a second agent review them, then compiles and inspects the PDFs. |
| **ATS check** | The CV's text layer is extracted and verified the way an applicant-tracking system would read it. |
| **Interview prep** | `/interview` builds a stage-specific prep pack and runs a mock interview. |
| **Tracking** | Application status, outcomes and an offline HTML dashboard. |
| **Untrusted-input safety** | Postings pass an integrity gate; no instructions inside a posting are ever followed. |
| **Local-first** | Your data lives in files in this folder. No hosted service is required. |

## How it works

<p align="center">
  <img src="assets/readme/route.svg" alt="The workflow in order: /setup builds your profile, /scrape finds new postings, /rank shortlists the fits, /apply tailors a CV and cover letter, /interview prepares you." width="100%">
</p>

```mermaid
flowchart LR
    A["/setup<br/>build your profile"] --> B["/scrape<br/>find postings"]
    B --> C["/rank<br/>score and shortlist"]
    C --> D["/apply<br/>CV + cover letter"]
    D --> E["/interview<br/>prep and mock"]
    E --> F["/outcome<br/>record the result"]
    F -.->|"what worked"| A
```

### The `/apply` pipeline

<p align="center">
  <img src="assets/readme/apply.svg" alt="A job posting passes an integrity gate and fit evaluation, then loops through draft, review, revise, and compile plus inspect until the CV is exactly two pages and the cover letter one page." width="100%">
</p>

1. **Parse** the posting (URL or pasted text) through an integrity gate.
2. **Evaluate fit** against your profile and deal-breakers.
3. **Draft** a tailored CV and cover letter in LaTeX.
4. **Review** with a second agent that researches the company and critiques the drafts.
5. **Revise**, then **compile** both PDFs and read the rendered pages. The CV must be exactly two pages and the cover letter one.
6. **ATS-check** the CV's extracted text.
7. **Present** the result with a pass/fail verification checklist.

### The ranking engine

`/rank` is the part of this repository that has been extended the most. It is backed by a small, tested Python state tool, [`tools/rank_state.py`](tools/rank_state.py).

- **Covers every eligible job.** `/rank --all` includes jobs the scraper skipped. The scraper's original decision is kept (`scrape_status`), and the ranking decision is recorded separately, so history is never overwritten.
- **Four-value location verdicts.** `PASS`, `FAIL`, `FLAG` and `UNVERIFIED`. A `PASS` is stored only when a place, a work arrangement, a hiring basis and working hours are stated, **each with a recorded source**. An unsupported `PASS` becomes `UNVERIFIED`.
- **Structured job facts.** Salary and currency, employment type, work arrangement, seniority, required experience, hiring eligibility, verification status, date source and evidence source. Anything not stated stays `null`; nothing is inferred.
- **Auditable conflicts.** If two sources disagree, both values and their sources are kept in `facts_conflicts` until `rank_state.py resolve` records a decision with a reason. Nothing is silently overwritten.
- **Aggregator vs. employer verification.** A job verified only on an aggregator is clearly labelled as such, never as employer-verified.
- **Provisional behavioral scoring.** While the behavioral profile is incomplete, behavioral fit is marked unavailable. Scores use the remaining weights rescaled to 100 and are labelled provisional. No placeholder number is substituted.
- **Python job-detail fallback.** [`tools/freehire_fallback.py`](tools/freehire_fallback.py) fetches FreeHire search and detail data without Bun. It respects `robots.txt`, handles timeouts and API failures, and never fabricates a missing description.
- **Safe state handling.** `migrate` backs up `seen_jobs.json` first and is idempotent. `audit` checks state integrity read-only. Repeated runs on unchanged data produce identical results.

```bash
python tools/rank_state.py candidates --all --include-evidence   # what will be scored
python tools/rank_state.py report --all-ranked                   # re-render the report
python tools/rank_state.py audit                                 # integrity check
python tools/freehire_fallback.py detail <slug-or-url>           # job detail without Bun
```

## Tech stack

| Layer | Technology | Used for |
|---|---|---|
| **Orchestration** | [Claude Code](https://claude.com/claude-code): slash commands, skills, subagents | The whole workflow: `/setup`, `/scrape`, `/rank`, `/apply` and more |
| **Workflow definitions** | Markdown in `.claude/commands/` and `.claude/skills/` | Commands and skills as versioned, readable text |
| **State and tooling** | Python 3.10+ (standard library only) | Ranking state, deduplication, posting integrity gate, PDF verification, FreeHire fallback |
| **Portal search** | [Bun](https://bun.sh) CLIs in `.agents/skills/*/cli/` | LinkedIn, FreeHire and four Danish job portals |
| **Documents** | LaTeX: `moderncv` CV (`lualatex`) and a custom `cover.cls` letter (`xelatex`) | Tailored CV and cover letter PDFs |
| **Data** | JSON and CSV files | Scrape history, rankings, application tracker |
| **Quality** | Python `unittest`, GitHub Actions | Roughly 1,000 tests; CI lints skills and runs the test suite on Linux and Windows |
| **Optional integrations** | Gmail and Notion connectors, `pypdf` | Status sync, pipeline view, ATS text check |

## Quick start

### What you need

| | |
|---|---|
| **[Claude Code](https://claude.com/claude-code)** | The CLI. It needs a Claude subscription or Anthropic API credits. |
| **Python 3.10+** | For the tools in `tools/`. |
| **[Bun](https://bun.sh)** | Runs the portal search CLIs. Not needed for the Python FreeHire fallback. |
| **LaTeX** | A distribution with `lualatex` and `xelatex`: [TeX Live](https://tug.org/texlive/), [MacTeX](https://tug.org/mactex/), [TinyTeX](https://yihui.org/tinytex/) or [MiKTeX](https://miktex.org/). |
| **pypdf** *(optional)* | `pip install pypdf` for the CV's ATS parseability check. |

### 1. Fork and clone

```bash
gh repo clone mzeeshanh-dev/careerpilot-ai
cd careerpilot-ai
```

> [!IMPORTANT]
> **A fork of a public repository is always public**, and `/setup` (step 3 below) writes your personal data (name, contact details, employment history, salary expectations) into **tracked** files. If this copy is for your own job search rather than for contributing changes back, use a **private repository** with this one as `upstream` instead. The two-minute recipe is in [SETUP.md section 8](SETUP.md#8-pulling-upstream-updates-into-your-fork). Fork only to contribute.

### 2. Install the portal tools

```bash
python tools/install_portal_clis.py     # on macOS/Linux you may need python3
```

This runs `bun install` in each portal CLI under `.agents/skills/*/cli/`, with dependency install scripts disabled.

### 3. Set up your profile

```bash
claude
# then, inside Claude Code:
/setup
```

`/setup` offers three paths: read your `documents/` folder (CV, LinkedIn export, diplomas, references), import a single pasted CV, or walk through an interview. The full guide is in [SETUP.md](SETUP.md).

### 4. Search, rank and apply

```text
/scrape                                  # find new postings
/rank --all                              # score every stored job
/apply https://example.com/jobs/12345    # tailor a CV and cover letter
```

If a posting URL can't be fetched, paste the job description into `/apply` instead.

> [!WARNING]
> Postings are treated as untrusted input, but agentic defenses are instruction-level, not a sandbox. On an unfamiliar job board, skim the posting yourself before applying.

## Commands

| Command | What it does |
|---|---|
| **`/setup`** | Builds your profile from your documents, a pasted CV, or an interview |
| **`/scrape`** | Searches job portals for postings that match your profile |
| **`/rank`** | Batch-scores stored jobs into a ranked shortlist with a full report |
| **`/apply`** | Evaluates fit, then drafts, reviews and compiles a tailored CV and cover letter |
| `/interview` | Builds a stage-specific prep pack and runs a mock interview |
| `/outcome` | Records results, archives what you sent, and drafts follow-ups |
| `/gmail-sync` | Proposes application status updates from your Gmail |
| `/notion-sync` | Publishes a read-only view of your pipeline to Notion |
| `/html-report` | Generates an offline dashboard of your applications |
| `/expand` | Adds competencies found in your public profiles and course syllabi |
| `/upskill` | Maps your skill gaps and builds a learning plan |
| `/add-template` | Registers your own CV or cover letter template |
| `/add-portal` | Generates a search skill for a job board in your market |
| `/reset` | Wipes profile data or documents (asks you to type `RESET` first) |

## Project structure

<details>
<summary>Show the repository layout</summary>

```text
careerpilot-ai/
├── app/                          # The CareerPilot AI desktop application (Electron + React + TypeScript)
├── docs/                         # Project status, implementation progress and roadmap
├── assets/readme/                # README images and screenshots
├── CLAUDE.md                     # Your profile and the workflow rules Claude follows
├── .claude/
│   ├── commands/                 # Slash commands: /setup /scrape /rank /apply ...
│   ├── skills/
│   │   ├── job-application-assistant/   # Profile, evaluation, CV and letter guidance
│   │   ├── job-scraper/                 # Job search orchestration
│   │   └── upskill/                     # Skill-gap analysis
│   └── settings.json             # Scoped Claude Code permissions
├── .agents/skills/               # Portal search CLIs (Bun)
│   ├── linkedin-search/          # Country-agnostic
│   ├── freehire-search/          # freehire.me aggregator (REST API, no key)
│   └── jobbank-, jobdanmark-, jobindex-, jobnet-search/   # Danish portals
├── tools/                        # Python tools (standard library)
│   ├── rank_state.py             # /rank state, scoring, report, migrate, resolve, audit
│   ├── job_facts.py              # Structured facts and location verdicts
│   ├── job_verify.py             # Verification and evidence classification
│   ├── freehire_fallback.py      # FreeHire detail/search without Bun
│   ├── scrape_state.py           # Scrape history and deduplication
│   ├── posting_guard.py          # Integrity gate for untrusted postings
│   ├── verify_pdf.py, verify_layout.py   # Compiled-PDF checks
│   └── robots_check.py, fetch_page.py    # robots.txt-aware fetching
├── cv/                           # moderncv LaTeX CVs
├── cover_letters/                # cover.cls letters and fonts
├── templates/                    # Custom templates (/add-template)
├── documents/                    # Source material for /setup and /expand
├── job_scraper/                  # Scrape and ranking state (gitignored)
├── tests/                        # unittest suite
├── .github/workflows/            # CI and release workflows
├── SETUP.md                      # Detailed setup guide
└── CONTRIBUTING.md               # How to contribute
```

</details>

## Customization

| To change | Edit |
|---|---|
| Your profile, goals and deal-breakers | `CLAUDE.md` and `private/01-candidate-profile.md` |
| Behavioral assessment | `02-behavioral-profile.md` (while it is marked `STATUS: PENDING`, behavioral scores are provisional) |
| Fit scoring weights and bands | `04-job-evaluation.md` |
| Search queries and locations | `.claude/skills/job-scraper/search-queries.md`, or run `/setup --section search` |
| CV and cover-letter style | `05-cv-templates.md`, `06-cover-letter-templates.md`, or `/add-template` |
| Job boards for your country | `/add-portal` |

## Testing

The desktop app has its own suite (see [Desktop app tests](#desktop-app-tests)). The command-line tools are tested with `unittest`:

```bash
python -m unittest discover -s tests -t .
```

The suite covers the state tools, ranking and location logic, the FreeHire fallback, posting safety, PDF verification and the command specs. It needs no network access.

> [!NOTE]
> Tests that check the *unpersonalized template* (placeholder integrity, reset skeletons) are expected to fail in a checkout whose profile and CV have been personalized. The `documents/` reset tests also read `git ls-files`, so they need at least one commit.

## Privacy and safety

- **Your data stays local.** The profile, scrape history (`job_scraper/seen_jobs.json`), tracker and application archives are plain files. Scrape state and its backups are gitignored.
- **Postings are untrusted.** Hidden text and instruction-shaped lines are flagged by [`tools/posting_guard.py`](tools/posting_guard.py), and links inside a posting are never followed.
- **Access rules are respected.** Fetching is `GET`-only and checks `robots.txt` first.
- **No invented facts.** Documents are verified against your profile. Missing job information stays `null` or `UNVERIFIED`.
- **The desktop app keeps secrets in Windows secure storage** and never sends email without your approval of that exact message. Personal files live in the git-ignored `private/` folder and in `%APPDATA%\CareerPilot AI\`; neither is committed.
- **Review before you push.** Personalizing this project writes personal data into tracked files. Use a private repository, or check `git status` before every push.

See [SECURITY.md](SECURITY.md) for the security policy.

## Known limitations

- Scores are triage estimates from posting text. `/apply` re-evaluates a job properly before anything is drafted.
- Working hours are rarely stated in postings, so many location verdicts correctly stay `UNVERIFIED`.
- The job-board labels an agent supplies as evidence are checked for presence, not truth. Tool-extracted facts are the reliable ones.
- Aggregator verification is not employer verification. Check the employer's own page before applying.
- The Danish portal skills are market-specific examples. Use `/add-portal` for other countries.

- **Desktop app:** Windows only for now. LinkedIn, Indeed and Wellfound are manual (not scraped), and Rozee.pk is blocked by its robots.txt. Recruiter and website results come from web search, so they are candidates that need your check, and they can differ from run to run. SMTP sending, IMAP sync and Groq depend on your own credentials and are not verified until you add them.

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first. It explains what gets merged and what belongs in a fork.

## Credits and license

**CareerPilot AI** (the desktop application in `app/`, the free research providers, Apply Hub, the ranking port to TypeScript and the integration of the two workflows) is built by [mzeeshanh-dev](https://github.com/mzeeshanh-dev) with [Claude Code](https://claude.com/claude-code).

The command-line workflow (slash commands, Python tools, LaTeX templates and mascot artwork) derives from the MIT-licensed [ai-job-search](https://github.com/ai-job-search-dev/ai-job-search) project, and its job-search CLI skills come from [mikkelkrogsholm/skills](https://github.com/mikkelkrogsholm/skills). The MIT license requires that their copyright notice stays with the code that came from them, so it is kept in [LICENSE](LICENSE).

Released under the [MIT License](LICENSE).

<p align="center">
  <img src="assets/mascot/pip_flight_loop.gif" alt="Pip, the courier bird" width="120"><br>
  <sub>Pip delivers. Good luck out there.</sub>
</p>
