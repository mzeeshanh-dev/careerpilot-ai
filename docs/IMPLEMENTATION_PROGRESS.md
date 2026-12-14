# Implementation progress log

"Verified" means a test or command was actually run. Last updated 2026-12-07.

## Decisions
- **Stack:** Electron 45 + TypeScript + React 19 (electron-vite). Backend runs in the Electron main process; no server. SQLite via Node's built-in `node:sqlite`, so there is no native module to rebuild.
- **API boundary:** `app/src/shared/channels.ts` (channel list) + `app/src/backend/api.ts` (zod-validated handler per channel). The renderer reaches only these through a whitelisting preload.
- **Python reuse:** deterministic rules (`tools/job_facts.py`, `tools/rank_state.py`) are ported to `app/src/backend/rules/`. Parity is enforced by `app/tests/parity.test.ts` against golden JSON from the Python code (864 location + 400 score cases; regenerate with `python app/scripts/gen_golden.py`). The Python tools remain the Claude Code path.
- **Credentials:** Electron `safeStorage` (Windows DPAPI). Secrets never enter the DB, logs or renderer; `settings.get` returns only "is set" flags.
- **Score weights:** code and rubric use technical 30 / experience 25 / **behavioral 15** / career 30; location is a pass/fail gate, not a weighted dimension. (The product brief labelled the 15 as "location and eligibility"; code follows the rubric.) While the behavioral profile is pending the other weights are renormalised and the score is flagged provisional.

## Done (verified)
- **Milestone 0:** personal files moved to git-ignored `private/`; Python suite green (workflow tests skip when `.github/` is absent); Bun installed, FreeHire/LinkedIn CLIs typecheck and pass their tests. LinkedIn live access not exercised.
- **Backend:** schema + migrations, jobs repo (dedupe, repost detection, guarded lifecycle, inaccessible never auto-closed), ranking (veto cannot be outscored; unknown stays unknown), legacy importer, discovery (FreeHire, Remote OK, We Work Remotely, employer JSON-LD; robots gate; retries; per-source isolation), company intelligence, contacts, email discovery (Hunter + manual + public pages), SMTP send with approval gate/limits/duplicate guard, IMAP sync + reply matching, LaTeX documents (page-count gated approval), application tracker (13 statuses), scheduler (8 tasks), AI provider abstraction.
- **Electron shell:** contextIsolation on, nodeIntegration off, sandbox on, CSP, navigation/window-open restricted, permission requests denied, sender+channel check on IPC, `openExternal` http(s) only, tray + single instance, secret-redacting log.
- **UI:** all 14 screens, light/dark. Smoke-tested over the DevTools protocol against both the dev build and the packaged exe: every route renders with no error banner; `window.require/process` absent; unknown channel and `file://` external open are rejected.
- **Tests:** `app/` vitest 56 passing (7 files, incl. `api.test.ts` end-to-end), `tsc --noEmit` clean.
- **Installer:** `app/dist/CareerPilot AI Setup 0.1.0.exe` (NSIS, x64, ~119 MB, unsigned).

## Awaiting credentials / not implemented
- AI features (AI rank, requirement extraction, outreach drafts, tailoring, company summary, interview prep): need the user's own API key (or a local OpenAI-compatible endpoint). Not exercised live.
- SMTP / IMAP: implemented and tested against fakes; not tested against a real mailbox.
- Brave search (website/recruiter suggestions) and Hunter (email discovery): need keys; not exercised live.
- **Not implemented:** Snov and Apollo adapters; Gmail API/OAuth (IMAP only); LinkedIn/Indeed/Wellfound/Rozee automated search (manual-only or blocked by design); code signing; auto-update; custom app icon.
- Cover-letter master template is not bundled (it is personal); the installer ships only `cover.cls` and fonts. Import the master CV in Settings; place the cover-letter master at `<data>/templates/cover_letters/cover_example.tex`. LaTeX (lualatex/xelatex) must be installed for PDF builds.

