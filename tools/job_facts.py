#!/usr/bin/env python3
"""Structured job facts, and the location verdict that follows from them.

/rank used to keep salary, work arrangement, required experience and hiring
eligibility as free text inside `gaps`, and let a missing location read as PASS.
This module is the one place that knows:

  * which structured fields a stored job may carry (FACT_FIELDS) and how to
    validate them,
  * how to extract each fact from posting text or a board's structured
    metadata, with the evidence for it, and never to infer what is not stated,
  * how those facts become a location verdict: PASS, FAIL, FLAG or UNVERIFIED.

The rule that drives all of it: **missing information is never a PASS.** An
unknown work arrangement, an unknown Pakistan-hiring policy for a remote role,
an unrecognized city, or unknown working hours each leave the verdict at
UNVERIFIED, and `location_unverified` names exactly what must be checked.

Candidate preferences encoded here (from CLAUDE.md / 04-job-evaluation.md):
Rawalpindi and Islamabad preferred; Lahore conditional (FLAG); remote only
when Pakistan-based hiring is permitted; any other onsite city requires
relocation (FAIL); a night shift is a deal-breaker (FAIL); unknown hours are
UNVERIFIED.

Pure functions, standard library only, no network.
"""

import re

LOCATION_VERDICTS = ("PASS", "FAIL", "FLAG", "UNVERIFIED")
# Least to most restrictive. The stricter of two verdicts wins when they are merged.
SEVERITY = {"PASS": 0, "UNVERIFIED": 1, "FLAG": 2, "FAIL": 3}

EMPLOYMENT_TYPES = ("full_time", "part_time", "contract", "internship", "freelance")
WORK_ARRANGEMENTS = ("onsite", "hybrid", "remote")
SENIORITIES = ("intern", "junior", "mid", "senior", "lead", "principal")
SALARY_PERIODS = ("hour", "day", "week", "month", "year")
ELIGIBILITY = ("allowed", "not_allowed")

# Persisted additively on a stored entry. Absent or null always means "not stated".
FACT_FIELDS = (
    "salary_min", "salary_max", "salary_currency", "salary_period",
    "employment_type", "work_arrangement", "seniority",
    "years_required_min", "years_required_max",
    "pakistan_eligibility", "night_shift", "working_hours",
    "cities", "country",
)
CONFLICT_PREFIX = "conflicting sources: "
# Recorded for a fact whose source nobody stated. It keeps the fact visible but is
# a claim, not evidence, so it never supports a location PASS.
UNSOURCED = "unsourced (stated without evidence)"

PREFERRED_CITIES = {"rawalpindi", "islamabad"}
CONDITIONAL_CITIES = {"lahore"}
PAKISTAN_CITIES = PREFERRED_CITIES | CONDITIONAL_CITIES | {
    "karachi", "peshawar", "faisalabad", "multan", "quetta", "sialkot", "gujranwala", "gujrat",
    "hyderabad", "abbottabad", "bahawalpur", "sargodha", "sukkur", "larkana", "mardan", "jhelum",
    "sahiwal", "rahim yar khan", "mirpur", "muzaffarabad", "gilgit", "wah cantt", "taxila",
}
FOREIGN_CITIES = {
    "bangkok", "kuala lumpur", "shah alam", "petaling jaya", "dubai", "abu dhabi", "riyadh", "jeddah",
    "doha", "singapore", "london", "berlin", "mohali", "chandigarh", "bangalore", "bengaluru", "mumbai",
    "delhi", "new delhi", "gurgaon", "noida", "pune", "dhaka", "colombo", "manila", "jakarta",
}

COUNTRY_NAMES = {"pakistan", "malaysia", "thailand", "india", "uae", "united arab emirates", "saudi arabia"}
_NUMBER_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
                 "eight": 8, "nine": 9, "ten": 10}
_CURRENCIES = {"pkr": "PKR", "rs": "PKR", "rs.": "PKR", "₨": "PKR", "usd": "USD", "us$": "USD",
               "$": "USD", "eur": "EUR", "€": "EUR", "gbp": "GBP", "£": "GBP", "aed": "AED",
               "inr": "INR", "₹": "INR"}


def blank_facts() -> dict:
    return {field: None for field in FACT_FIELDS}


# --------------------------------------------------------------------------
# Validation and old-record compatibility
# --------------------------------------------------------------------------

def _number(name, value):
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0 or value != value:
        raise ValueError(f"{name} must be a non-negative number or null")
    return value


