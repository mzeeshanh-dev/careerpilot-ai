#!/usr/bin/env python3
"""Verify one job posting and say what the evidence supports, no more.

/scrape used to trust whatever a search result claimed: a search index returns
category pages, profile posts, and postings that closed months ago, and a 403
or a robots.txt refusal looked the same as a dead job. This tool separates the
four things the workflow must never blur:

  verified      the page loaded, it is a posting, and nothing says it is closed
  unverified    the page loaded (or was never fetched) but is not proof of an
                open posting: a listing page, no structured posting data
  inaccessible  the page could not be read: robots.txt disallowed it, a 403/429/
                5xx/bot challenge, a timeout, or a 404/410 whose cause is unknown.
                Never stored as dead: the posting may be fine and the fetch wrong
  closed        the page itself says so (a "no longer accepting applications"
                banner) or its own validThrough date has passed

and the three sources a date can come from, which are not equally trustworthy:

  posting       the posting page's own datePosted (JSON-LD or meta tags)
  aggregator    an aggregator's posted_at (FreeHire reports the source ATS date)
  search_result a search engine's snippet date: never trusted as a posting date,
                because a result that appeared recently says nothing about when
                the employer published it

Fetching reuses tools/fetch_page.py unchanged, so robots.txt is enforced and no
flag skips it. This module never writes inside the repo and sends only GETs.

Usage:
  python3 tools/job_verify.py check <url> [--search-date D] [--aggregator-date D]
                                          [--window-days N] [--today YYYY-MM-DD]
  python3 tools/job_verify.py classify-url <url>
  python3 tools/job_verify.py dedupe --results jobs.json
"""

import argparse
import html as htmllib
import json
import re
import subprocess
import sys
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

WINDOW_DAYS = 14
VERIFICATION_VALUES = ("verified", "unverified", "inaccessible", "closed")
# What the verification actually looked at. Only an ATS page is controlled by
# the employer; a job board or aggregator page shows what that board holds.
EVIDENCE_VALUES = ("ats_page", "employer_page", "aggregator_page", "unclassified_page")
EMPLOYER_EVIDENCE = ("ats_page", "employer_page")
ATS_HOSTS = ("lever.co", "greenhouse.io", "workable.com", "ashbyhq.com", "smartrecruiters.com",
             "recruitee.com", "bamboohr.com", "teamtailor.com", "myworkdayjobs.com", "jobs.personio.de")
AGGREGATOR_HOSTS = ("freehire.me", "linkedin.com", "indeed.com", "rozee.pk", "bayt.com", "builtin.com",
                    "glassdoor.com", "whatjobs.com", "jooble.org", "adzuna.com", "naukri.com",
                    "monster.com", "ziprecruiter.com", "remoteok.com", "weworkremotely.com", "wellfound.com")
DATE_SOURCES = ("posting", "aggregator", "search_result")

TRACKING_PARAMS = {
    "gclid", "fbclid", "msclkid", "ref", "referrer", "refid", "trk", "trackingid",
    "src", "source", "mc_cid", "mc_eid", "lipi", "midtoken", "midsig", "trkemail",
    "eid", "ebp", "share", "sharedid", "from",
}


def _is_tracking(key: str) -> bool:
    key = key.lower()
    return key.startswith("utm_") or key in TRACKING_PARAMS


def _norm(text) -> str:
    """Same identity folding /scrape's history uses (rank_state.norm)."""
    from rank_state import norm
    return norm(text)


# --------------------------------------------------------------------------
# URLs
# --------------------------------------------------------------------------