## Known limitations
- An unreachable `robots.txt` is reported as `ROBOTS_BLOCKED` (conservative; the message is misleading for a mistyped API URL).
- The Bun FreeHire CLI returns an empty `url` where the Python fallback fills it in.
- Renderer bundle is a single ~720 kB chunk (no code splitting).

## Privacy notes
- `private/` is git-ignored. `04-job-evaluation.md` and `search-queries.md` remain tracked and contain salary/city preferences and the candidate's name (low sensitivity).
- Git history still contains the earlier personal files. Removing them needs a history rewrite and force-push, which was not authorised. Keep the repo private.
- Nothing has been committed or pushed in this work.

## Run / test
- Dev: `cd app && npm install && node node_modules/electron/install.js && npm run dev`
- Tests: `cd app && npm test && npm run typecheck`; Python: `python -m pytest tests`
- Package: `cd app && npm run dist` → `app/dist/`
- User data (Windows): `%APPDATA%\CareerPilot AI\` (database, backups, logs). In dev, the profile is read from the repo's `private/`.


## Update 2026-12-08: free research, Pakistan jobs, recruiters

**Free providers (no paid keys).** Hunter and Brave are now optional extras. The default research provider is Claude Code's own web search (`claude -p` with only the WebSearch tool), using your Claude Pro login. It finds company websites, company LinkedIn pages and public LinkedIn profiles of recruiters/HR/engineering leads. Results are *candidates*: never marked verified automatically; guessed emails are never shown as verified; without Hunter, emails come only from the company's own public pages.

**Job sources (live-verified 2026-12-08, real profile, isolated DB).** FreeHire (aggregates LinkedIn/Indeed/other boards for Pakistan; aggregator-verified only), We Work Remotely, Remotive, Himalayas (Pakistan-eligible remote search), Remote OK (occasionally fails on robots.txt under load). Web search jobs (Claude) is opt-in: slow, and only single postings with a named employer are kept. Rozee is blocked by its robots.txt; LinkedIn, Indeed, Wellfound are manual-only (no scraping).

**Filters.** Discover defaults to last 7 days, Pakistan scope, open only, hide rejected. Pakistan scope hides rows not closed to Pakistan but located elsewhere (e.g. South Africa, Italy). Undated jobs use first-seen date (shown in italics). A 24h view is the "Last 24 hours" option.

**Known limits.** Rows stored before this update keep old country tags until re-discovered. SMTP, IMAP, Groq and real email sending are not verified live (you will add credentials in Settings). Scores are provisional heuristics. Recruiter results need your manual confirmation.


## Update 2026-12-08 (later): Apply Hub, search, setup-first
- **Apply Hub** (sidebar, Apply group; also a button on each job): per job it shows the apply link, job posting and careers links, company website/LinkedIn, public HR/recruiter profiles with LinkedIn links, usable emails (hiring-style addresses ranked first), the CV and cover letter (build, open, approve) and the email draft. "Prepare everything" creates the application, the CV and cover letter (AI-tailored when an AI provider works, otherwise a copy of the master with a clear warning), builds the PDFs and researches contacts. It never sends: the user approves the documents, then approves the exact email (one recipient, rate limits and duplicate guard apply). Guessed addresses are refused.
- Ctrl+K global search, page search bars, searchable dropdowns, High match filter, profile-first gate (titles, skills, years), seniority-aware experience score, one-click company research (website, facts, public emails, LinkedIn profiles).
- Not verified live: SMTP sending, IMAP sync, AI tailoring through the packaged app (fresh profile had no AI provider configured, so the documents fell back to the master).
- Guided tour (first run, and "Take a tour" in the sidebar) is built.
- Profile changes re-score provisional (heuristic) rankings; AI and manual scores are never overwritten. Stale "Pakistan" country tags from earlier runs are repaired at startup.
- AI default is now the Claude Code CLI (free). Verified live: Apply Hub tailored a 2-page CV and 1-page cover letter through it.