def validate_facts(facts) -> dict:
    """Return a clean facts dict (every field present, unknown keys dropped).
    A value outside its vocabulary raises ValueError: it is never coerced."""
    if facts is None:
        return blank_facts()
    if not isinstance(facts, dict):
        raise ValueError("facts must be an object")
    out = blank_facts()
    for name in ("salary_min", "salary_max", "years_required_min", "years_required_max"):
        out[name] = _number(name, facts.get(name))
    for low, high in (("salary_min", "salary_max"), ("years_required_min", "years_required_max")):
        if out[low] is not None and out[high] is not None and out[low] > out[high]:
            raise ValueError(f"{low} is greater than {high}")
    for name, allowed in (("employment_type", EMPLOYMENT_TYPES), ("work_arrangement", WORK_ARRANGEMENTS),
                          ("seniority", SENIORITIES), ("salary_period", SALARY_PERIODS),
                          ("pakistan_eligibility", ELIGIBILITY)):
        value = facts.get(name)
        if value is not None and value not in allowed:
            raise ValueError(f"{name} {value!r} is not one of {', '.join(allowed)} (or null)")
        out[name] = value
    currency = facts.get("salary_currency")
    if currency is not None and not (isinstance(currency, str) and re.fullmatch(r"[A-Z]{3}", currency)):
        raise ValueError("salary_currency must be a 3-letter code or null")
    out["salary_currency"] = currency
    night = facts.get("night_shift")
    if night is not None and not isinstance(night, bool):
        raise ValueError("night_shift must be true, false or null")
    out["night_shift"] = night
    for name in ("working_hours", "country"):
        value = facts.get(name)
        if value is not None and not isinstance(value, str):
            raise ValueError(f"{name} must be a string or null")
        out[name] = value.strip()[:120] if isinstance(value, str) and value.strip() else None
    cities = facts.get("cities")
    if cities is not None:
        if not isinstance(cities, list) or not all(isinstance(c, str) for c in cities):
            raise ValueError("cities must be a list of strings or null")
        out["cities"] = [c.strip() for c in cities if c.strip()] or None
    return out


def entry_facts(entry: dict) -> dict:
    """The facts a stored entry carries, with every missing field read as null.
    Entries written before these fields existed lack them; reading them is
    never an error and never writes anything back."""
    out = blank_facts()
    for name in FACT_FIELDS:
        if isinstance(entry, dict) and name in entry:
            out[name] = entry[name]
    return out


# --------------------------------------------------------------------------
# Extraction (only what the text or the board states)
# --------------------------------------------------------------------------

def _to_int(token: str) -> int:
    token = token.lower()
    return _NUMBER_WORDS[token] if token in _NUMBER_WORDS else int(token)


_NUM = r"(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)"
_YEARS = re.compile(rf"\b{_NUM}\s*(\+)?\s*(?:(?:-|–|—|to)\s*{_NUM}\s*)?(\+)?\s*(?:years?|yrs?)\b", re.I)
_EXPERIENCE_WORDS = re.compile(r"experience|professional|hands-on|writing|developing|building|working|backend|production", re.I)


def parse_years(text: str):
    """(min, max) required years from the first 'N years' that sits beside an
    experience word. `3+ years` is (3, None); `1-3 years` is (1, 3); None when
    the text states no requirement. A bare '1-year contract' never matches."""
    for m in _YEARS.finditer(text or ""):
        window = text[max(0, m.start() - 60): m.end() + 80]
        if not _EXPERIENCE_WORDS.search(window):
            continue
        low = _to_int(m.group(1))
        high = _to_int(m.group(3)) if m.group(3) else None
        return low, high
    return None, None


_CUR = r"(?:PKR|Rs\.?|₨|USD|US\$|\$|EUR|€|GBP|£|AED|INR|₹)"
_AMT = r"(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\b"
_PERIOD = r"(?:\s*(?:per|/|a)\s*(hour|day|week|month|year|annum)|\s+(monthly|annually|yearly))?"
_SALARY_RANGE = re.compile(
    rf"({_CUR})?\s*{_AMT}\s*(?:-|–|—|to)\s*({_CUR})?\s*{_AMT}{_PERIOD}", re.I)
_SALARY_SINGLE = re.compile(rf"({_CUR})\s*{_AMT}{_PERIOD}", re.I)
_SALARY_WORDS = re.compile(r"salary|pay\b|compensation|remuneration|slot|ctc|stipend", re.I)
_PERIOD_WORDS = {"annum": "year", "monthly": "month", "annually": "year", "yearly": "year"}


