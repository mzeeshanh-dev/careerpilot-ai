#!/usr/bin/env python3
"""State helper for /rank: select candidates and write results back.

/rank reads the whole of seen_jobs.json into the model's context to filter it
by eye (Step 1), then re-emits the whole file to record scores (Step 4). That
cost is paid on every run regardless of how many jobs are actually scored, and
it grows for the life of the workspace, since seen_jobs.json is append-only by
design and most stored entries are `skipped`.

This moves the state-file traffic into code. Three subcommands:

  candidates   select the eligible entries for this run and project only the
               fields a scoring agent needs
  sweep        rule 6's expiry pass over entries this run did not re-score -
               a stored-date comparison, no fetch, no agent
  apply        write scoring results back to seen_jobs.json and print the
               ranked/vetoed/expired/unreachable/gave_up rows Step 5's
               report is built from

Selection and projection follow Step 1's existing rules exactly (status
filter, tracker exclusion, focus filter, `--limit`/`--all`); the write-back
follows Step 4's existing rules exactly (the `location` -> `location_verdict`
legacy migration, the deadline null-is-not-a-correction rule, verbatim
strengths/gaps persistence, idempotent skip of already-ranked entries); the
sweep follows rule 6 exactly (defensive date parsing, an absent deadline left
alone, `--all` making a retired entry revivable).

Nothing here fetches a posting or judges a fit. Scoring stays with the model;
this only removes the state file from the conversation.

Usage:
  python3 tools/rank_state.py candidates [--all] [--focus TEXT] [--limit N]
  python3 tools/rank_state.py sweep [--write] [--exclude KEY,KEY]
  python3 tools/rank_state.py apply --results results.json [--dry-run] [--now ISO-DATETIME]

Both subcommands print JSON on stdout. Exit 0 on success, 1 on a usage or
state error, or on `apply` when any result could not be written.
"""

import argparse
import json
import os
import re
import sys
import tempfile
import unicodedata
from datetime import date, datetime, timedelta, timezone
from fractions import Fraction
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import job_facts  # noqa: E402
from job_verify import EMPLOYER_EVIDENCE, evidence_kind  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
STATE = ROOT / "job_scraper" / "seen_jobs.json"
TRACKER = ROOT / "job_search_tracker.csv"
BEHAVIORAL_PROFILE = ROOT / ".claude" / "skills" / "job-application-assistant" / "02-behavioral-profile.md"
# The line the setup writes while the behavioral interview is still outstanding.
# Removing it (completing the profile) restores the configured weights.
BEHAVIORAL_PENDING_MARKER = re.compile(r"STATUS:\s*PENDING", re.I)

# 04-job-evaluation.md
WEIGHTS = {"technical": 0.30, "experience": 0.25, "behavioral": 0.15, "career": 0.30}
BANDS = ((75, "Strong Fit"), (60, "Good Fit"), (45, "Moderate Fit"), (30, "Weak Fit"), (0, "Poor Fit"))

DEFAULT_LIMIT = 10
URGENT_DAYS = 7
ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")

# The statuses a /rank scoring agent may return (rank.md Step 2). This module
# owns the set; tests/test_rank_command.py asserts rank.md's JSON contract
# names exactly these, so the spec and the tool cannot drift apart.
AGENT_STATUSES = ("scored", "expired", "unreachable")

# The values the two veto gates may take (rank.md Step 2). Step 5's veto is an
# exact match on "FAIL", so any other spelling would shortlist a deal-breaker.
GATE_VERDICTS = ("PASS", "FAIL", "FLAG")
# The location gate adds UNVERIFIED: a missing city, work arrangement, hours or
# Pakistan-hiring policy is never a PASS (04-job-evaluation.md). Only a literal
# FAIL vetoes; UNVERIFIED stays ranked and is listed for manual verification.
LOCATION_VERDICTS = job_facts.LOCATION_VERDICTS

# A posting that could not be fetched is `unreachable`, not `expired`, and is
# retried on later runs (#534). It gives up to `expired` only after this many
# failed attempts with at least this long between the first and the last, so a
# scheduled run plus a manual one on the same day cannot burn every attempt on
# one outage.
UNREACHABLE_MAX_ATTEMPTS = 3
UNREACHABLE_MIN_SPAN = timedelta(hours=48)
FETCH_ERROR_MAX = 200
RETRY_FIELDS = ("fetch_attempts", "first_unreachable", "last_fetch_error")
TIMESTAMP = "%Y-%m-%dT%H:%M:%SZ"


def load_state(path: Path) -> tuple[dict, dict]:
    """Return (document, seen-map). The map is mutated in place by callers."""
    if not path.is_file():
        sys.exit(f"{path} not found - run /scrape first")
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        sys.exit(f"{path} is not valid JSON: {exc}")
    seen = doc.get("seen") if isinstance(doc, dict) and "seen" in doc else doc
    if not isinstance(seen, dict):
        sys.exit(f"{path}: expected an object of job entries")
    return doc, seen


def save_state(path: Path, doc: dict) -> None:
    """Atomic replace: a half-written seen_jobs.json loses the scrape history."""
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".seen_jobs.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def parse_timestamp(value) -> datetime | None:
    """A stored UTC timestamp, or None for anything else (absent, malformed, a
    bare date) - the defensive-parse rule again: never compared, never guessed."""
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.strptime(value.strip(), TIMESTAMP)
    except ValueError:
        return None
    return parsed.replace(tzinfo=timezone.utc)


def parse_now(value: str) -> datetime:
    """--now: an ISO 8601 date-time; a naive value is taken as UTC."""
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed.astimezone(timezone.utc) if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def parse_iso(value) -> date | None:
    """Rule 6's defensive-parse rule: anything that is not YYYY-MM-DD is treated
    exactly like an absent value - never compared, never guessed at."""
    if not isinstance(value, str) or not ISO.match(value.strip()):
        return None
    try:
        return date.fromisoformat(value.strip())
    except ValueError:
        return None


def norm(text) -> str:
    """Ignore case and separators without discarding non-Latin identity."""
    text = unicodedata.normalize("NFC", str(text or "").casefold())
    # Combining marks can distinguish names even after NFC (e.g. Indic vowels).
    return "".join(
        char for char in text
        if char.isalnum() or unicodedata.category(char).startswith("M")
    )


