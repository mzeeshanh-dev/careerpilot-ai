#!/usr/bin/env python3
"""Search freehire.me from Python when `bun` is not installed.

`freehire-search` is a Bun CLI. On a machine without Bun, /scrape used to lose
its one structured, dated, country-filterable source and fall back to a search
index that returns category pages and stale postings. This script calls the
same documented, unauthenticated public API the CLI calls
(/api/v1/agent/jobs/search, robots.txt allows /api/) and prints the same
contract: `{"meta": {...}, "results": [...]}` with id, title, company,
company_slug, location, date, url, work_mode, regions, countries, skills and
description, plus employment_type, salary and seniority from freehire's
enrichment (a permitted superset).

Same rules as the CLI: GET only, public endpoints only, no credentials, retries
only 429/5xx and only within a small budget, an unreachable API exits 1 with a
JSON error on stderr. Every string is stripped of invisible characters and of
HTML a browser would not render, because posting text is third-party data.
FREEHIRE_API_URL swaps the base URL for a self-hosted instance.

`date` is freehire's posted_at: the date the source ATS gave the posting, not
the date freehire indexed it. It is an aggregator date, not the posting page's
own, so /scrape records it with date_source "aggregator".

`detail` is the same fallback for `freehire-search detail`: one posting by slug
or freehire.me URL, with the full description and, from freehire's own metadata
and the posting text, the structured facts /rank stores (salary, work
arrangement, required years, seniority, Pakistan-hiring eligibility, working
hours, cities). A field the posting does not state is null, never guessed.
Every request is checked against the host's robots.txt first (tools/
robots_check.py); a refusal or an unconfirmable robots.txt stops the call.

Failures carry a code on stderr: NOT_FOUND (a 404: a broken link, not proof the
job closed), UNREACHABLE, RATE_LIMITED, API_ERROR, BAD_RESPONSE, BAD_ID,
ROBOTS_BLOCKED. A posting freehire marks closed reports `closed_at`.

Usage:
  python3 tools/freehire_fallback.py search -q "node.js" --country PK --jobage 14 --limit 20
  python3 tools/freehire_fallback.py detail <slug|https://freehire.me/jobs/slug>
"""

import argparse
import html as htmllib
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import job_facts  # noqa: E402

DEFAULT_BASE_URL = "https://freehire.me"
DETAIL_PATH = "/api/v1/jobs/"
SEARCH_PATH = "/api/v1/agent/jobs/search"
LEAN_SEARCH_PATH = "/api/v1/jobs/search"
USER_AGENT = "ai-job-search-dev/ai-job-search/1.0 (freehire-search; python fallback)"
RETRY_BUDGET_SECONDS = 30
MAX_RETRIES = 6
TIMEOUT_SECONDS = 20
DESCRIPTION_FORMATS = ("markdown", "text", "html")
REMOTE_MODES = ("remote", "hybrid", "onsite")
REGION_VALUES = ("global", "north_america", "latam", "eu", "uk", "mena", "africa", "apac", "cis", "none")

# C0/C1 controls except tab/newline/CR, soft hyphen, bidi marks and isolates,
# zero-width characters, BOM, variation selectors, Unicode tag characters.
_INVISIBLE = re.compile(
    "[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f­؜᠎​-‏"
    "‪-‮⁠-⁯︀-️﻿\U000e0000-\U000e007f\U000e0100-\U000e01ef]"
)


class FreehireError(Exception):  # noqa: D101
    def __init__(self, message: str, code: str = "SEARCH_FAILED"):
        super().__init__(message)
        self.code = code


def base_url() -> str:
    raw = (os.environ.get("FREEHIRE_API_URL") or "").strip()
    return (raw or DEFAULT_BASE_URL).rstrip("/")


def strip_invisible(value):
    if isinstance(value, str):
        return _INVISIBLE.sub("", value)
    if isinstance(value, list):
        return [strip_invisible(v) for v in value]
    if isinstance(value, dict):
        return {k: strip_invisible(v) for k, v in value.items()}
    return value