def _amount(number: str, suffix) -> float:
    value = float(number.replace(",", ""))
    if suffix:
        value *= 1000 if suffix.lower() == "k" else 1_000_000
    return int(value) if value == int(value) else value


def _currency(token):
    return _CURRENCIES.get((token or "").lower()) if token else None


def parse_salary(text: str) -> dict:
    """salary_min/max/currency/period from the first money range in the text.
    A range with no currency is accepted only beside a salary word, and then
    its currency and period stay null: they are not guessed."""
    text = text or ""
    for m in _SALARY_RANGE.finditer(text):
        cur = m.group(1) or m.group(4)
        before = text[max(0, m.start() - 40): m.start()]
        if not cur and not _SALARY_WORDS.search(before):
            continue
        low, high = _amount(m.group(2), m.group(3)), _amount(m.group(5), m.group(6))
        if low <= 0 or high < low:
            continue
        period = m.group(7) or m.group(8)
        return {"salary_min": low, "salary_max": high, "salary_currency": _currency(cur),
                "salary_period": _PERIOD_WORDS.get((period or "").lower(), (period or "").lower() or None)}
    for m in _SALARY_SINGLE.finditer(text):
        value = _amount(m.group(2), m.group(3))
        period = m.group(4) or m.group(5)
        if value > 0 and period:
            return {"salary_min": value, "salary_max": value, "salary_currency": _currency(m.group(1)),
                    "salary_period": _PERIOD_WORDS.get(period.lower(), period.lower())}
    return {"salary_min": None, "salary_max": None, "salary_currency": None, "salary_period": None}


_REMOTE = re.compile(
    r"fully remote|100% remote|remote[- ]first|work remotely|remote work|remote position|remote role|"
    r"remote job|remote opportunity|remote preferred|location:\s*remote|\(remote\)|offshore or remote", re.I)
_ONSITE = re.compile(r"\bon-?site\b|\bin-office\b|work from (?:the )?office|office-based|work location:\s*in person", re.I)
_HYBRID = re.compile(r"\bhybrid\b", re.I)


def arrangement_signals(text: str) -> set:
    found = set()
    if _REMOTE.search(text or ""):
        found.add("remote")
    if _ONSITE.search(text or ""):
        found.add("onsite")
    if _HYBRID.search(text or ""):
        found.add("hybrid")
    return found


def _employment_type(text: str):
    text = text or ""
    marked = re.search(r"(?:employment|job) type:\s*(full[- ]?time|part[- ]?time|contract|internship|freelance)", text, re.I)
    if marked:
        return _norm_employment(marked.group(1))
    if re.search(r"\b\d+[- ]?(?:year|month)s?\s+contract\b", text, re.I):
        return "contract"
    kinds = {_norm_employment(k) for k in re.findall(r"\b(full[- ]?time|part[- ]?time|internship)\b", text, re.I)}
    return kinds.pop() if len(kinds) == 1 else None


def _norm_employment(value: str) -> str:
    v = re.sub(r"[- ]", "_", value.lower())
    return {"fulltime": "full_time", "parttime": "part_time"}.get(v, v)


_SENIORITY = re.compile(r"\b(intern|junior|jr\.?|associate|mid[- ]?level|mid|senior|sr\.?|lead|principal|staff)\b", re.I)
_SENIORITY_MAP = {"intern": "intern", "junior": "junior", "jr": "junior", "associate": "junior",
                  "midlevel": "mid", "mid": "mid", "senior": "senior", "sr": "senior", "lead": "lead",
                  "principal": "principal", "staff": "principal"}


def _seniority(title: str):
    m = _SENIORITY.search(title or "")
    return _SENIORITY_MAP.get(re.sub(r"[-. ]", "", m.group(1).lower())) if m else None


_TIME_RANGE = re.compile(
    r"(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\s*(?:to|-|–|—|until)\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?", re.I)
_NIGHT_WORDS = re.compile(r"night shifts?|graveyard|overnight|rotating shifts?|rotational shifts?|swing shift|night hours", re.I)
_TZ = re.compile(r"(?:GMT|UTC)\s*([+-]\d{1,2})", re.I)
PKT_OFFSET = 5


def _minutes(hour: str, minute, meridiem: str) -> int:
    h = int(hour) % 12 + (12 if meridiem.lower() == "p" else 0)
    return h * 60 + int(minute or 0)