def tracker_pairs(path: Path) -> set[tuple[str, str]]:
    """company+role pairs already in the tracker - out of scope for ranking."""
    if not path.is_file():
        return set()
    import csv

    pairs = set()
    try:
        with path.open(encoding="utf-8-sig", newline="") as fh:
            for row in csv.DictReader(fh):
                company, role = norm(row.get("company")), norm(row.get("role"))
                if company:
                    pairs.add((company, role))
    except UnicodeDecodeError:
        # A spreadsheet's plain "CSV" save writes the ANSI code page (cp1252 on
        # most Western installs), so any accented company name stops decoding.
        sys.exit(f"{path} is not UTF-8 text - re-save it as CSV UTF-8")
    return pairs


def entry_location_verdict(entry: dict) -> str | None:
    """location_verdict, falling back to a legacy verdict stored under `location`
    (Step 4: "an entry ranked before this rename may carry a legacy PASS/FAIL/
    FLAG string in `location`")."""
    verdict = entry.get("location_verdict")
    if verdict:
        return verdict
    legacy = entry.get("location")
    return legacy if legacy in ("PASS", "FAIL", "FLAG") else None


def cmd_candidates(args) -> int:
    _, seen = load_state(args.state)
    excluded = tracker_pairs(args.tracker)

    selected, skipped_tracker = [], 0
    by_status, not_selected_skipped = {}, 0
    for key, entry in seen.items():
        status = entry.get("status")
        by_status[status] = by_status.get(status, 0) + 1
        # `--all` re-ranks every stored job, `skipped` included: a scrape-time
        # skip is a quick fit guess (sometimes made from a title), never a
        # reason a job can never be read. Without `--all` the default run still
        # takes only new/unreachable, and says how many it left out.
        if not args.all and status not in ("new", "unreachable"):
            if status == "skipped":
                not_selected_skipped += 1
            continue
        if (norm(entry.get("company")), norm(entry.get("title"))) in excluded:
            skipped_tracker += 1
            continue
        if args.focus:
            haystack = " ".join(
                [str(entry.get("title") or ""), str(entry.get("company") or "")]
                + [str(b) for b in entry.get("strengths") or []]
                + [str(b) for b in entry.get("gaps") or []]
            ).lower()
            if args.focus.lower() not in haystack:
                continue
        selected.append(
            {
                "key": key,
                "title": entry.get("title"),
                "company": entry.get("company"),
                "url": entry.get("url"),
                "portal": entry.get("portal"),
                "deadline": entry.get("deadline"),
                "posted_date": entry.get("posted_date"),
            }
        )
        if args.include_evidence:
            # Opt-in: the default projection stays the compact row the scorers were built around.
            selected[-1].update(
                {
                    "status": status,
                    "scrape_status": entry.get("scrape_status"),
                    "scrape_fit": entry.get("fit"),
                    "verification": entry.get("verification"),
                    "evidence": entry.get("evidence") or (
                        evidence_kind(entry["url"]) if entry.get("verification") and isinstance(entry.get("url"), str) else None),
                    "date_source": entry.get("date_source"),
                }
            )

    eligible = len(selected)
    if args.limit > 0:
        selected = selected[: args.limit]
    print(
        json.dumps(
            {
                "eligible": eligible,
                "selected": selected,
                "deferred": max(0, eligible - len(selected)),
                "excluded_by_tracker": skipped_tracker,
                "total_entries": len(seen),
                "by_status": by_status,
                "skipped_not_selected": not_selected_skipped,
                "behavioral_profile_pending": behavioral_profile_pending(args.behavioral_profile),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


def cmd_sweep(args) -> int:
    doc, seen = load_state(args.state)
    today = args.today
    # "a_b, c_d" is as natural a comma-separated list as "a_b,c_d"; keys never
    # carry surrounding whitespace, so a space must not un-exclude a key.
    exclude = {k.strip() for k in (args.exclude or "").split(",") if k.strip()}

    expired, closing, unparseable, checked = [], [], [], 0
    for key, entry in seen.items():
        if entry.get("status") != "ranked" or key in exclude:
            continue
        checked += 1
        raw = entry.get("deadline")
        if raw in (None, ""):
            continue
        parsed = parse_iso(raw)
        if parsed is None:
            unparseable.append({"key": key, "portal": entry.get("portal"), "deadline": raw})
            continue
        row = {
            "key": key,
            "title": entry.get("title"),
            "company": entry.get("company"),
            "url": entry.get("url"),
            "deadline": raw,
        }
        if parsed < today:
            expired.append(row)
        elif (parsed - today).days <= URGENT_DAYS:
            closing.append(row)

    if args.write and expired:
        for row in expired:
            seen[row["key"]]["status"] = "expired"
        save_state(args.state, doc)

    print(
        json.dumps(
            {
                "swept": checked,
                "newly_expired": expired,
                "closing_soon": sorted(closing, key=lambda r: r["deadline"]),
                "unparseable_deadlines": unparseable,
                "written": bool(args.write and expired),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


def behavioral_profile_pending(path: Path | None) -> bool:
    """True while the behavioral profile still carries its PENDING marker, or
    cannot be read. An unreadable file is treated as pending: a score is never
    grounded on a profile nobody could check."""
    if path is None:
        return False
    try:
        return bool(BEHAVIORAL_PENDING_MARKER.search(Path(path).read_text(encoding="utf-8")))
    except OSError:
        return True


def score_result(scores: dict, behavioral_pending: bool = False) -> dict:
    """Overall score with provisional handling for an unavailable dimension.

    Returns {"score": int, "provisional": bool, "weights": {dim: float},
    "unavailable": [dim, ...], "scores": {dim: value-or-None}}.

    A behavioral score of null (or any behavioral score while the profile is
    pending) means the dimension is unavailable: the remaining weights are
    scaled proportionally to sum to 100% and the result is labelled
    provisional. Nothing is substituted for the missing dimension. The other
    three dimensions must be numeric as before.
    """
    if not isinstance(scores, dict):
        raise ValueError("scores must be an object")
    unavailable = []
    values = {}
    for dim in WEIGHTS:
        value = scores.get(dim)
        if dim == "behavioral" and (behavioral_pending or ("behavioral" in scores and value is None)):
            unavailable.append(dim)
            values[dim] = None
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"missing or non-numeric score '{dim}'")
        if not 0 <= value <= 100:
            raise ValueError(f"score '{dim}' must be finite and between 0 and 100")
        values[dim] = value
    # Scores and documented percentage weights are decimal quantities.
    # Binary float summation can turn 59.5 into 59.49999999999999 and drop
    # an otherwise valid result into the lower verdict band.
    weights = {dim: Fraction(str(w)) for dim, w in WEIGHTS.items() if dim not in unavailable}
    scale = sum(weights.values())
    total = sum(Fraction(str(values[dim])) * w for dim, w in weights.items()) / scale
    return {
        "score": int(total + Fraction(1, 2)),
        "provisional": bool(unavailable),
        "weights": {dim: round(float(w / scale), 4) for dim, w in weights.items()},
        "unavailable": unavailable,
        "scores": values,
    }


def band(score: int) -> str:
    for floor, name in BANDS:
        if score >= floor:
            return name
    return "Poor Fit"


RANKING_HISTORY_MAX = 5
INFORMATIVE_FACTS = ("work_arrangement", "cities", "country", "night_shift", "pakistan_eligibility")
EVIDENCE_LABELS = {
    "ats_page": "employer ATS page",
    "employer_page": "employer site",
    "aggregator_page": "aggregator page (FreeHire or another board)",
    "unclassified_page": "page on an unclassified host",
}
DATE_SOURCE_LABELS = {
    "posting": "date from the posting page",
    "aggregator": "aggregator date",
    "search_result": "search-result date (unconfirmed)",
}


def _open_conflict(conflicts: list, field: str):
    return next((c for c in conflicts if c.get("field") == field and c.get("status") == "unresolved"), None)


def record_conflict(conflicts: list, field: str, values: list, today: str) -> None:
    """Add (or extend) an unresolved conflict for `field` holding every source's
    own value. A conflict already resolved with all of these values on record
    is not reopened: the earlier decision stands and stays in the audit trail."""
    for c in conflicts:
        if c.get("field") == field and c.get("status") == "resolved" and all(
                any(job_facts.same_value(x.get("value"), v["value"]) for x in c.get("values", [])) for v in values):
            return
    conflict = _open_conflict(conflicts, field)
    if conflict is None:
        conflict = {"field": field, "status": "unresolved", "detected": today, "values": [], "resolution": None}
        conflicts.append(conflict)
    for v in values:
        if not any(x.get("source") == v["source"] and job_facts.same_value(x.get("value"), v["value"])
                   for x in conflict["values"]):
            conflict["values"].append(v)


def merge_facts_audited(entry: dict, new: dict, new_evidence: dict, today: str):
    """Merge new facts into the stored ones without overwriting a stored fact.

    A new value fills a null. The same value changes nothing. A different value
    never replaces the stored one: both are kept, each with its source, in an
    unresolved conflict (`facts_conflicts`) until `rank_state.py resolve` records
    a decision. A source-level disagreement noted by the extractor is recorded
    the same way. Returns (merged facts, evidence, conflicts)."""
    stored = job_facts.entry_facts(entry)
    evidence = dict(entry.get("facts_evidence") or {})
    conflicts = [dict(c, values=[dict(v) for v in c.get("values", [])]) for c in entry.get("facts_conflicts") or []
                 if isinstance(c, dict)]
    merged = dict(stored)
    for field in job_facts.FACT_FIELDS:
        value = new.get(field)
        source = new_evidence.get(field) or job_facts.UNSOURCED
        if value is None:
            continue
        if stored[field] is None:
            merged[field] = value
            evidence[field] = source
        elif job_facts.same_value(stored[field], value):
            evidence.setdefault(field, source)
        else:
            record_conflict(conflicts, field, [
                {"source": evidence.get(field) or "recorded earlier", "value": stored[field], "role": "kept"},
                {"source": source, "value": value, "role": "proposed"}], today)
    for field, text in new_evidence.items():
        values = job_facts.parse_conflict_evidence(text)
        if values:
            record_conflict(conflicts, field, values, today)
            evidence.pop(field, None)
    return merged, evidence, conflicts


def unresolved_fields(conflicts: list) -> set:
    return {c["field"] for c in conflicts if c.get("status") == "unresolved"}


def resolve_location(result: dict, entry: dict, today: date) -> dict:
    """The stored location verdict, from structured facts and the agent's call.

    The stricter of the two wins (PASS < UNVERIFIED < FLAG < FAIL). A PASS is
    accepted only when it is supported: a stated place, work arrangement,
    Pakistan-hiring basis and working hours, each with a recorded source
    (`job_facts.pass_support`). An agent's bare PASS, a PASS resting on facts
    with no evidence, and a PASS resting on a fact that is in conflict all
    become UNVERIFIED with what is missing listed. Stricter agent verdicts are
    kept as they are; with no information at all the verdict is UNVERIFIED.
    """
    agent = result.get("location_verdict") or None
    # A stored verdict counts as an earlier assertion only when it predates the
    # structured record (no basis) or was itself an agent assertion. One this
    # tool derived is never fed back in as if an agent had said it: that made a
    # re-rank change its own basis.
    legacy = entry_location_verdict(entry)
    if entry.get("location_basis") not in (None, "agent_assertion_without_facts", "unsupported_agent_pass"):
        legacy = None
    asserted = agent or (legacy if legacy in LOCATION_VERDICTS else None)
    new = job_facts.validate_facts(result["facts"]) if result.get("facts") is not None else {}
    new_evidence = {k: v for k, v in (result.get("facts_evidence") or {}).items() if isinstance(v, str)}
    merged, evidence, conflicts = merge_facts_audited(entry, new, new_evidence, today.isoformat())
    identity = result.get("identity")
    if isinstance(identity, dict) and identity.get("consistent") is False:
        values = [{"source": "board_company_field", "value": identity.get("company_field")},
                  {"source": "posting_slug", "value": identity.get("slug_company_token")}]
        if identity.get("description_mentions_company"):
            values.append({"source": "posting_text", "value": identity.get("company_field")})
        record_conflict(conflicts, "company", [v for v in values if v["value"]], today.isoformat())

    conflicted = unresolved_fields(conflicts)
    effective = {name: (None if name in conflicted else value) for name, value in merged.items()}
    conflict_notes = [f"conflicting {name}: see facts_conflicts" for name in sorted(conflicted) if name in job_facts.FACT_FIELDS]
    out = {"facts": merged, "evidence": evidence, "conflicts": conflicts}

    if any(effective[name] is not None for name in INFORMATIVE_FACTS) or conflict_notes:
        evaluated = job_facts.evaluate_location(effective)
        verdict = job_facts.merge_verdicts(asserted, evaluated["verdict"])
        reasons = list(evaluated["reasons"])
        unverified = list(evaluated["unverified"]) + conflict_notes
        if asserted and job_facts.SEVERITY[asserted] > job_facts.SEVERITY[evaluated["verdict"]]:
            reasons.append(f"scoring agent reported {asserted}")
        if verdict == "PASS":
            problems = job_facts.pass_support(effective, evidence)
            if problems:
                verdict = "UNVERIFIED"
                unverified += problems
                reasons.append("PASS withheld: the facts behind it lack support")
        elif conflict_notes and verdict == "PASS":
            verdict = "UNVERIFIED"
        out.update(verdict=verdict, basis="structured_facts", reasons=reasons, unverified=unverified)
        return out
    if asserted == "PASS":
        out.update(verdict="UNVERIFIED", basis="unsupported_agent_pass",
                   reasons=["PASS withheld: the scoring agent gave no supporting location, arrangement or eligibility facts"],
                   unverified=["city", "work arrangement", "working hours", "Pakistan hiring eligibility"])
    elif asserted:
        out.update(verdict=asserted, basis="agent_assertion_without_facts", reasons=[], unverified=[])
    else:
        out.update(verdict="UNVERIFIED", basis="no_information", reasons=[],
                   unverified=["city", "work arrangement", "working hours", "Pakistan hiring eligibility"])
    return out


def validate_extras(result: dict) -> dict:
    """Optional verification fields an agent may return alongside its scores."""
    from job_verify import DATE_SOURCES, EVIDENCE_VALUES, VERIFICATION_VALUES

    out = {}
    for name, allowed in (("verification", VERIFICATION_VALUES), ("date_source", DATE_SOURCES),
                          ("evidence", EVIDENCE_VALUES)):
        value = result.get(name)
        if value is None:
            continue
        if value not in allowed:
            raise ValueError(f"unknown {name} {value!r}; expected one of {', '.join(allowed)}")
        out[name] = value
    notes = result.get("facts_evidence")
    if notes is not None:
        if not isinstance(notes, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in notes.items()):
            raise ValueError("facts_evidence must map field names to short strings")
        out["facts_evidence"] = {k: v[:160] for k, v in notes.items()}
    return out


def ranking_snapshot(entry: dict, today: date) -> dict:
    return {
        "date": today.isoformat(),
        "score": entry["rank_score"],
        "verdict": entry["rank_verdict"],
        "provisional": entry["rank_provisional"],
        "scores": entry["rank_scores"],
        "weights": entry["rank_weights"],
        "unavailable": entry["rank_unavailable"],
        "location_verdict": entry["location_verdict"],
        "language_gate": entry["language_gate"],
    }


def salary_text(entry: dict) -> str | None:
    low, high = entry.get("salary_min"), entry.get("salary_max")
    if low is None and high is None:
        return None
    amount = f"{low:,}" if low == high else f"{low:,}-{high:,}"
    currency, period = entry.get("salary_currency"), entry.get("salary_period")
    text = " ".join(p for p in (currency, amount) if p) + (f"/{period}" if period else "")
    if not currency or not period:
        text += " (" + " and ".join(n for n, v in (("currency", currency), ("period", period)) if not v) + " not stated)"
    return text


def years_text(entry: dict) -> str | None:
    low, high = entry.get("years_required_min"), entry.get("years_required_max")
    if low is None:
        return None
    return f"{low}+ years" if high is None else f"{low}-{high} years"


def verification_label(entry: dict) -> str:
    """Say what was verified and where. Aggregator evidence never reads as an
    employer-site check."""
    verification = entry.get("verification")
    if not verification:
        return "not verified"
    evidence = entry.get("evidence")
    if not evidence and isinstance(entry.get("url"), str):
        evidence = evidence_kind(entry["url"])
    where = EVIDENCE_LABELS.get(evidence, "unknown page type")
    if verification == "verified":
        if evidence in EMPLOYER_EVIDENCE:
            return f"verified on the employer's page ({where})"
        if evidence == "aggregator_page":
            return "verified on an aggregator only; the employer's own site was NOT checked"
        return f"verified on {where}; not shown to be the employer's site"
    return f"{verification} ({where})"


def job_row(key: str, entry: dict) -> dict:
    """Everything one report row needs, from the stored entry alone."""
    return {
        "key": key,
        "title": entry.get("title"),
        "company": entry.get("company"),
        "location": entry.get("location") if entry.get("location") not in ("PASS", "FAIL", "FLAG") else None,
        "url": entry.get("url"),
        "score": entry.get("rank_score"),
        "verdict": entry.get("rank_verdict"),
        "provisional": bool(entry.get("rank_provisional")),
        "scores": entry.get("rank_scores") or {},
        "weights": entry.get("rank_weights") or {},
        "location_verdict": entry.get("location_verdict"),
        "location_basis": entry.get("location_basis"),
        "location_reasons": entry.get("location_reasons") or [],
        "location_unverified": entry.get("location_unverified") or [],
        "language_gate": entry.get("language_gate"),
        "language_note": entry.get("language_note"),
        "deadline": entry.get("deadline"),
        "posted_date": entry.get("posted_date"),
        "salary": salary_text(entry),
        "work_arrangement": entry.get("work_arrangement"),
        "employment_type": entry.get("employment_type"),
        "seniority": entry.get("seniority"),
        "years_required": years_text(entry),
        "pakistan_eligibility": entry.get("pakistan_eligibility"),
        "working_hours": entry.get("working_hours"),
        "verification": entry.get("verification"),
        "evidence": entry.get("evidence"),
        "date_source": entry.get("date_source"),
        "verification_label": verification_label(entry),
        "strengths": entry.get("strengths", []),
        "gaps": entry.get("gaps", []),
        "guard": entry.get("guard"),
        "scrape_status": entry.get("scrape_status"),
        "scrape_fit": entry.get("fit"),
        "conflicts": [c for c in entry.get("facts_conflicts") or [] if isinstance(c, dict) and c.get("status") == "unresolved"],
        "urgent": False,
    }


def is_vetoed(row: dict) -> bool:
    return row.get("location_verdict") == "FAIL" or row.get("language_gate") == "FAIL"


def needs_manual_verification(row: dict) -> bool:
    return (row.get("location_verdict") in ("UNVERIFIED", "FLAG") or bool(row.get("conflicts"))) and not is_vetoed(row)


def _dash(value) -> str:
    return "n/a" if value in (None, "", []) else str(value)


def veto_reasons(row: dict) -> list[str]:
    reasons = []
    if row.get("location_verdict") == "FAIL":
        reasons.append("location FAIL: " + ("; ".join(row.get("location_reasons") or []) or "see location notes"))
    if row.get("language_gate") == "FAIL":
        reasons.append("language FAIL: " + (row.get("language_note") or "a required language is not declared"))
    return reasons


def render_report(ranked: list, vetoed: list, today: date) -> str:
    """Markdown for Step 5. Every job shows its score, the four dimensions
    (behavioral n/a while the profile is pending), the location verdict, the
    structured facts, what was verified and where, and why it ranked."""
    lines = [f"## Job Ranking - {today.isoformat()}", ""]
    provisional = [r for r in ranked + vetoed if r["provisional"]]
    if provisional:
        lines += [
            "> **Provisional scores.** Behavioral fit is unavailable (the behavioral profile is incomplete), "
            "so these scores use only technical, experience and career alignment, with their weights scaled to 100%. "
            "Completing the behavioral profile restores the configured weights.",
            "",
        ]
    lines += [
        "> Triage scores from posting text only. `/apply` re-evaluates with company research before anything is drafted.",
        "",
    ]

    def table(rows):
        out = ["| # | Score | Fit | Title | Company | Tech | Exp | Behav | Career | Location | Salary | Arrangement | Required exp | Verification |",
               "|---|-------|-----|-------|---------|------|-----|-------|--------|----------|--------|-------------|--------------|--------------|"]
        for i, r in enumerate(rows, 1):
            s = r["scores"]
            fit = r["verdict"] + (" (provisional)" if r["provisional"] else "")
            link = f"[{r['title']}]({r['url']})" if r.get("url") else str(r["title"])
            out.append(
                f"| {i} | {r['score']} | {fit} | {link} | {r['company']} | {_dash(s.get('technical'))} | "
                f"{_dash(s.get('experience'))} | {_dash(s.get('behavioral'))} | {_dash(s.get('career'))} | "
                f"{r['location_verdict']} | {_dash(r['salary'])} | {_dash(r['work_arrangement'])} | "
                f"{_dash(r['years_required'])} | {r['verification_label']} |")
        return out

    lines += ["### Ranked"] + (table(ranked) if ranked else ["No jobs ranked."]) + [""]

    def detail(r):
        marks = []
        if r["guard"] not in (None, "clean"):
            marks.append("⚠ posting guard flagged")
        head = f"**{r['title']} at {r['company']}** - {r['score']} {r['verdict']}" + (" (provisional)" if r["provisional"] else "")
        out = [head + (" " + " ".join(marks) if marks else "")]
        out.append(f"- Location: **{r['location_verdict']}**" + (
            f" - {'; '.join(r['location_reasons'])}" if r["location_reasons"] else "") + (
            f"; still to verify: {', '.join(r['location_unverified'])}" if r["location_unverified"] else "") + (
            " (agent assertion, no structured evidence)" if r["location_basis"] == "agent_assertion_without_facts" else ""))
        facts = [f"{label}: {value}" for label, value in (
            ("salary", r["salary"]), ("arrangement", r["work_arrangement"]), ("employment", r["employment_type"]),
            ("seniority", r["seniority"]), ("required experience", r["years_required"]),
            ("Pakistan hiring", r["pakistan_eligibility"]), ("hours", r["working_hours"])) if value]
        missing = [label for label, value in (
            ("salary", r["salary"]), ("arrangement", r["work_arrangement"]), ("required experience", r["years_required"]),
            ("Pakistan hiring", r["pakistan_eligibility"])) if not value]
        out.append("- Stated: " + ("; ".join(facts) if facts else "nothing structured") +
                   ("  |  Not stated: " + ", ".join(missing) if missing else ""))
        date_note = DATE_SOURCE_LABELS.get(r["date_source"], "date source not recorded")
        out.append(f"- Verification: {r['verification_label']}; posted {_dash(r['posted_date'])} ({date_note})")
        out += [f"- Strength: {b}" for b in r["strengths"]] + [f"- Gap: {b}" for b in r["gaps"]]
        for reason in veto_reasons(r):
            out.append(f"- Veto: {reason}")
        return out

    if ranked:
        lines += ["### Why each job ranked where it did"]
        for r in ranked:
            lines += detail(r) + [""]
    if vetoed:
        lines += ["### Excluded (veto)"]
        for r in vetoed:
            lines += detail(r) + [""]
    conflicted = [r for r in ranked + vetoed if r.get("conflicts")]
    if conflicted:
        lines += ["### Conflicting information (unresolved)"]
        for r in conflicted:
            for c in r["conflicts"]:
                versions = "; ".join(f"{v.get('value')} ({v.get('source')})" for v in c["values"])
                lines.append(f"- {r['title']} at {r['company']}, **{c['field']}**: {versions}. "
                             f"Nothing was overwritten; decide with `rank_state.py resolve`.")
        lines.append("")
    manual = [r for r in ranked if needs_manual_verification(r)]
    if manual:
        lines += ["### Requires manual verification"]
        for r in manual:
            todo = (r["location_unverified"] or ["location is conditional"]) + (
                [f"conflicting {c['field']}" for c in r.get("conflicts", [])])
            lines.append(f"- {r['title']} at {r['company']}: {', '.join(todo)}")
        lines.append("")
    return "\n".join(lines)


def cmd_apply(args) -> int:
    doc, seen = load_state(args.state)
    today = args.today
    now = args.now
    args.behavioral_pending = behavioral_profile_pending(args.behavioral_profile)
    try:
        results = json.loads(Path(args.results).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        sys.exit(f"cannot read results file {args.results}: {exc}")
    if isinstance(results, dict):
        results = results.get("results", [])
    if not isinstance(results, list):
        sys.exit("results file must be a JSON array of scoring objects")

    rows, expired, unreachable, gave_up, errors = [], [], [], [], []
    for result in results:
        if not isinstance(result, dict):
            errors.append({"key": None, "error": "result is not an object"})
            continue
        key = result.get("key")
        entry = seen.get(key) if isinstance(key, str) else None
        if entry is None:
            errors.append({"key": key, "error": "no such key in seen_jobs.json"})
            continue

        # A missing status is a score, as it always was; a misspelt one is an
        # error rather than a fall-through that reports a "missing score".
        status = result.get("status", "scored")
        if status not in AGENT_STATUSES:
            errors.append(
                {"key": key, "error": f"unknown status {status!r}; expected one of {', '.join(AGENT_STATUSES)}"}
            )
            continue

        if status == "unreachable":
            # A stored deadline that has already passed is positive evidence the
            # posting is closed, whatever the fetch did: expire it, as the scored
            # path and rule 6 would, instead of retrying it and later listing it
            # as possibly live.
            deadline = parse_iso(entry.get("deadline"))
            if deadline is not None and deadline < today:
                entry["status"] = "expired"
                for field in (*RETRY_FIELDS, "expired_reason"):
                    entry.pop(field, None)
                expired.append(
                    {"key": key, "title": entry.get("title"), "company": entry.get("company"), "url": entry.get("url")}
                )
                continue

            previous = entry.get("fetch_attempts")
            valid = isinstance(previous, int) and not isinstance(previous, bool)
            attempts = (previous if valid else 0) + 1
            first = parse_timestamp(entry.get("first_unreachable")) or now
            # Plain, bounded text: it is shown in the report, never acted on.
            error = " ".join(str(result.get("fetch_error") or "").split())[:FETCH_ERROR_MAX]
            entry["fetch_attempts"] = attempts
            entry["first_unreachable"] = first.strftime(TIMESTAMP)
            if error:
                entry["last_fetch_error"] = error
            row = {
                "key": key,
                "title": entry.get("title"),
                "company": entry.get("company"),
                "url": entry.get("url"),
                "fetch_attempts": attempts,
                "last_fetch_error": entry.get("last_fetch_error"),
            }
            if attempts >= UNREACHABLE_MAX_ATTEMPTS and now - first >= UNREACHABLE_MIN_SPAN:
                # The retry fields stay on the entry as its history; `--all`
                # can still revive it, like any other expired entry.
                entry["status"] = "expired"
                entry["expired_reason"] = "unreachable"
                gave_up.append(row)
            else:
                entry["status"] = "unreachable"
                unreachable.append(row)
            continue

        if status == "expired":
            entry["status"] = "expired"
            for field in (*RETRY_FIELDS, "expired_reason"):
                entry.pop(field, None)
            expired.append(
                {"key": key, "title": entry.get("title"), "company": entry.get("company"), "url": entry.get("url")}
            )
            continue

        try:
            scored = score_result(result.get("scores") or {}, behavioral_pending=args.behavioral_pending)
        except ValueError as exc:
            errors.append({"key": key, "error": str(exc)})
            continue
        score = scored["score"]
        bad_gate = next(
            (
                (f, allowed)
                for f, allowed in (("location_verdict", LOCATION_VERDICTS), ("language_gate", GATE_VERDICTS))
                if result.get(f) and result[f] not in allowed
            ),
            None,
        )
        if bad_gate:
            field, allowed = bad_gate
            errors.append({"key": key, "error": f"unknown {field} {result[field]!r}; expected one of {', '.join(allowed)}"})
            continue
        try:
            location = resolve_location(result, entry, today)
            extras = validate_extras(result)
        except ValueError as exc:
            errors.append({"key": key, "error": str(exc)})
            continue

        # A missing deadline from the fresh fetch is not a correction to the
        # stored date. Scored keys are excluded from the later sweep, so apply
        # must retire a passed deadline before updating any ranking metadata.
        parsed = parse_iso(result.get("deadline") or entry.get("deadline"))
        if parsed is not None and parsed < today:
            entry["status"] = "expired"
            for field in (*RETRY_FIELDS, "expired_reason"):
                entry.pop(field, None)  # fetched after all: closed on its deadline
            if result.get("deadline"):
                entry["deadline"] = result["deadline"]
            expired.append(
                {"key": key, "title": entry.get("title"), "company": entry.get("company"), "url": entry.get("url")}
            )
            continue

        if entry.get("location") in ("PASS", "FAIL", "FLAG"):
            entry.pop("location", None)  # legacy verdict, never a place
        for field in (*RETRY_FIELDS, "expired_reason"):
            entry.pop(field, None)  # fetched after all: the retry history is moot
        # The scrape's own decision is history: keep it before /rank changes `status`.
        if "scrape_status" not in entry and entry.get("status") in ("new", "skipped"):
            entry["scrape_status"] = entry["status"]
        previous_ranking = entry.get("ranking")
        entry["status"] = "ranked"
        entry["rank_score"] = score
        entry["rank_verdict"] = band(score)
        entry["rank_date"] = today.isoformat()
        entry["rank_provisional"] = scored["provisional"]
        entry["rank_scores"] = scored["scores"]
        entry["rank_weights"] = scored["weights"]
        entry["rank_unavailable"] = scored["unavailable"]
        entry["location_verdict"] = location["verdict"]
        entry["location_basis"] = location["basis"]
        entry["location_reasons"] = location["reasons"]
        entry["location_unverified"] = location["unverified"]
        for name in job_facts.FACT_FIELDS:
            entry[name] = location["facts"][name]
        for name, value in extras.items():
            if name != "facts_evidence":  # the audited, merged evidence below replaces it
                entry[name] = value
        entry["facts_evidence"] = location["evidence"]
        entry["facts_conflicts"] = location["conflicts"]
        if entry.get("verification") and not entry.get("evidence") and isinstance(entry.get("url"), str):
            entry["evidence"] = evidence_kind(entry["url"])
        entry["language_gate"] = result.get("language_gate") or "PASS"
        if entry["language_gate"] == "PASS":
            entry.pop("language_note", None)
        else:
            entry["language_note"] = result.get("language_note")
        # Absence is not a correction: a fetch that degraded to a listing page
        # returns no deadline, and blanking a stored one would erase a real
        # date and make the entry immortal to rule 6's sweep.
        if result.get("deadline"):
            entry["deadline"] = result["deadline"]
        for field in ("strengths", "gaps"):
            value = result.get(field)
            if isinstance(value, list):
                entry[field] = [str(b) for b in value][:3]
        # The scoring agent's posting_guard verdict line ("clean" or the ⚠ line).
        # Additive and optional: an agent on an older prompt returns none, and
        # nothing is written. Stored so a later reader can see why a row carried
        # a marker without re-fetching the posting.
        # Normalised so Step 5's "anything other than clean" rule holds whether
        # the agent returned "clean" or the gate's first line verbatim: any clean
        # verdict (with or without its context parenthetical) stores as "clean";
        # a ⚠ verdict stores without the "posting_guard:" prefix. A rescoring
        # result without a guard drops a stale one - absence means "not run",
        # and last run's verdict would mislabel this run's fetch.
        guard = result.get("guard")
        if isinstance(guard, str) and guard.strip():
            text = guard.strip()
            if text.lower().startswith("posting_guard:"):
                text = text[len("posting_guard:"):].strip()
            entry["guard"] = "clean" if text.lower().startswith("clean") else text[:200]
        else:
            entry.pop("guard", None)

        # The ranking decision is its own record, apart from the scrape history
        # (`status`/`fit`/`scrape_status`). A re-rank that changes nothing adds
        # no history; one that changes something keeps the previous decision.
        snapshot = ranking_snapshot(entry, today)
        entry["ranking"] = snapshot
        if isinstance(previous_ranking, dict) and previous_ranking != snapshot:
            history = [h for h in entry.get("ranking_history", []) if isinstance(h, dict)]
            if previous_ranking not in history:
                history.append(previous_ranking)
            entry["ranking_history"] = history[-RANKING_HISTORY_MAX:]

        row = job_row(key, entry)
        row["urgent"] = bool(parsed and today <= parsed <= today + timedelta(days=URGENT_DAYS))
        rows.append(row)

    if not args.dry_run:
        save_state(args.state, doc)

    rows.sort(key=lambda r: (r["score"], r["urgent"]), reverse=True)
    vetoed = [r for r in rows if is_vetoed(r)]
    ranked = [r for r in rows if not is_vetoed(r)]
    print(
        json.dumps(
            {
                "ranked": ranked,
                "vetoed": vetoed,
                "expired": expired,
                "unreachable": unreachable,
                "gave_up": gave_up,
                "errors": errors,
                "written": not args.dry_run,
                "needs_verification": [r["key"] for r in rows if needs_manual_verification(r)],
                "report": render_report(ranked, vetoed, today),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 1 if errors else 0


MIGRATION_FIELDS = job_facts.FACT_FIELDS + ("verification", "date_source", "evidence")


def migrate_entry(entry: dict, history: dict | None) -> list[str]:
    """Bring one stored entry up to the current schema without changing what it
    says. Missing structured fields become explicit nulls (never inferred);
    `scrape_status` comes from the supplied pre-rank history or, for an entry
    /rank has not touched, from its current status. Returns the fields added."""
    added = []
    for name in MIGRATION_FIELDS:
        if name not in entry:
            entry[name] = None
            added.append(name)
    if entry.get("verification") and not entry.get("evidence") and isinstance(entry.get("url"), str):
        # Deterministic from the URL's host: the same classification a fresh verification records.
        entry["evidence"] = evidence_kind(entry["url"])
        added.append("evidence")
    if "scrape_status" not in entry:
        origin = (history or {}).get("status") if isinstance(history, dict) else None
        if origin not in ("new", "skipped"):
            origin = entry.get("status") if entry.get("status") in ("new", "skipped") else None
        entry["scrape_status"] = origin  # null when the original decision was not recorded
        added.append("scrape_status")
    if entry.get("location_verdict") and "location_basis" not in entry:
        entry["location_basis"] = "agent_assertion_without_facts"
        added.append("location_basis")
    return added


def cmd_migrate(args) -> int:
    """Backfill the structured fields on old entries. Writes a timestamped
    backup of the state file first; `--write` is required to change anything."""
    import shutil

    doc, seen = load_state(args.state)
    history = {}
    if args.history_from:
        history = load_state(args.history_from)[1]
    changed, fields_added = 0, 0
    for key, entry in seen.items():
        if not isinstance(entry, dict):
            continue
        added = migrate_entry(entry, history.get(key))
        if added:
            changed += 1
            fields_added += len(added)
    backup = None
    if args.write and changed:
        backup = args.state.with_name(f"{args.state.name}.bak-{args.now.strftime('%Y%m%dT%H%M%SZ')}")
        shutil.copy2(args.state, backup)
        save_state(args.state, doc)
    print(json.dumps({"entries": len(seen), "entries_changed": changed, "fields_added": fields_added,
                      "backup": str(backup) if backup else None, "written": bool(args.write and changed)},
                     indent=2, ensure_ascii=False))
    return 0


def backup_state(path: Path, now: datetime) -> Path:
    import shutil

    backup = path.with_name(f"{path.name}.bak-{now.strftime('%Y%m%dT%H%M%SZ')}")
    shutil.copy2(path, backup)
    return backup


def cmd_resolve(args) -> int:
    """Record a decision on one unresolved fact conflict.

    Nothing is deleted: every source's value stays on the conflict, which gains
    a `resolution` (chosen value, reason, who decided, when). The chosen value
    becomes the fact, with evidence naming the decision, and the location
    verdict is recomputed. The state is backed up first."""
    doc, seen = load_state(args.state)
    entry = seen.get(args.key)
    if not isinstance(entry, dict):
        raise ValueError(f"no entry {args.key!r}")
    if not args.reason or not args.reason.strip():
        raise ValueError("resolve needs a --reason: a decision with no reason cannot be audited")
    conflicts = entry.get("facts_conflicts") or []
    conflict = next((c for c in conflicts if c.get("field") == args.field and c.get("status") == "unresolved"), None)
    if conflict is None:
        raise ValueError(f"{args.key!r} has no unresolved conflict on {args.field!r}")
    try:
        value = json.loads(args.value)
    except json.JSONDecodeError as exc:
        raise ValueError(f"--value must be JSON (quote strings): {exc}") from exc
    if args.field in job_facts.FACT_FIELDS:
        job_facts.validate_facts({args.field: value})
    backup = backup_state(args.state, args.now) if args.write else None
    conflict["status"] = "resolved"
    conflict["resolution"] = {"value": value, "reason": args.reason.strip(), "decided_by": args.decided_by,
                              "date": args.today.isoformat()}
    if args.field in job_facts.FACT_FIELDS:
        entry[args.field] = value
        evidence = dict(entry.get("facts_evidence") or {})
        evidence[args.field] = f"resolved by {args.decided_by}: {args.reason.strip()}"
        entry["facts_evidence"] = evidence
        location = resolve_location({}, entry, args.today)
        for name in ("verdict", "basis", "reasons", "unverified"):
            entry[f"location_{name}"] = location[name]
    if args.write:
        save_state(args.state, doc)
    print(json.dumps({"key": args.key, "field": args.field, "resolution": conflict["resolution"],
                      "location_verdict": entry.get("location_verdict"), "backup": str(backup) if backup else None,
                      "written": bool(args.write)}, indent=2, ensure_ascii=False))
    return 0


def audit_state(seen: dict) -> list:
    """Integrity problems in the stored state ([] when sound). Read-only."""
    from job_verify import DATE_SOURCES, EVIDENCE_VALUES, VERIFICATION_VALUES, canonical_url

    problems, urls = [], {}

    def bad(key, text):
        problems.append({"key": key, "problem": text})

    for key, entry in seen.items():
        if not isinstance(entry, dict):
            bad(key, "entry is not an object")
            continue
        url = entry.get("url")
        if isinstance(url, str):
            other = urls.setdefault(canonical_url(url), key)
            if other != key:
                bad(key, f"same canonical URL as {other}")
        if entry.get("verification") not in (None, *VERIFICATION_VALUES):
            bad(key, "invalid verification value")
        if entry.get("date_source") not in (None, *DATE_SOURCES):
            bad(key, "invalid date_source")
        if entry.get("evidence") not in (None, *EVIDENCE_VALUES):
            bad(key, "invalid evidence value")
        try:
            job_facts.validate_facts({n: entry[n] for n in job_facts.FACT_FIELDS if n in entry})
        except ValueError as exc:
            bad(key, f"invalid fact: {exc}")
        for c in entry.get("facts_conflicts") or []:
            malformed = not isinstance(c, dict) or c.get("status") not in ("unresolved", "resolved") or (
                c.get("status") == "unresolved" and len(c.get("values", [])) < 2)
            if malformed:
                bad(key, f"malformed conflict record: {c!r}"[:120])
            elif c.get("status") == "resolved" and not (c.get("resolution") or {}).get("reason"):
                bad(key, f"conflict on {c.get('field')} resolved without a recorded reason")
        if entry.get("status") != "ranked":
            continue
        score = entry.get("rank_score")
        if not isinstance(score, int) or isinstance(score, bool) or not 0 <= score <= 100:
            bad(key, f"rank_score {score!r} is not an integer 0-100")
        elif entry.get("rank_verdict") != band(score):
            bad(key, f"rank_verdict {entry.get('rank_verdict')!r} does not match score {score}")
        verdict = entry.get("location_verdict")
        if verdict not in LOCATION_VERDICTS:
            bad(key, f"location_verdict {verdict!r} is not valid")
        elif verdict == "PASS":
            if entry.get("location_basis") != "structured_facts":
                bad(key, "PASS without a structured-facts basis")
            else:
                missing = job_facts.pass_support(
                    {n: (None if any(c.get("field") == n and c.get("status") == "unresolved"
                                     for c in entry.get("facts_conflicts") or []) else entry.get(n))
                     for n in job_facts.FACT_FIELDS}, entry.get("facts_evidence"))
                if missing:
                    bad(key, "PASS is not supported: " + "; ".join(missing))
        if entry.get("rank_provisional") and (entry.get("rank_scores") or {}).get("behavioral") is not None:
            bad(key, "provisional score still carries a behavioral value")
    return problems


def cmd_audit(args) -> int:
    _, seen = load_state(args.state)
    problems = audit_state(seen)
    print(json.dumps({"entries": len(seen), "problems": problems}, indent=2, ensure_ascii=False))
    return 1 if problems else 0


def cmd_report(args) -> int:
    """Render Step 5's report from stored ranking state (no scoring, no writes)."""
    _, seen = load_state(args.state)
    rows = []
    for key, entry in seen.items():
        if not isinstance(entry, dict) or entry.get("status") != "ranked":
            continue
        if not args.all_ranked and entry.get("rank_date") != args.today.isoformat():
            continue
        rows.append(job_row(key, entry))
    rows.sort(key=lambda r: r["score"] or 0, reverse=True)
    print(render_report([r for r in rows if not is_vetoed(r)], [r for r in rows if is_vetoed(r)], args.today))
    return 0


def _force_utf8_output() -> None:
    """Write UTF-8 whatever the host's default encoding is.

    A piped stdout on Windows defaults to the ANSI code page (cp1252 on most
    Western installs), so printing a company, title or file name outside it
    raised UnicodeEncodeError before the workflow saw any output.
    """
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)  # absent on a StringIO under test
        if reconfigure:
            reconfigure(encoding="utf-8")


def main() -> int:
    _force_utf8_output()
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--state", type=Path, default=STATE)
    common.add_argument("--today", type=date.fromisoformat, default=date.today())
    common.add_argument(
        "--now", type=parse_now, default=datetime.now(timezone.utc),
        help="date-time for the unreachable retry floor (default: now, UTC)",
    )

    common.add_argument(
        "--behavioral-profile", type=Path, default=None,
        help="behavioral profile file; while it carries a STATUS: PENDING marker, behavioral fit is "
             "unavailable and scores are provisional (default: the shipped 02 file, only for the real state file)",
    )

    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="command", required=True)

    cand = sub.add_parser("candidates", parents=[common], help="select the entries to score")
    cand.add_argument("--tracker", type=Path, default=TRACKER)
    cand.add_argument("--all", action="store_true", help="include every status, skipped included")
    cand.add_argument("--include-evidence", action="store_true",
                      help="also project status, scrape_status, scrape fit, verification, evidence and date_source")
    cand.add_argument("--focus", help="substring filter over title, company and stored fit notes")
    cand.add_argument("--limit", type=int, default=DEFAULT_LIMIT, help="0 for no cap")
    cand.set_defaults(func=cmd_candidates)

    sweep = sub.add_parser("sweep", parents=[common], help="rule 6's expiry pass, no fetch")
    sweep.add_argument("--write", action="store_true", help="persist the expiries")
    sweep.add_argument("--exclude", help="comma-separated keys re-scored this run")
    sweep.set_defaults(func=cmd_sweep)

    app = sub.add_parser("apply", parents=[common], help="write scoring results back and print the ranking")
    app.add_argument("--results", required=True, help="JSON array from the scoring agents")
    app.add_argument("--dry-run", action="store_true")
    app.set_defaults(func=cmd_apply)

    mig = sub.add_parser("migrate", parents=[common], help="backfill structured fields on old entries (backs up first)")
    mig.add_argument("--write", action="store_true", help="persist the migration (a backup is written first)")
    mig.add_argument("--history-from", type=Path, help="an earlier copy of the state file, to recover scrape_status")
    mig.set_defaults(func=cmd_migrate)

    res = sub.add_parser("resolve", parents=[common], help="record a decision on an unresolved fact conflict")
    res.add_argument("--key", required=True)
    res.add_argument("--field", required=True)
    res.add_argument("--value", required=True, help="the chosen value, as JSON")
    res.add_argument("--reason", required=True)
    res.add_argument("--decided-by", default="user")
    res.add_argument("--write", action="store_true", help="persist the decision (a backup is written first)")
    res.set_defaults(func=cmd_resolve)

    aud = sub.add_parser("audit", parents=[common], help="read-only integrity check of the stored state")
    aud.set_defaults(func=cmd_audit)

    rep = sub.add_parser("report", parents=[common], help="render the ranking report from stored state")
    rep.add_argument("--all-ranked", action="store_true", help="every ranked entry, not only today's")
    rep.set_defaults(func=cmd_report)

    args = ap.parse_args()
    # The shipped behavioral profile applies to the real state file only, so a
    # test or scratch state file is scored on exactly the dimensions it supplies.
    if args.behavioral_profile is None and Path(args.state).resolve() == STATE.resolve():
        args.behavioral_profile = BEHAVIORAL_PROFILE
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