def canonical_url(url: str) -> str:
    """One spelling per posting: https, no www, no fragment, no tracking
    parameters, sorted query, no trailing slash. Everything else is kept,
    because job ids often live in the query (`?jk=...`, `?gh_jid=...`)."""
    parts = urlsplit((url or "").strip())
    host = (parts.hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    try:
        port = parts.port
    except ValueError:
        port = None
    netloc = host + (f":{port}" if port and port not in (80, 443) else "")
    query = sorted(
        (k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if not _is_tracking(k)
    )
    path = re.sub(r"/{2,}", "/", parts.path).rstrip("/")
    scheme = "https" if parts.scheme.lower() in ("http", "https") else parts.scheme.lower()
    return urlunsplit((scheme, netloc, path, urlencode(query), ""))


_SEARCH_QUERY_KEYS = {"q", "query", "keywords", "keyword", "search", "searchtext", "k"}
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"


def evidence_kind(url: str) -> str:
    """Which kind of page a URL is: 'ats_page' (an employer's applicant-tracking
    page), 'aggregator_page' (a job board or aggregator) or 'unclassified_page'
    (any other host, which is not claimed to be the employer's)."""
    host = (urlsplit((url or "").strip()).hostname or "").lower()
    for domain in ATS_HOSTS:
        if host == domain or host.endswith("." + domain):
            return "ats_page"
    for domain in AGGREGATOR_HOSTS:
        if host == domain or host.endswith("." + domain):
            return "aggregator_page"
    return "unclassified_page"


def classify_url(url: str) -> tuple[str, str]:
    """('posting' | 'listing' | 'unknown' | 'invalid', reason).

    'listing' covers category pages, search pages and profile posts: a page that
    can be fetched fine and still is not a job. 'unknown' means the host is not
    one this tool knows, so only fetching can tell."""
    parts = urlsplit((url or "").strip())
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        return "invalid", "not_an_http_url"
    host = parts.hostname.lower()
    if host.startswith("www."):
        host = host[4:]
    path = parts.path.rstrip("/")
    low = path.lower()
    query = {k.lower() for k, _ in parse_qsl(parts.query)}

    def ends(domain: str) -> bool:
        return host == domain or host.endswith("." + domain)

    if ends("linkedin.com"):
        if re.search(r"^/jobs/view/", low):
            return "posting", "linkedin_job_view"
        if "/in/" in low or "/pub/" in low or "/posts/" in low or "/company/" in low:
            return "listing", "profile_or_company_page"
        return "listing", "linkedin_search_or_collection"
    if ends("indeed.com"):
        if low.endswith("/viewjob") or "jk" in query or low.startswith("/rc/clk"):
            return "posting", "indeed_job_view"
        return "listing", "indeed_search_or_category"
    if ends("rozee.pk"):
        if re.search(r"-jobs-\d+$", low):
            return "posting", "rozee_job_page"
        return "listing", "rozee_search_or_category"
    if ends("builtin.com"):
        if re.search(r"^/job/[^/]+/\d+$", low):
            return "posting", "builtin_job_page"
        return "listing", "builtin_category"
    if ends("bayt.com"):
        if re.search(r"/jobs/.+-\d+$", low):
            return "posting", "bayt_job_page"
        return "listing", "bayt_search_or_category"
    if host == "jobs.lever.co":
        if re.search(rf"^/[^/]+/{_UUID}(/apply)?$", low):
            return "posting", "lever_posting"
        return "listing", "lever_company_board"
    if host in ("apply.workable.com", "jobs.workable.com"):
        if re.search(r"/(j|view)/[0-9a-z]+$", low) or re.search(r"/jobs/view/[0-9a-z]+(\.md)?$", low) \
                or re.search(rf"/jobs/{_UUID}(\.md)?$", low):
            return "posting", "workable_posting"
        return "listing", "workable_company_board"
    if ends("greenhouse.io"):
        if re.search(r"/jobs/\d+$", low):
            return "posting", "greenhouse_posting"
        return "listing", "greenhouse_board"
    if host == "jobs.ashbyhq.com":
        if re.search(rf"^/[^/]+/{_UUID}(/application)?$", low):
            return "posting", "ashby_posting"
        return "listing", "ashby_board"
    if ends("freehire.me"):
        if re.search(r"^/jobs/[^/]+$", low) and low != "/jobs/search":
            return "posting", "freehire_posting"
        return "listing", "freehire_search_or_facets"

    # Unknown host: only structural signs of a listing are decisive.
    if _SEARCH_QUERY_KEYS & query:
        return "listing", "search_query_string"
    segments = [s for s in low.split("/") if s]
    if any(s in ("search", "browsejobs", "category", "categories") for s in segments) \
            or any(re.match(r"^q-.*-jobs(\.html)?$", s) for s in segments):
        return "listing", "search_or_category_path"
    if parts.fragment and not re.search(r"\d", low):
        # `.../jobs/ciso/#acme`: fetches fine and returns unrelated titles.
        return "listing", "listing_page_with_fragment"
    if segments and segments[-1] in ("jobs", "careers", "openings", "vacancies"):
        return "listing", "careers_index"
    return "unknown", "unrecognized_host_or_path"


# --------------------------------------------------------------------------
# Dates
# --------------------------------------------------------------------------

_DATE_FORMATS = ("%Y-%m-%d", "%Y/%m/%d", "%b %d, %Y", "%B %d, %Y", "%d %b %Y", "%d %B %Y", "%b %d %Y", "%B %d %Y")


def parse_date(value) -> str | None:
    """An absolute date as YYYY-MM-DD, or None. Numeric day-first/month-first
    forms (10/11/2026) are refused: guessing the order would invent a date."""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    iso = re.match(r"^(\d{4}-\d{2}-\d{2})(?:[T ]|$)", text)
    candidates = [iso.group(1)] if iso else [re.sub(r"\s+", " ", text.replace("Sept", "Sep"))]
    for candidate in candidates:
        for fmt in _DATE_FORMATS:
            try:
                return datetime.strptime(candidate, fmt).date().isoformat()
            except ValueError:
                continue
    return None


def resolve_dates(page_date=None, aggregator_date=None, search_date=None) -> dict:
    """Pick the best-evidenced date and say where it came from.

    A search-only date is NOT promoted to posted_date: it is kept as
    search_result_date so nothing downstream treats it as when the employer
    published."""
    for value, source in ((page_date, "posting"), (aggregator_date, "aggregator")):
        parsed = parse_date(value)
        if parsed:
            return {"posted_date": parsed, "date_source": source, "date_trusted": True}
    parsed = parse_date(search_date)
    if parsed:
        return {"posted_date": None, "date_source": "search_result", "date_trusted": False,
                "search_result_date": parsed}
    return {"posted_date": None, "date_source": None, "date_trusted": False}


def in_window(posted_date, today: date, window_days: int = WINDOW_DAYS) -> bool | None:
    """True/False for a known date, None when unknown. A date in the future is
    treated as unknown: it is wrong or a scheduled post, not evidence of freshness."""
    parsed = parse_date(posted_date)
    if not parsed:
        return None
    age = (today - date.fromisoformat(parsed)).days
    if age < -1:
        return None
    return age <= window_days


# --------------------------------------------------------------------------
# Page parsing
# --------------------------------------------------------------------------

_LD_RE = re.compile(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', re.I | re.S)
_TAG_RE = re.compile(r"(?s)<[^>]+>")


def _text(markup: str) -> str:
    markup = re.sub(r"(?is)<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", markup or "")
    markup = re.sub(r"(?s)<!--.*?-->", " ", markup)
    return re.sub(r"\s+", " ", htmllib.unescape(_TAG_RE.sub(" ", markup))).strip()


def _walk(node):
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from _walk(value)
    elif isinstance(node, list):
        for item in node:
            yield from _walk(item)


def _is_type(node: dict, name: str) -> bool:
    kind = node.get("@type")
    kinds = kind if isinstance(kind, list) else [kind]
    return name in [str(k) for k in kinds]


def _name(value) -> str | None:
    if isinstance(value, dict):
        value = value.get("name")
    if isinstance(value, list):
        names = [n for n in (_name(v) for v in value) if n]
        return ", ".join(names) or None
    text = str(value).strip() if value not in (None, "") else ""
    return text or None


def _location(posting: dict) -> tuple[str | None, bool, list[str]]:
    places = posting.get("jobLocation")
    places = places if isinstance(places, list) else [places] if places else []
    labels = []
    for place in places:
        address = place.get("address") if isinstance(place, dict) else None
        if isinstance(address, dict):
            bits = [_name(address.get(k)) for k in ("addressLocality", "addressRegion", "addressCountry")]
            label = ", ".join(b for b in bits if b)
        else:
            label = _name(address) or _name(place)
        if label:
            labels.append(label)
    remote = str(posting.get("jobLocationType", "")).upper() == "TELECOMMUTE"
    reqs = posting.get("applicantLocationRequirements")
    reqs = reqs if isinstance(reqs, list) else [reqs] if reqs else []
    eligible = [n for n in (_name(r) for r in reqs) if n]
    return ("; ".join(labels) or None), remote, eligible


def _salary(posting: dict) -> str | None:
    base = posting.get("baseSalary")
    if not isinstance(base, dict):
        return None
    currency = base.get("currency")
    value = base.get("value")
    unit = None
    if isinstance(value, dict):
        unit = value.get("unitText")
        low, high, single = value.get("minValue"), value.get("maxValue"), value.get("value")
    else:
        low = high = None
        single = value
    if low is not None and high is not None:
        amount = f"{low}-{high}"
    elif single is not None:
        amount = str(single)
    else:
        return None
    return " ".join(p for p in (str(currency) if currency else None, amount) if p) + (f"/{unit}" if unit else "")


def _experience(posting: dict, description: str) -> tuple[str | None, str | None]:
    reqs = posting.get("experienceRequirements")
    stated = None
    if isinstance(reqs, dict) and reqs.get("monthsOfExperience") is not None:
        stated = f"{reqs['monthsOfExperience']} months"
    elif isinstance(reqs, str) and reqs.strip():
        stated = reqs.strip()
    hint = re.search(r"(\d+)\s*\+?\s*(?:(?:to|-|–)\s*(\d+)\s*)?(?:years?|yrs?)\b", description, re.I)
    return stated, (hint.group(0).strip() if hint else None)


CLOSED_PATTERNS = (
    r"no longer accepting applications",
    r"this (?:job|position|posting|vacancy|role|opportunity) (?:is|has been|was) (?:no longer (?:available|open|active)|closed|filled|expired|removed)",
    r"this (?:job|position|posting|vacancy) has expired",
    r"(?:job|position|posting|vacancy) (?:is )?(?:now )?closed",
    r"applications? (?:for this (?:job|position|role) )?(?:are|is|have been) closed",
    r"this job (?:post|ad|listing) (?:is|has been) (?:expired|closed|removed)",
    r"position has been filled",
    r"(?:the )?deadline (?:for this (?:job|position)? ?)?has passed",
)
CHALLENGE_PATTERNS = (
    r"attention required!? \| cloudflare",
    r"sorry, you have been blocked",
    r"just a moment\.\.\.",
    r"verify (?:that )?you are (?:a )?human",
    r"enable javascript and cookies to continue",
    r"\bcaptcha\b",
    r"access denied",
    r"unusual traffic",
)


def _first_match(patterns, text: str) -> str | None:
    for pattern in patterns:
        m = re.search(pattern, text, re.I)
        if m:
            return m.group(0)
    return None


def extract_job_fields(markup: str) -> dict:
    """Everything the page itself states. Missing means 'the page did not say',
    never a guess. has_job_posting is True only for schema.org JobPosting data."""
    fields = {
        "has_job_posting": False, "title": None, "company": None, "location": None,
        "remote": None, "eligible_locations": [], "employment_type": None,
        "posted_date": None, "valid_through": None, "description": None,
        "skills": None, "experience_requirements": None, "experience_hint": None,
        "salary": None, "apply_url": None, "closed_marker": None, "bot_challenge": None,
    }
    markup = markup or ""
    posting = None
    for raw in _LD_RE.findall(markup):
        for candidate in (raw, htmllib.unescape(raw)):
            try:
                data = json.loads(candidate.strip())
            except (json.JSONDecodeError, ValueError):
                continue
            posting = next((n for n in _walk(data) if _is_type(n, "JobPosting")), None)
            break
        if posting:
            break

    plain = _text(markup)
    fields["closed_marker"] = _first_match(CLOSED_PATTERNS, plain)
    fields["bot_challenge"] = _first_match(CHALLENGE_PATTERNS, plain[:3000])

    if posting:
        fields["has_job_posting"] = True
        description = _text(posting.get("description") or "")
        fields["title"] = _name(posting.get("title"))
        fields["company"] = _name(posting.get("hiringOrganization"))
        fields["location"], fields["remote"], fields["eligible_locations"] = _location(posting)
        fields["employment_type"] = _name(posting.get("employmentType"))
        fields["posted_date"] = parse_date(posting.get("datePosted"))
        fields["valid_through"] = parse_date(posting.get("validThrough"))
        fields["description"] = description[:2000] or None
        skills = posting.get("skills")
        fields["skills"] = ", ".join(skills) if isinstance(skills, list) else _name(skills)
        fields["experience_requirements"], fields["experience_hint"] = _experience(posting, description)
        fields["salary"] = _salary(posting)
        apply_url = posting.get("url")
        fields["apply_url"] = apply_url if isinstance(apply_url, str) and apply_url.startswith("http") else None
    else:
        title = re.search(r'(?is)<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']*)', markup) \
            or re.search(r"(?is)<title[^>]*>(.*?)</title>", markup)
        fields["title"] = htmllib.unescape(title.group(1)).strip() if title else None
        published = (
            re.search(r'(?is)<meta[^>]+property=["\']article:published_time["\'][^>]+content=["\']([^"\']*)', markup)
            or re.search(r'(?is)itemprop=["\']datePosted["\'][^>]*(?:content|datetime)=["\']([^"\']*)', markup)
        )
        fields["posted_date"] = parse_date(published.group(1)) if published else None
    return fields


# --------------------------------------------------------------------------
# Classification
# --------------------------------------------------------------------------

def classify_status(code, fields: dict | None, *, today: date, robots_refused: bool = False,
                    fetch_error: str | None = None, window_days: int = WINDOW_DAYS) -> dict:
    """Map fetch evidence onto verified / unverified / inaccessible / closed.

    The asymmetry is deliberate. 'closed' needs the page's own say-so. An HTTP
    failure, a robots refusal or a bot challenge only proves we could not read
    the page, so it is 'inaccessible' and the posting stays eligible for a
    later retry or a manual look."""
    fields = fields or {}
    out = {"retryable": False, "suspected_removed": False}
    if robots_refused:
        return {**out, "verification": "inaccessible", "reason": "robots_disallowed"}
    if fetch_error:
        return {**out, "verification": "inaccessible", "reason": "transport_error", "retryable": True}
    if not isinstance(code, int):
        return {**out, "verification": "inaccessible", "reason": "no_http_status", "retryable": True}

    challenge = fields.get("bot_challenge")
    if code in (401, 403, 407, 408, 429, 451) or code >= 500 or (challenge and code != 200):
        reason = "bot_challenge" if challenge else f"http_{code}"
        return {**out, "verification": "inaccessible", "reason": reason, "retryable": code != 451}
    if code in (404, 410):
        if fields.get("closed_marker"):
            return {**out, "verification": "closed", "reason": "closed_marker_on_page"}
        return {**out, "verification": "inaccessible", "reason": f"http_{code}",
                "suspected_removed": True, "retryable": True}
    if 300 <= code < 400:
        return {**out, "verification": "inaccessible", "reason": f"unresolved_redirect_{code}", "retryable": True}
    if not 200 <= code < 300:
        return {**out, "verification": "inaccessible", "reason": f"http_{code}", "retryable": True}

    if challenge:
        return {**out, "verification": "inaccessible", "reason": "bot_challenge", "retryable": True}
    if fields.get("closed_marker"):
        return {**out, "verification": "closed", "reason": "closed_marker_on_page"}
    through = parse_date(fields.get("valid_through"))
    if through and date.fromisoformat(through) < today:
        return {**out, "verification": "closed", "reason": "valid_through_passed"}
    if fields.get("has_job_posting"):
        return {**out, "verification": "verified", "reason": "job_posting_data_present"}
    return {**out, "verification": "unverified", "reason": "no_structured_posting_data"}


# --------------------------------------------------------------------------
# Fetching (reuses tools/fetch_page.py: robots.txt is enforced there)
# --------------------------------------------------------------------------

def fetch_with_helper(url: str, timeout: int = 90) -> dict:
    """Run fetch_page.py and return {code, body, error, robots_refused}."""
    from page_decode import decode_page
    with tempfile.TemporaryDirectory(prefix="job_verify_") as tmp:
        out = Path(tmp) / "page.html"
        try:
            proc = subprocess.run(
                [sys.executable, str(HERE / "fetch_page.py"), url, "--out", str(out)],
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
            )
        except subprocess.TimeoutExpired:
            return {"code": None, "body": "", "error": "fetch timed out", "robots_refused": False}
        if proc.returncode == 1:
            return {"code": None, "body": "", "error": None, "robots_refused": True}
        status = re.search(r"HTTP (\d{3}) size=", proc.stdout)
        if proc.returncode != 0 or not status:
            return {"code": None, "body": "", "error": (proc.stderr.strip() or "fetch failed")[:200],
                    "robots_refused": False}
        body = decode_page(out.read_bytes()) if out.exists() else ""
        return {"code": int(status.group(1)), "body": body, "error": None, "robots_refused": False}


def verify_url(url: str, *, today: date | None = None, window_days: int = WINDOW_DAYS,
               search_date=None, aggregator_date=None, fetcher=fetch_with_helper) -> dict:
    """Classify one posting URL. `fetcher` is injectable so tests never touch the network."""
    today = today or date.today()
    kind, kind_reason = classify_url(url)
    base = {"url": url, "canonical_url": canonical_url(url) if kind != "invalid" else None,
            "url_kind": kind, "url_kind_reason": kind_reason, "http_status": None}
    if kind in ("invalid", "listing"):
        dates = resolve_dates(None, aggregator_date, search_date)
        reason = "invalid_url" if kind == "invalid" else "listing_page_not_a_posting"
        return {**base, "verification": "unverified", "reason": reason, "retryable": False,
                "suspected_removed": False, "fields": {}, **dates,
                "in_window": in_window(dates["posted_date"], today, window_days)}

    fetched = fetcher(url)
    fields = extract_job_fields(fetched.get("body") or "") if fetched.get("code") else {}
    verdict = classify_status(fetched.get("code"), fields, today=today,
                              robots_refused=bool(fetched.get("robots_refused")),
                              fetch_error=fetched.get("error"), window_days=window_days)
    page_date = fields.get("posted_date")
    base["evidence"] = evidence_kind(url)
    if kind_reason == "freehire_posting":
        # freehire derives validThrough from its own index window, so it is not
        # the employer's deadline and must not close or open a posting.
        fields = {**fields, "valid_through": None}
        verdict = classify_status(fetched.get("code"), fields, today=today,
                                  robots_refused=bool(fetched.get("robots_refused")),
                                  fetch_error=fetched.get("error"), window_days=window_days)
    if kind_reason == "freehire_posting" and page_date:
        # freehire.me's structured data is its copy of an upstream date, not the
        # employer's own page: label it as an aggregator date.
        aggregator_date, page_date = page_date, None
    dates = resolve_dates(page_date, aggregator_date, search_date)
    return {**base, **verdict, "http_status": fetched.get("code"), "fields": fields, **dates,
            "in_window": in_window(dates["posted_date"], today, window_days)}


# --------------------------------------------------------------------------
# Cross-source duplicates
# --------------------------------------------------------------------------

_RANK = {"verified": 3, "unverified": 2, "inaccessible": 1, "closed": 0}


def dedupe(jobs: list[dict]) -> list[dict]:
    """Merge the same posting seen on several sources.

    Two jobs are the same when they share a canonical URL OR the same
    normalized company + title. The best-evidenced copy survives and carries
    `also_listed_on` (the other canonical URLs), so a Rozee row and an ATS row
    for one vacancy are one line in the results."""
    parent: list[int] = []

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    owners: dict[tuple, int] = {}
    for index, job in enumerate(jobs):
        parent.append(index)
        keys = []
        url = job.get("url")
        if isinstance(url, str) and url.strip():
            keys.append(("url", canonical_url(url)))
        company, title = _norm(job.get("company")), _norm(job.get("title"))
        if company and title:
            keys.append(("pair", company, title))
        for key in keys:
            if key in owners:
                parent[find(index)] = find(owners[key])
            else:
                owners[key] = index

    groups: dict[int, list[int]] = {}
    for index in range(len(jobs)):
        groups.setdefault(find(index), []).append(index)

    merged = []
    for members in sorted(groups.values(), key=lambda g: g[0]):
        def score(i: int):
            job = jobs[i]
            return (_RANK.get(job.get("verification"), 1), bool(job.get("posted_date")),
                    sum(1 for v in job.values() if v not in (None, "", [])))
        best = max(members, key=lambda i: (score(i), -i))
        keep = dict(jobs[best])
        others = [canonical_url(jobs[i]["url"]) for i in members
                  if i != best and isinstance(jobs[i].get("url"), str) and jobs[i]["url"].strip()]
        others = [u for u in dict.fromkeys(others) if u != canonical_url(keep.get("url") or "")]
        if others:
            keep["also_listed_on"] = others
        merged.append(keep)
    return merged


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def _force_utf8_output() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure:
            reconfigure(encoding="utf-8")


def main(argv=None) -> int:
    _force_utf8_output()
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    check = sub.add_parser("check", help="fetch and classify one posting URL")
    check.add_argument("url")
    check.add_argument("--search-date")
    check.add_argument("--aggregator-date")
    check.add_argument("--window-days", type=int, default=WINDOW_DAYS)
    check.add_argument("--today", help="YYYY-MM-DD, for reproducible runs")
    kind = sub.add_parser("classify-url", help="say whether a URL looks like a posting or a listing page")
    kind.add_argument("url")
    dup = sub.add_parser("dedupe", help="merge cross-source duplicates in a JSON array of jobs")
    dup.add_argument("--results", type=Path, required=True)
    args = parser.parse_args(argv)

    try:
        if args.command == "classify-url":
            label, reason = classify_url(args.url)
            print(json.dumps({"url_kind": label, "reason": reason, "canonical_url": canonical_url(args.url)}))
        elif args.command == "check":
            today = date.fromisoformat(args.today) if args.today else None
            result = verify_url(args.url, today=today, window_days=args.window_days,
                                search_date=args.search_date, aggregator_date=args.aggregator_date)
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            data = json.loads(args.results.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                data = data.get("results")
            if not isinstance(data, list):
                raise ValueError("results must be a JSON array of jobs")
            print(json.dumps(dedupe([j for j in data if isinstance(j, dict)]), ensure_ascii=False, indent=2))
    except (OSError, ValueError) as exc:
        print(f"job_verify: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