def classify_hours(text: str, local_offset: int = PKT_OFFSET):
    """(night_shift, working_hours_text). True when a stated shift touches
    22:00-05:00 Pakistan time or a night-shift phrase appears; False when a
    time range is stated and clears that window; None when hours are not
    stated. A GMT/UTC offset beside the range converts it to Pakistan time."""
    text = text or ""
    for m in _NIGHT_WORDS.finditer(text):
        if not re.search(r"\bno\s+$", text[max(0, m.start() - 6): m.start()], re.I):
            return True, m.group(0)
    m = _TIME_RANGE.search(text)
    if not m:
        return None, None
    start = _minutes(m.group(1), m.group(2), m.group(3))
    end = _minutes(m.group(4), m.group(5), m.group(6))
    tz = _TZ.search(text)
    shift = (local_offset - int(tz.group(1))) * 60 if tz else 0
    start, end = (start + shift) % 1440, (end + shift) % 1440
    length = (end - start) % 1440 or 1440
    night = any(((start + offset) % 1440) >= 22 * 60 or ((start + offset) % 1440) < 5 * 60 for offset in range(0, length, 15))
    return night, m.group(0)


_ELIGIBLE = re.compile(
    r"pakistan[- ]based|based in pakistan|(?:candidates?|applicants?|talent) (?:from|in) pakistan|"
    r"located in pakistan|residents? of pakistan|open to (?:candidates? )?(?:in|from) pakistan|"
    r"office in [A-Za-z .]+,\s*pakistan", re.I)
_NOT_ELIGIBLE = re.compile(
    r"must (?:be|reside|live|work) (?:located |based )?in (?:the )?(?:US|USA|United States|UK|EU|Europe|Canada|Australia)\b|"
    r"\b(?:US|USA|U\.S\.)[- ]only\b|authori[sz]ed to work in the (?:US|United States|UK|EU)", re.I)


def pakistan_eligibility(text: str):
    """('allowed' | 'not_allowed' | None, evidence). Only an explicit statement
    counts; a board's region tag or a missing mention is None."""
    m = _NOT_ELIGIBLE.search(text or "")
    if m:
        return "not_allowed", m.group(0)
    m = _ELIGIBLE.search(text or "")
    return ("allowed", m.group(0)) if m else (None, None)


def _cities(text: str, meta_cities) -> list:
    found = []
    seen = set()
    for name in sorted(PAKISTAN_CITIES | FOREIGN_CITIES, key=len, reverse=True):
        if re.search(rf"\b{re.escape(name)}\b", text or "", re.I) and name not in seen:
            seen.add(name)
            found.append(name.title())
    for city in meta_cities or []:
        # A board sometimes puts the country in its city slot ("Pakistan"): that is not a city.
        if isinstance(city, str) and city.strip() and city.strip().lower() not in seen | COUNTRY_NAMES:
            seen.add(city.strip().lower())
            found.append(city.strip())
    return found


def extract_facts(text: str, meta: dict | None = None, title: str | None = None):
    """(facts, evidence). `meta` is a board's structured data (FreeHire's
    enrichment, work_mode, cities, countries); `text` is the posting body.
    Every value carries an evidence label; a field the sources do not state is
    null, and two sources that disagree make it null rather than a guess."""
    meta = meta or {}
    text = text or ""
    facts, evidence = blank_facts(), {}

    def put(name, value, source):
        if value is not None:
            facts[name] = value
            evidence[name] = source

    if meta.get("salary_min") is not None or meta.get("salary_max") is not None:
        for name in ("salary_min", "salary_max", "salary_currency", "salary_period"):
            put(name, meta.get(name), "board_metadata")
    else:
        for name, value in parse_salary(text).items():
            put(name, value, "posting_text")

    put("employment_type", meta.get("employment_type") if meta.get("employment_type") in EMPLOYMENT_TYPES else None, "board_metadata")
    if facts["employment_type"] is None:
        put("employment_type", _employment_type(text), "posting_text")

    signals = arrangement_signals(text)
    from_text = set(signals)
    mode = meta.get("work_mode")
    if mode in WORK_ARRANGEMENTS:
        signals.add(mode)
    if len(signals) == 1:
        value = next(iter(signals))
        put("work_arrangement", value, "board_metadata" if mode == value and not from_text else "posting_text")
    elif len(signals) > 1:
        # Keep each source's own value so the disagreement can be audited later.
        evidence["work_arrangement"] = CONFLICT_PREFIX + "; ".join(
            [f"posting_text={v}" for v in sorted(from_text)] + ([f"board_metadata={mode}"] if mode in WORK_ARRANGEMENTS else []))

    seniority = {"middle": "mid"}.get(meta.get("seniority"), meta.get("seniority"))
    put("seniority", seniority if seniority in SENIORITIES else None, "board_metadata")
    if facts["seniority"] is None:
        put("seniority", _seniority(title), "title")

    low, high = parse_years(text)
    put("years_required_min", low, "posting_text")
    put("years_required_max", high, "posting_text")

    night, hours = classify_hours(text)
    put("night_shift", night, "posting_text")
    put("working_hours", hours, "posting_text")

    elig, why = pakistan_eligibility(text)
    put("pakistan_eligibility", elig, "posting_text: " + why if why else None)

    cities = _cities(text, meta.get("cities"))
    facts["cities"] = cities or None
    if cities:
        evidence["cities"] = "posting_text and board_metadata"
    countries = meta.get("countries")
    if isinstance(countries, list) and len(countries) == 1 and countries[0].lower() == "pk":
        put("country", "Pakistan", "board_metadata")
    return validate_facts(facts), evidence