def visible_html(markup: str) -> str:
    """Drop comments, script/style/template blocks and elements marked hidden."""
    src = re.sub(r"<!--.*?(?:-->|$)", "", markup, flags=re.S)
    src = re.sub(r"<(script|style|template)\b[^>]*>.*?(?:</\1\s*>|$)", "", src, flags=re.S | re.I)
    hidden = re.compile(
        r"<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*(?:\shidden\b|style\s*=\s*[\"'][^\"']*"
        r"(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all))[^>]*>.*?</\1\s*>",
        re.S | re.I,
    )
    return hidden.sub("", src)


def contract_date(value) -> str | None:
    m = re.match(r"^(\d{4}-\d{2}-\d{2})", value or "")
    return m.group(1) if m else None


def format_salary(enrichment: dict) -> str | None:
    low, high = enrichment.get("salary_min"), enrichment.get("salary_max")
    if low is None and high is None:
        return None
    currency = f"{enrichment['salary_currency']} " if enrichment.get("salary_currency") else ""
    period = f"/{enrichment['salary_period']}" if enrichment.get("salary_period") else ""
    if low is not None and high is not None:
        return f"{currency}{low}–{high}{period}"
    return f"{currency}{low if low is not None else high}{period}"


def to_result(job: dict) -> dict:
    """Reshape one API job into the portal-skill contract. Missing values are None."""
    enrichment = job.get("enrichment") or {}
    title = htmllib.unescape(job.get("title") or "").strip() or "(untitled)"
    description = job.get("description")
    slug = job.get("public_slug")
    # Jobs freehire indexed from another board carry an empty `url`. Fall back to
    # freehire's own posting page so the entry still has a fetchable URL, and say so.
    own_url = f"{base_url()}/jobs/{slug}" if slug else None
    return strip_invisible({
        "id": slug,
        "title": title,
        "company": job.get("company") or None,
        "company_slug": job.get("company_slug") or None,
        "location": job.get("location") or None,
        "date": contract_date(job.get("posted_at")),
        "url": job.get("url") or own_url,
        "url_origin": "source" if job.get("url") else "freehire",
        "source_board": job.get("source") or None,
        "closed_at": job.get("closed_at") or None,
        "last_seen_at": job.get("last_seen_at") or None,
        "work_mode": job.get("work_mode") or None,
        "regions": job.get("regions") or [],
        "countries": job.get("countries") or [],
        "skills": job.get("skills") or [],
        "description": visible_html(description) if description else None,
        "employment_type": enrichment.get("employment_type") or None,
        "seniority": enrichment.get("seniority") or None,
        "salary": format_salary(enrichment),
    })


def build_query(args) -> list[tuple[str, str]]:
    params: list[tuple[str, str]] = []
    if args.query:
        params.append(("q", args.query))
    params.append(("limit", str(args.limit)))
    params.append(("offset", str((args.page - 1) * args.limit)))
    if not args.no_description:
        params.append(("description_format", args.description_format))
    if 0 < args.jobage < 9999:
        params.append(("posted_within_days", str(args.jobage)))
    if args.remote:
        params.append(("work_mode", args.remote))
    for param, values in (("regions", args.region), ("countries", args.country), ("cities", args.city),
                          ("seniority", args.seniority), ("category", args.category), ("skills", args.skill)):
        for value in values:
            params.append((param, value))
    return params


