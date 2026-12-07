<p align="center">
  <img src="assets/readme/hero.svg" alt="AI Job Search. Pip the courier bird carries an application along a flight path to its destination." width="100%">
</p>

<h1 align="center">AI Job Search</h1>

<p align="center">
  <b>A job-application workspace that runs on your machine, powered by <a href="https://claude.com/claude-code">Claude Code</a>.</b><br>
  Find postings, rank them honestly, tailor a CV and cover letter, and prepare for the interview.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/built_on-Claude_Code-2A9D8F?style=flat" alt="Built on Claude Code" height="20">
  &nbsp;
  <img src="https://img.shields.io/badge/python-3.10%2B-3776AB?style=flat&logo=python&logoColor=white" alt="Python 3.10+" height="20">
  &nbsp;
  <img src="https://img.shields.io/badge/bun-portal_CLIs-000000?style=flat&logo=bun&logoColor=white" alt="Bun" height="20">
  &nbsp;
  <img src="https://img.shields.io/badge/LaTeX-CV_%26_cover_letter-008080?style=flat&logo=latex&logoColor=white" alt="LaTeX" height="20">
  &nbsp;
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2A9D8F?style=flat" alt="MIT license" height="20"></a>
</p>

<p align="center">
  <a href="#about"><b>About</b></a> &nbsp;·&nbsp;
  <a href="#features"><b>Features</b></a> &nbsp;·&nbsp;
  <a href="#how-it-works"><b>How it works</b></a> &nbsp;·&nbsp;
  <a href="#tech-stack"><b>Tech stack</b></a> &nbsp;·&nbsp;
  <a href="#quick-start"><b>Quick start</b></a> &nbsp;·&nbsp;
  <a href="#commands"><b>Commands</b></a>
</p>

> [!NOTE]
> This is an independent open-source project. It is not affiliated with, endorsed by, or maintained by Anthropic. Claude Code is referenced only to describe the toolchain the workflow runs on.

---

## Table of contents

- [About](#about)
- [Features](#features)
- [How it works](#how-it-works)
  - [The `/apply` pipeline](#the-apply-pipeline)
  - [The ranking engine](#the-ranking-engine)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [Commands](#commands)
- [Project structure](#project-structure)
- [Customization](#customization)
- [Testing](#testing)
- [Privacy and safety](#privacy-and-safety)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [Acknowledgements](#acknowledgements)
- [License](#license)

---

## About

Applying for jobs well means doing the same careful work again and again: reading a posting closely, deciding whether it really fits, rewriting a CV and cover letter for it, and keeping track of what you sent. **AI Job Search** turns that into a repeatable workflow inside [Claude Code](https://claude.com/claude-code).

You describe yourself once (skills, experience, deal-breakers, the roles you want). From then on you can search job portals, rank what comes back, and generate a tailored CV and cover letter. Both are compiled to PDF and checked, and the workflow is built never to invent a skill or an achievement you don't have.

It is designed for people who want the speed of AI **without** giving up control: every claim is checked against your own profile, and everything stays in plain files on your machine.

This repository builds on the open-source [ai-job-search](https://github.com/ai-job-search-dev/ai-job-search) framework by Mads Lorentzen (MIT) and extends the **scraping and ranking** workflow. See [The ranking engine](#the-ranking-engine) and [Acknowledgements](#acknowledgements).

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
gh repo fork mzeeshanh-dev/ai-job-search --clone
cd ai-job-search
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
ai-job-search/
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
| Your profile, goals and deal-breakers | `CLAUDE.md` and `.claude/skills/job-application-assistant/01-candidate-profile.md` |
| Behavioral assessment | `02-behavioral-profile.md` (while it is marked `STATUS: PENDING`, behavioral scores are provisional) |
| Fit scoring weights and bands | `04-job-evaluation.md` |
| Search queries and locations | `.claude/skills/job-scraper/search-queries.md`, or run `/setup --section search` |
| CV and cover-letter style | `05-cv-templates.md`, `06-cover-letter-templates.md`, or `/add-template` |
| Job boards for your country | `/add-portal` |

## Testing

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
- **Review before you push.** Personalizing this project writes personal data into tracked files. Use a private repository, or check `git status` before every push.

See [SECURITY.md](SECURITY.md) for the security policy.

## Known limitations

- Scores are triage estimates from posting text. `/apply` re-evaluates a job properly before anything is drafted.
- Working hours are rarely stated in postings, so many location verdicts correctly stay `UNVERIFIED`.
- The job-board labels an agent supplies as evidence are checked for presence, not truth. Tool-extracted facts are the reliable ones.
- Aggregator verification is not employer verification. Check the employer's own page before applying.
- The Danish portal skills are market-specific examples. Use `/add-portal` for other countries.

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first. It explains what gets merged and what belongs in a fork.

## Acknowledgements

- [Mads Lorentzen](https://github.com/ai-job-search-dev/ai-job-search) for the original open-source AI Job Search framework this project builds on.
- [Mikkel Krogholm](https://github.com/mikkelkrogsholm/skills) for the job-search CLI skills.
- Built with [Claude Code](https://claude.com/claude-code) by [Anthropic](https://anthropic.com).

## License

Released under the [MIT License](LICENSE). The original copyright notice is retained as the license requires.

<p align="center">
  <img src="assets/mascot/pip_flight_loop.gif" alt="Pip, the courier bird" width="120"><br>
  <sub>Pip delivers. Good luck out there.</sub>
</p>