# --------------------------------------------------------------------------
# Location verdict
# --------------------------------------------------------------------------

def classify_city(cities, country=None) -> tuple[str, str | None]:
    """('preferred' | 'conditional' | 'other_pk' | 'foreign' | 'unknown', city).
    Several cities: the most favourable one counts (a candidate may choose it),
    and an unrecognized name is 'unknown', never assumed to be acceptable."""
    ranks = {"preferred": 0, "conditional": 1, "other_pk": 2, "foreign": 3, "unknown": 4}
    best = ("unknown", None)
    for raw in cities or []:
        name = re.sub(r"\s+", " ", str(raw).strip().lower())
        if name in PREFERRED_CITIES:
            kind = "preferred"
        elif name in CONDITIONAL_CITIES:
            kind = "conditional"
        elif name in PAKISTAN_CITIES:
            kind = "other_pk"
        elif name in FOREIGN_CITIES:
            kind = "foreign"
        else:
            kind = "unknown"
        if best[1] is None or ranks[kind] < ranks[best[0]]:
            best = (kind, str(raw).strip())
    if best[0] == "unknown" and not cities and country and country.lower() != "pakistan":
        return "foreign", country
    return best


def evaluate_location(facts: dict) -> dict:
    """Location verdict from structured facts.

    {"verdict": PASS|FAIL|FLAG|UNVERIFIED, "reasons": [...], "unverified": [...]}

    PASS needs every one of: a known arrangement, an acceptable place (or
    permitted Pakistan hiring for a remote role) and stated non-night hours.
    """
    facts = entry_facts(facts)
    reasons, missing = [], []
    arrangement = facts["work_arrangement"]
    kind, city = classify_city(facts["cities"], facts["country"])

    if facts["night_shift"] is True:
        return {"verdict": "FAIL", "reasons": ["a night shift is stated (deal-breaker)"], "unverified": []}

    verdict = "PASS"
    if arrangement == "remote":
        if facts["pakistan_eligibility"] == "not_allowed":
            return {"verdict": "FAIL", "reasons": ["remote role does not allow Pakistan-based hiring"], "unverified": []}
        if facts["pakistan_eligibility"] == "allowed":
            reasons.append("remote, Pakistan-based hiring stated as allowed")
        else:
            verdict = "UNVERIFIED"
            missing.append("whether Pakistan-based candidates may be hired")
    elif arrangement in ("onsite", "hybrid"):
        if kind == "preferred":
            reasons.append(f"{arrangement} in {city} (preferred)")
        elif kind == "conditional":
            verdict = "FLAG"
            reasons.append(f"{arrangement} in {city}: Lahore is conditional on the offer")
        elif kind in ("other_pk", "foreign"):
            return {"verdict": "FAIL", "reasons": [f"{arrangement} in {city} requires relocation"], "unverified": []}
        else:
            verdict = "UNVERIFIED"
            missing.append("the city" if not city else f"whether '{city}' is acceptable (not a recognized Pakistan city)")
    else:
        verdict = "UNVERIFIED"
        missing.append("work arrangement (onsite, hybrid or remote)")
        if kind in ("other_pk", "foreign"):
            reasons.append(f"city {city} would require relocation if the role is onsite")
        elif kind == "conditional":
            reasons.append(f"city {city} is Lahore (conditional) if the role is onsite")

    if facts["night_shift"] is None:
        if verdict == "PASS":
            verdict = "UNVERIFIED"
        missing.append("working hours")
    else:
        reasons.append("stated hours avoid night work")
    return {"verdict": verdict, "reasons": reasons, "unverified": missing}