def api_get(path: str, params: list[tuple[str, str]], *, opener=urllib.request.urlopen, sleep=time.sleep,
            allow_404: bool = False, robots=None):
    """GET one JSON envelope. `robots` is called with the URL first and raises
    FreehireError(ROBOTS_BLOCKED) to stop the request; None means the default
    check against the host's robots.txt. A 404 returns None only when allowed."""
    url = f"{base_url()}{path}" + (f"?{urllib.parse.urlencode(params)}" if params else "")
    (robots or check_robots)(url)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    delay, waited = 0.5, 0.0
    for attempt in range(MAX_RETRIES + 1):
        try:
            with opener(request, timeout=TIMEOUT_SECONDS) as response:
                body = response.read()
            break
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                if allow_404:
                    return None
                raise FreehireError(
                    f"{path} not found: this freehire instance predates the search endpoint; "
                    "unset FREEHIRE_API_URL to use the hosted API", "ENDPOINT_NOT_FOUND") from exc
            if exc.code == 429 or exc.code >= 500:
                if attempt == MAX_RETRIES:
                    raise FreehireError(f"freehire API request failed: {exc.code}",
                                        "RATE_LIMITED" if exc.code == 429 else "API_ERROR") from exc
                wait = delay + random.random() * 0.5
                retry_after = exc.headers.get("Retry-After") if exc.headers else None
                if retry_after and retry_after.strip().isdigit():
                    wait = max(wait, int(retry_after.strip()))
                if waited + wait > RETRY_BUDGET_SECONDS:
                    raise FreehireError(
                        f"freehire API request failed: {exc.code}; asked to retry past the "
                        f"{RETRY_BUDGET_SECONDS}s retry budget",
                        "RATE_LIMITED" if exc.code == 429 else "API_ERROR") from exc
                sleep(wait)
                waited += wait
                delay = min(delay * 2, 8)
                continue
            raise FreehireError(f"freehire API request failed: {exc.code}", "API_ERROR") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise FreehireError(f"could not reach the freehire API at {base_url()} ({exc})", "UNREACHABLE") from exc
    try:
        envelope = json.loads(body)
    except ValueError as exc:
        raise FreehireError("freehire API returned an unparseable response body", "BAD_RESPONSE") from exc
    if not isinstance(envelope, dict):
        raise FreehireError("freehire API returned an unexpected response shape", "BAD_RESPONSE")
    return envelope


_ROBOTS_CHECKED: dict = {}


def check_robots(url: str) -> None:
    """Refuse the request unless robots.txt allows it (tools/robots_check.py).
    The verdict is cached per URL for the life of the process."""
    if url in _ROBOTS_CHECKED:
        return
    from robots_check import gate
    try:
        code, message = gate(url)
    except Exception as exc:  # curl missing, a hung host: unconfirmed means no
        raise FreehireError(f"could not confirm robots.txt ({type(exc).__name__})", "ROBOTS_BLOCKED") from exc
    if code != 0:
        raise FreehireError(message, "ROBOTS_BLOCKED")
    _ROBOTS_CHECKED[url] = True


def normalize_slug(value: str):
    """A freehire public slug from a bare slug or a freehire /jobs/<slug> URL;
    None for anything else, so a Greenhouse apply link is never mistaken for a slug."""
    text = (value or "").strip()
    if not text:
        return None
    if re.match(r"^https?://", text, re.I) or re.match(r"^[a-z0-9.-]+\.[a-z]{2,}(/|$)", text, re.I):
        parts = urllib.parse.urlsplit(text if "://" in text else "https://" + text)
        host = (parts.hostname or "").lower()
        own = (urllib.parse.urlsplit(base_url()).hostname or "").lower()
        if not (host == "freehire.me" or host.endswith(".freehire.me") or (own and (host == own or host.endswith("." + own)))):
            return None
        m = re.match(r"^/jobs/([a-z0-9][a-z0-9-]*)/?$", parts.path, re.I)
        return m.group(1) if m else None
    return text if re.match(r"^[a-z0-9][a-z0-9-]*$", text, re.I) else None


def clean_html(markup) -> str | None:
    """A description as readable text: unrendered markup dropped, block tags to
    newlines, entities decoded. None for empty input; nothing is invented."""
    if not markup:
        return None
    text = visible_html(markup)
    text = re.sub(r"(?i)<\s*br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</(p|li|ul|ol|div|h\d)>", "\n", text)
    text = htmllib.unescape(re.sub(r"<[^>]+>", " ", text))
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return strip_invisible(text) or None


def to_detail(job: dict) -> dict:
    """The detail contract: the search result fields plus the cleaned
    description, freehire's enrichment, the lifecycle fields and the structured
    facts with their evidence. Missing values are null."""
    enrichment = job.get("enrichment") or {}
    result = to_result({**job, "description": None})
    description = clean_html(job.get("description"))
    meta = {
        "work_mode": job.get("work_mode"), "employment_type": enrichment.get("employment_type"),
        "seniority": enrichment.get("seniority"), "cities": job.get("cities"), "countries": job.get("countries"),
        "salary_min": enrichment.get("salary_min"), "salary_max": enrichment.get("salary_max"),
        "salary_currency": enrichment.get("salary_currency"), "salary_period": enrichment.get("salary_period"),
    }
    facts, facts_evidence = job_facts.extract_facts(description or "", meta, result["title"])
    result.update({
        "description": description,
        "cities": job.get("cities") or [],
        "category": enrichment.get("category") or None,
        "facts": facts,
        "facts_evidence": facts_evidence,
        # Do the board's company fields, the slug and the posting text agree on
        # the employer? A disagreement is reported for /rank to record; this
        # never decides who the employer is.
        "identity": job_facts.company_identity(job, description),
        "detail_complete": bool(description),
    })
    return strip_invisible(result)


