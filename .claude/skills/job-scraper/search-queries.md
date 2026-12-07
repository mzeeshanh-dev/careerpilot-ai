# Search Queries for Job Scraper

<!-- Configured by /setup for Muhammad Zeeshan Haider. Re-run `/setup --section search` to change. -->

## Installed portal CLIs (primary for `/scrape`)

`/scrape` discovers every portal skill under `.agents/skills/*/SKILL.md` and runs its CLI first. Enabled for this profile: `linkedin-search` and `freehire-search`. Portal skills for other markets stay **disabled** (this profile targets Pakistan and remote roles). You do **not** need a matching `site:` line below for those CLIs to run.

The `site:` query templates in this file are the **WebSearch fallback**: for portals without a CLI, company career pages, or when a CLI fails.

**Language scope:** English only (CLAUDE.md Languages table: Urdu native, English conversational). Write all queries in English. A posting that requires a language not on the table is excluded; a posting requiring a higher English level than "conversational" (for example "fluent English" or "excellent verbal communication") is flagged for the user's judgment, not excluded. See `04-job-evaluation.md`'s Language Gate.

## Search Sites

Primary:
- **linkedin.com/jobs** - filter Pakistan / Rawalpindi / Islamabad / Lahore, plus Remote; also covered by the `linkedin-search` CLI
- **rozee.pk** - Pakistan's large general job board (WebSearch fallback only, no CLI; suggested default, not verified for this profile)
- **freehire-search** CLI - country-agnostic, enabled

Secondary (company career pages via Google):
- Direct Google searches with `site:` filters for software houses and SaaS or product companies in Islamabad/Rawalpindi/Lahore

## Query Categories

Queries are grouped by priority and named by function, with several title variants each. Combine each query with location terms where the site supports it.

### Priority 1: Backend-focused full-stack engineering (Node.js)

Strongest and most desired direction.

```
site:linkedin.com/jobs "Backend Developer" Node.js Rawalpindi OR Islamabad
site:linkedin.com/jobs "Node.js Developer" Pakistan
site:linkedin.com/jobs "Backend Engineer" TypeScript Pakistan
site:linkedin.com/jobs "MERN Stack Developer" Islamabad OR Rawalpindi
site:linkedin.com/jobs "Full Stack Developer" Node.js Islamabad
site:linkedin.com/jobs "NestJS" OR "Node.js" Backend Islamabad OR Rawalpindi
site:rozee.pk "Node.js Developer" Islamabad OR Rawalpindi
site:rozee.pk "MERN Stack Developer" Islamabad OR Rawalpindi
site:rozee.pk "Backend Developer" Islamabad OR Rawalpindi
```

### Priority 2: Practical AI integration (LLM, RAG, agents)

Matches his AI integration experience (LLM inference, agentic workflows); RAG is a listed skill, not a confirmed production claim. Application-level engineering, not ML research.

```
site:linkedin.com/jobs "Applied AI Engineer" Pakistan OR Remote
site:linkedin.com/jobs "LLM Application Engineer" OR "LLM Engineer" Pakistan OR Remote
site:linkedin.com/jobs "RAG" OR "AI Integration Engineer" Node.js OR Python Pakistan
site:linkedin.com/jobs "AI Agent Developer" Pakistan OR Remote
site:rozee.pk "AI Engineer" OR "LLM" Islamabad OR Rawalpindi OR Lahore
```

### Priority 3: Software Engineer, SaaS and enterprise software

Adjacent and general software roles in product and SaaS settings.

```
site:linkedin.com/jobs "Software Engineer" Node.js Islamabad OR Rawalpindi OR Lahore
site:linkedin.com/jobs "SaaS" "Software Engineer" TypeScript Pakistan
site:linkedin.com/jobs "ERP" developer Node.js Pakistan
site:rozee.pk "Software Engineer" Node.js Islamabad OR Lahore
```

### Priority 4: Remote and international remote

Remote roles open to Pakistan-based candidates. Verify each posting allows hiring from Pakistan.

```
site:linkedin.com/jobs "Node.js" "Backend" Remote Pakistan
site:linkedin.com/jobs "TypeScript" "Full Stack" Remote "Pakistan"
site:linkedin.com/jobs "Node.js Developer" "worldwide" OR "anywhere" remote
```

## Location Filter

Verify job location against these tiers:
- **Ideal (PASS):** Rawalpindi and Islamabad onsite or hybrid
- **Acceptable (PASS):** Remote in Pakistan; international remote that supports hiring from Pakistan (flag as unverified if the posting is silent)
- **Borderline (FLAG):** Lahore onsite, depending on salary and opportunity
- **Too far (FAIL):** Other cities requiring relocation; any night-shift or rotating night-hours role

## Language Filter

Working languages and levels are in CLAUDE.md's Languages table (Urdu native, English conversational). Apply `04-job-evaluation.md`'s Language Gate: a posting requiring a language not declared is excluded; a posting asking for a higher English level than conversational is flagged, not excluded (see `job-scraper/SKILL.md`'s Step 3 "Quick Fit Assessment"). Postings simply *written* in a language he does not work in, that don't require it on the job, are fine.

## Exclusions

Skip roles that are primarily sales or customer support, unpaid or unpaid-internship roles, frontend-only roles, and ML research or model-training roles. Senior, lead, or architect titles: evaluate against actual experience (about 2 years) and the posting's required years. Flag any gap, never hide the role and never assume eligibility.

## Date Filter

Only include jobs posted within the last 14 days, or with an application deadline that has not yet passed. If a posting date cannot be determined, include it but flag as "date unknown".

## Adapting Queries

If the user specifies a focus area, select queries from the matching category and also generate 2-3 custom queries for that focus. For example:
- "/scrape [focus_area]" -> relevant category queries + custom focus-specific queries