def merge_verdicts(*verdicts) -> str | None:
    """The most restrictive of the given verdicts (None entries are ignored)."""
    present = [v for v in verdicts if v in SEVERITY]
    return max(present, key=SEVERITY.__getitem__) if present else None


# --------------------------------------------------------------------------
# Evidence for a PASS, conflicts, and company identity
# --------------------------------------------------------------------------

def pass_support(facts: dict, evidence: dict | None) -> list[str]:
    """What is missing before a location PASS may stand ([] means supported).

    A PASS needs a stated place, a stated work arrangement, a basis for being
    hired from Pakistan, and stated hours, and each of those facts must carry
    an evidence label saying where it was read. A fact with no recorded source
    is a claim, not evidence, so it does not support a PASS."""
    facts = entry_facts(facts)
    evidence = evidence or {}
    missing = []

    def need(name, label):
        if facts[name] is None:
            missing.append(label)
        elif not evidence.get(name) or evidence[name] == UNSOURCED:
            missing.append(f"evidence for {label}")

    need("work_arrangement", "work arrangement")
    place = "cities" if facts["cities"] else "country"
    need(place, "location")
    if facts["work_arrangement"] == "remote":
        need("pakistan_eligibility", "Pakistan hiring eligibility")
        if facts["pakistan_eligibility"] not in (None, "allowed"):
            missing.append("Pakistan hiring is not allowed")
    elif facts["work_arrangement"] in ("onsite", "hybrid"):
        kind, _ = classify_city(facts["cities"], facts["country"])
        if kind != "preferred":
            missing.append("a preferred city (Rawalpindi or Islamabad)")
    need("night_shift", "working hours")
    if facts["night_shift"] is True:
        missing.append("a night shift is stated")
    return missing


def parse_conflict_evidence(text) -> list[dict]:
    """[{"source", "value"}, ...] from an evidence string written as
    'conflicting sources: posting_text=remote; board_metadata=onsite'; [] when
    the string is not a conflict note."""
    if not isinstance(text, str) or not text.startswith(CONFLICT_PREFIX):
        return []
    values = []
    for part in text[len(CONFLICT_PREFIX):].split(";"):
        source, _, value = part.strip().partition("=")
        if source and value:
            values.append({"source": source.strip(), "value": value.strip()})
    return values


def same_value(a, b) -> bool:
    """Equality for fact values; city lists compare as unordered, case-folded sets."""
    if isinstance(a, list) and isinstance(b, list):
        return sorted(str(x).lower() for x in a) == sorted(str(x).lower() for x in b)
    return a == b


def _slugify(text: str) -> str:
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]+", "-", (text or "").lower())).strip("-")


def slug_company_token(slug: str, title: str):
    """The company part FreeHire put in a posting slug ('<title>-<company>-<id>'),
    or None when the slug does not follow that shape for this title."""
    body = re.sub(r"-[a-z0-9]{8}$", "", (slug or "").lower())
    prefix = _slugify(title) + "-"
    if not body.startswith(prefix) or len(body) == len(prefix) - 1:
        return None
    return body[len(prefix):] or None


def _squash(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def company_identity(job: dict, description: str | None) -> dict:
    """Do the board's company fields, the slug and the posting text name the
    same employer? `consistent` is None when it cannot be told. Nothing here
    decides who the employer is: a disagreement is reported, not resolved."""
    company = job.get("company") or None
    company_slug = job.get("company_slug") or None
    token = slug_company_token(job.get("public_slug") or "", job.get("title") or "")
    mentions = None
    if company and description:
        squashed = re.sub(r"[^a-z0-9]+", "", description.lower())
        names = [n for n in (company, company_slug) if n]
        mentions = any(re.sub(r"[^a-z0-9]+", "", n.lower()) in squashed for n in names)
    consistent = None
    names = [_squash(n) for n in (company, company_slug) if n]
    if token and names:
        t = _squash(token)
        # The same name written two ways ("laravel-llc" / "laravel") is consistent;
        # a different name ("infosysta" / "wqsoftwares") is not.
        consistent = any(t and n and (t == n or t in n or n in t) for n in names)
    return {"company_field": company, "company_slug": company_slug, "slug_company_token": token,
            "description_mentions_company": mentions, "consistent": consistent}