def run_detail(slug_or_url: str, *, opener=urllib.request.urlopen, sleep=time.sleep, robots=None) -> dict:
    slug = normalize_slug(slug_or_url)
    if not slug:
        raise FreehireError(f"could not parse a freehire slug from {slug_or_url!r}", "BAD_ID")
    envelope = api_get(DETAIL_PATH + urllib.parse.quote(slug), [], opener=opener, sleep=sleep,
                       allow_404=True, robots=robots)
    if envelope is None:
        raise FreehireError("job not found (a 404 is a broken link, not proof the posting closed)", "NOT_FOUND")
    job = envelope.get("data")
    if not isinstance(job, dict):
        raise FreehireError("freehire API returned no job object", "BAD_RESPONSE")
    return to_detail(job)


def run_search(args, *, opener=urllib.request.urlopen, sleep=time.sleep, robots=None) -> dict:
    path = LEAN_SEARCH_PATH if args.no_description else SEARCH_PATH
    envelope = api_get(path, build_query(args), opener=opener, sleep=sleep, robots=robots)
    jobs = envelope.get("data") or []
    results = [to_result(j) for j in jobs if isinstance(j, dict)]
    if args.no_description:
        for row in results:
            row["description"] = None
    total = (envelope.get("meta") or {}).get("total", len(results))
    return {"meta": {"count": len(results), "page": args.page, "total": total, "runtime": "python-fallback"},
            "results": results}


def _csv(value: str) -> list[str]:
    return [v.strip() for v in value.split(",") if v.strip()]


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    d = sub.add_parser("detail", help="one posting by slug or freehire.me URL")
    d.add_argument("id", help="a freehire slug or https://freehire.me/jobs/<slug>")
    s = sub.add_parser("search", help="search freehire postings")
    s.add_argument("-q", "--query")
    s.add_argument("--jobage", type=int, default=0, help="posted within N days")
    s.add_argument("--page", type=int, default=1)
    s.add_argument("-n", "--limit", type=int, default=25)
    s.add_argument("--country", type=_csv, default=[], help="ISO-3166 alpha-2, comma separated, e.g. PK")
    s.add_argument("--region", type=_csv, default=[])
    s.add_argument("--city", type=_csv, default=[])
    s.add_argument("--seniority", type=_csv, default=[])
    s.add_argument("--category", type=_csv, default=[])
    s.add_argument("--skill", type=_csv, default=[])
    s.add_argument("--remote", choices=REMOTE_MODES)
    s.add_argument("--description-format", choices=DESCRIPTION_FORMATS, default="markdown")
    s.add_argument("--no-description", action="store_true")
    args = parser.parse_args(argv)
    if args.command == "search" and (args.limit < 1 or args.page < 1 or args.jobage < 0):
        parser.error("--limit and --page must be at least 1 and --jobage cannot be negative")
    return args


def main(argv=None) -> int:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure:
            reconfigure(encoding="utf-8")
    args = parse_args(argv)
    try:
        output = run_detail(args.id) if args.command == "detail" else run_search(args)
    except FreehireError as exc:
        print(json.dumps({"error": str(exc), "code": exc.code}), file=sys.stderr)
        return 1
    print(json.dumps(output, ensure_ascii=False, indent=2))
    if args.command == "detail":
        return 0
    unknown = sorted({r.strip().lower() for r in args.region} - set(REGION_VALUES))
    if unknown:
        print(json.dumps({"warning": f"--region {', '.join(unknown)} is not a region value: regions are "
                                     f"{', '.join(REGION_VALUES)}. A country belongs in --country.",
                          "code": "REGION_VALUE_UNKNOWN"}), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
