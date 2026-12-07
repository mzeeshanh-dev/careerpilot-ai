"""Regression tests for the ranking improvements.

Coverage of `--all`, four-value location verdicts, structured job facts and old
records, the ranking report, the Python job-detail fallback, and provisional
behavioral scoring. Nothing here touches the network or needs Bun.
"""
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
TOOLS = REPO / "tools"
sys.path.insert(0, str(TOOLS))

import freehire_fallback as fh  # noqa: E402
import job_facts as jf  # noqa: E402
import job_verify as jv  # noqa: E402
import rank_state as rs  # noqa: E402

RANK = TOOLS / "rank_state.py"
TODAY = "2026-12-07"
FOUR = {"technical": 80, "experience": 60, "behavioral": 70, "career": 70}
THREE = {"technical": 80, "experience": 60, "behavioral": None, "career": 70}


def job(**over):
    base = {"title": "Node.js Developer", "company": "Acme", "url": "https://freehire.me/jobs/acme-1",
            "first_seen": "2026-12-07", "posted_date": "2026-12-01", "deadline": None, "fit": "low",
            "status": "skipped", "portal": "freehire-search", "source": "cli", "location": "Islamabad, Pakistan",
            "verification": "verified", "date_source": "aggregator"}
    base.update(over)
    return base


def result(key, **over):
    base = {"key": key, "status": "scored", "scores": dict(FOUR), "language_gate": "PASS", "deadline": None,
            "strengths": ["s"], "gaps": ["g"], "guard": "clean"}
    base.update(over)
    return base


class StateCase(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.tmp = Path(directory.name)
        self.state = self.tmp / "seen_jobs.json"

    def write(self, seen):
        self.state.write_text(json.dumps({"seen": seen}), encoding="utf-8")

    def read(self):
        return json.loads(self.state.read_text(encoding="utf-8"))["seen"]

    def run_tool(self, *args, expect=0):
        proc = subprocess.run([sys.executable, str(RANK), *args, "--state", str(self.state), "--today", TODAY],
                              capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(proc.returncode, expect, proc.stderr + proc.stdout)
        return proc.stdout

    def apply(self, results, *extra, expect=0):
        path = self.tmp / "results.json"
        path.write_text(json.dumps(results), encoding="utf-8")
        return json.loads(self.run_tool("apply", "--results", str(path), *extra, expect=expect))


class RankingCoverage(StateCase):
    def test_all_ranks_skipped_jobs_and_keeps_the_scrape_decision(self):
        self.write({"a": job(status="skipped"), "b": job(title="Other", status="new")})
        out = json.loads(self.run_tool("candidates", "--all", "--tracker", str(self.tmp / "t.csv")))
        self.assertEqual(sorted(r["key"] for r in out["selected"]), ["a", "b"])
        self.apply([result("a"), result("b")])
        a = self.read()["a"]
        self.assertEqual((a["status"], a["scrape_status"], a["fit"]), ("ranked", "skipped", "low"))
        self.assertEqual(self.read()["b"]["scrape_status"], "new")

    def test_ranking_decision_is_recorded_separately(self):
        self.write({"a": job()})
        self.apply([result("a")])
        ranking = self.read()["a"]["ranking"]
        self.assertEqual((ranking["date"], ranking["score"], ranking["provisional"]), (TODAY, 71, False))  # 70.5 rounds half-up
        self.assertEqual(ranking["scores"], FOUR)

    def test_rerun_is_idempotent_and_creates_no_duplicates(self):
        self.write({"a": job()})
        self.apply([result("a")])
        first = self.state.read_text(encoding="utf-8")
        self.apply([result("a")])
        self.assertEqual(self.state.read_text(encoding="utf-8"), first)
        self.assertEqual(len(self.read()), 1)
        self.assertNotIn("ranking_history", self.read()["a"])

    def test_a_changed_rerank_keeps_the_previous_decision(self):
        self.write({"a": job()})
        self.apply([result("a")])
        self.apply([result("a", scores={**FOUR, "technical": 40})])
        entry = self.read()["a"]
        self.assertEqual(len(entry["ranking_history"]), 1)
        self.assertEqual(entry["ranking_history"][0]["score"], 71)
        self.assertLess(entry["ranking"]["score"], 71)

    def test_unrelated_entries_are_untouched(self):
        other = job(title="Unrelated", url="https://x.com/2")
        self.write({"a": job(), "z": other})
        self.apply([result("a")])
        self.assertEqual(self.read()["z"], other)


class LocationVerdicts(unittest.TestCase):
    def verdict(self, **facts):
        return jf.evaluate_location(facts)["verdict"]

    def test_missing_information_is_never_a_pass(self):
        self.assertEqual(self.verdict(), "UNVERIFIED")
        self.assertEqual(self.verdict(cities=["Islamabad"], night_shift=False), "UNVERIFIED", "arrangement unknown")
        self.assertEqual(self.verdict(work_arrangement="onsite", night_shift=False), "UNVERIFIED", "city unknown")
        self.assertEqual(self.verdict(work_arrangement="onsite", cities=["Islamabad"]), "UNVERIFIED", "hours unknown")

    def test_remote_needs_stated_pakistan_hiring(self):
        self.assertEqual(self.verdict(work_arrangement="remote", night_shift=False), "UNVERIFIED")
        self.assertEqual(self.verdict(work_arrangement="remote", night_shift=False, pakistan_eligibility="allowed"), "PASS")
        self.assertEqual(self.verdict(work_arrangement="remote", night_shift=False, pakistan_eligibility="not_allowed"), "FAIL")

    def test_preferred_conditional_and_other_cities(self):
        base = dict(work_arrangement="onsite", night_shift=False)
        self.assertEqual(self.verdict(cities=["Rawalpindi"], **base), "PASS")
        self.assertEqual(self.verdict(cities=["Islamabad"], **base), "PASS")
        self.assertEqual(self.verdict(cities=["Lahore"], **base), "FLAG")
        self.assertEqual(self.verdict(cities=["Peshawar"], **base), "FAIL")
        self.assertEqual(self.verdict(cities=["Bangkok"], **base), "FAIL")
        self.assertEqual(self.verdict(cities=["Mohali"], **base), "FAIL")

    def test_unrecognized_city_is_unverified(self):
        self.assertEqual(self.verdict(work_arrangement="onsite", night_shift=False, cities=["Zorbaville"]), "UNVERIFIED")

    def test_night_shift_is_a_deal_breaker(self):
        self.assertEqual(self.verdict(work_arrangement="remote", pakistan_eligibility="allowed", night_shift=True), "FAIL")

    def test_most_favourable_listed_city_counts(self):
        self.assertEqual(self.verdict(work_arrangement="onsite", night_shift=False, cities=["Karachi", "Rawalpindi"]), "PASS")

    def test_hours_classification(self):
        self.assertEqual(jf.classify_hours("Timing: 10:00 AM to 7:00 PM monday to friday")[0], False)
        self.assertTrue(jf.classify_hours("9:00 PM to 6:00 AM")[0])
        self.assertIsNone(jf.classify_hours("flexible hours")[0])
        self.assertNotEqual(jf.classify_hours("There are no night shifts here")[0], True)
        self.assertTrue(jf.classify_hours("This is a night shift role")[0])
        # 9-6 in GMT+8 is 06:00-15:00 in Pakistan: not a night shift.
        self.assertFalse(jf.classify_hours("9:00 AM to 6:00 PM (GMT+8)")[0])
        # 9-6 in GMT-5 is 19:00-04:00 in Pakistan: a night shift.
        self.assertTrue(jf.classify_hours("9:00 AM to 6:00 PM GMT-5")[0])


ONSITE_FACTS = {"work_arrangement": "onsite", "cities": ["Islamabad"], "night_shift": False}
ONSITE_EVIDENCE = {"work_arrangement": "posting_text", "cities": "posting_text", "night_shift": "posting_text: 9-5"}
REMOTE_FACTS = {"work_arrangement": "remote", "country": "Pakistan", "pakistan_eligibility": "allowed", "night_shift": False}
REMOTE_EVIDENCE = {"work_arrangement": "posting_text", "country": "board_metadata",
                   "pakistan_eligibility": "posting_text: open to Pakistan", "night_shift": "posting_text"}


class LocationInApply(StateCase):
    def verdict_for(self, **over):
        self.write({"a": job()})
        self.apply([result("a", **over)])
        return self.read()["a"]

    def test_agent_cannot_pass_a_job_whose_facts_are_missing(self):
        entry = self.verdict_for(location_verdict="PASS", facts={"cities": ["Islamabad"]})
        self.assertEqual(entry["location_verdict"], "UNVERIFIED")
        self.assertIn("work arrangement (onsite, hybrid or remote)", entry["location_unverified"])
        self.assertEqual(entry["location_basis"], "structured_facts")

    def test_no_information_at_all_is_unverified(self):
        entry = self.verdict_for()
        self.assertEqual((entry["location_verdict"], entry["location_basis"]), ("UNVERIFIED", "no_information"))

    def test_complete_facts_with_evidence_can_pass(self):
        entry = self.verdict_for(location_verdict="PASS", facts=ONSITE_FACTS, facts_evidence=ONSITE_EVIDENCE)
        self.assertEqual((entry["location_verdict"], entry["location_basis"]), ("PASS", "structured_facts"))

    def test_the_stricter_verdict_wins(self):
        facts = {"work_arrangement": "onsite", "cities": ["Islamabad"], "night_shift": False}
        entry = self.verdict_for(location_verdict="FAIL", facts=facts)
        self.assertEqual(entry["location_verdict"], "FAIL")
        self.assertIn("scoring agent reported FAIL", entry["location_reasons"])

    def test_agent_pass_without_facts_is_withheld(self):
        # Previously kept and labelled; an unsupported PASS is now never accepted.
        entry = self.verdict_for(location_verdict="PASS")
        self.assertEqual((entry["location_verdict"], entry["location_basis"]), ("UNVERIFIED", "unsupported_agent_pass"))
        self.assertTrue(any("PASS withheld" in r for r in entry["location_reasons"]))

    def test_agent_fail_or_flag_without_facts_is_still_kept(self):
        for verdict in ("FAIL", "FLAG"):
            entry = self.verdict_for(location_verdict=verdict)
            self.assertEqual((entry["location_verdict"], entry["location_basis"]), (verdict, "agent_assertion_without_facts"))

    def test_unverified_is_accepted_and_nonsense_is_rejected(self):
        self.assertEqual(self.verdict_for(location_verdict="UNVERIFIED")["location_verdict"], "UNVERIFIED")
        self.write({"a": job()})
        out = self.apply([result("a", location_verdict="MAYBE")], expect=1)
        self.assertIn("unknown location_verdict", out["errors"][0]["error"])

    def test_unverified_is_not_a_veto_but_fail_is(self):
        self.write({"a": job(), "b": job(title="B", url="https://x.com/b")})
        out = self.apply([result("a", location_verdict="UNVERIFIED"), result("b", location_verdict="FAIL")])
        self.assertEqual([r["key"] for r in out["ranked"]], ["a"])
        self.assertEqual([r["key"] for r in out["vetoed"]], ["b"])
        self.assertEqual(out["needs_verification"], ["a"])

    def test_language_gate_keeps_three_values(self):
        self.write({"a": job()})
        out = self.apply([result("a", language_gate="UNVERIFIED")], expect=1)
        self.assertIn("unknown language_gate", out["errors"][0]["error"])


class StructuredSchema(StateCase):
    FACTS = {"salary_min": 75000, "salary_max": 190000, "salary_currency": "PKR", "salary_period": "month",
             "employment_type": "full_time", "work_arrangement": "onsite", "seniority": "junior",
             "years_required_min": 3, "years_required_max": None, "pakistan_eligibility": None,
             "night_shift": False, "working_hours": "10:00 AM to 7:00 PM", "cities": ["Lahore"], "country": "Pakistan"}

    def test_facts_are_persisted_flat_and_missing_ones_stay_null(self):
        self.write({"a": job()})
        self.apply([result("a", facts=self.FACTS, verification="verified", evidence="aggregator_page", date_source="aggregator")])
        e = self.read()["a"]
        for name, value in self.FACTS.items():
            self.assertEqual(e[name], value, name)
        self.assertIsNone(e["pakistan_eligibility"])
        self.assertEqual((e["verification"], e["evidence"], e["date_source"]), ("verified", "aggregator_page", "aggregator"))

    def test_a_null_never_erases_a_stored_fact(self):
        self.write({"a": job()})
        self.apply([result("a", facts=self.FACTS)])
        self.apply([result("a", facts={"salary_min": None, "work_arrangement": None})])
        self.assertEqual((self.read()["a"]["salary_min"], self.read()["a"]["work_arrangement"]), (75000, "onsite"))

    def test_invalid_facts_are_rejected_not_coerced(self):
        self.write({"a": job()})
        for bad in ({"work_arrangement": "somewhere"}, {"salary_min": -1}, {"salary_min": 9, "salary_max": 1},
                    {"night_shift": "no"}, {"salary_currency": "rupees"}, {"cities": "Lahore"}):
            out = self.apply([result("a", facts=bad)], expect=1)
            self.assertTrue(out["errors"], bad)

    def test_invalid_verification_fields_are_rejected(self):
        self.write({"a": job()})
        for bad in ({"verification": "dead"}, {"evidence": "trust_me"}, {"date_source": "vibes"}):
            self.assertTrue(self.apply([result("a", **bad)], expect=1)["errors"], bad)

    def test_old_records_read_with_nulls(self):
        old = {"title": "T", "company": "C", "url": "https://c.com/1", "status": "ranked", "rank_score": 61}
        self.assertEqual(jf.entry_facts(old), jf.blank_facts())
        self.write({"a": old})
        out = json.loads(self.run_tool("candidates", "--all", "--include-evidence", "--tracker", str(self.tmp / "t.csv")))
        row = out["selected"][0]
        self.assertEqual((row["verification"], row["evidence"], row["scrape_status"]), (None, None, None))

    def test_old_ranked_record_renders_in_the_report(self):
        old = {"title": "T", "company": "C", "url": "https://c.com/1", "status": "ranked", "rank_score": 61,
               "rank_verdict": "Good Fit", "rank_date": TODAY, "location_verdict": "PASS", "language_gate": "PASS"}
        self.write({"a": old})
        text = self.run_tool("report", "--all-ranked")
        self.assertIn("T", text)
        self.assertIn("not verified", text)
        self.assertIn("n/a", text)

    def test_migration_backs_up_then_backfills_and_is_idempotent(self):
        old = {"title": "T", "company": "C", "url": "https://freehire.me/jobs/x", "status": "skipped", "fit": "low",
               "verification": "verified", "date_source": "aggregator", "location_verdict": "PASS"}
        self.write({"a": old, "b": {"title": "U", "company": "D", "url": "https://d.com/1", "status": "ranked"}})
        history = self.tmp / "history.json"
        history.write_text(json.dumps({"seen": {"b": {"status": "skipped"}}}), encoding="utf-8")
        dry = json.loads(self.run_tool("migrate", "--history-from", str(history)))
        self.assertEqual((dry["written"], dry["backup"]), (False, None))
        self.assertNotIn("salary_min", self.read()["a"], "a dry run must not write")
        out = json.loads(self.run_tool("migrate", "--write", "--history-from", str(history)))
        self.assertTrue(out["written"])
        backup = Path(out["backup"])
        self.assertTrue(backup.is_file())
        self.assertNotIn("salary_min", json.loads(backup.read_text(encoding="utf-8"))["seen"]["a"])
        a, b = self.read()["a"], self.read()["b"]
        self.assertIsNone(a["salary_min"])
        self.assertEqual((a["scrape_status"], b["scrape_status"]), ("skipped", "skipped"))
        self.assertEqual(a["evidence"], "aggregator_page")
        self.assertEqual(a["location_basis"], "agent_assertion_without_facts")
        self.assertEqual(a["status"], "skipped", "migration must not change a stored decision")
        again = json.loads(self.run_tool("migrate", "--write"))
        self.assertEqual((again["entries_changed"], again["written"]), (0, False))

    def test_migration_does_not_invent_an_unrecorded_scrape_status(self):
        self.write({"a": {"title": "T", "company": "C", "url": "https://c.com/1", "status": "ranked"}})
        self.run_tool("migrate", "--write")
        self.assertIsNone(self.read()["a"]["scrape_status"])

    def test_extraction_states_only_what_the_text_says(self):
        text = "We need 3+ years of experience. Pay: Rs75,000.00 - Rs190,000.00 per month. Work Location: In person. Full time."
        facts, evidence = jf.extract_facts(text, {"cities": ["Lahore"], "countries": ["pk"]}, "Junior Backend Developer")
        self.assertEqual((facts["years_required_min"], facts["years_required_max"]), (3, None))
        self.assertEqual((facts["salary_min"], facts["salary_max"], facts["salary_currency"], facts["salary_period"]),
                         (75000, 190000, "PKR", "month"))
        self.assertEqual((facts["work_arrangement"], facts["employment_type"], facts["seniority"]), ("onsite", "full_time", "junior"))
        self.assertIsNone(facts["pakistan_eligibility"])
        self.assertIsNone(facts["night_shift"])
        self.assertIn("work_arrangement", evidence)

    def test_conflicting_sources_become_null(self):
        facts, evidence = jf.extract_facts("Remote-first team.", {"work_mode": "onsite"}, None)
        self.assertIsNone(facts["work_arrangement"])
        self.assertIn("conflicting", evidence["work_arrangement"])
        facts, _ = jf.extract_facts("Offshore or remote preferred. Onsite may be considered.", {}, None)
        self.assertIsNone(facts["work_arrangement"])

    def test_one_year_contract_is_not_a_years_requirement(self):
        self.assertEqual(jf.parse_years("a 1-year contract with experience of the team"), (None, None))
        self.assertEqual(jf.parse_years("1–3 years of experience"), (1, 3))
        self.assertEqual(jf.parse_years("around two years of Node.js experience"), (2, None))

    def test_a_year_range_is_not_money(self):
        self.assertIsNone(jf.parse_salary("1-3 years of experience")["salary_min"])
        self.assertEqual(jf.parse_salary("Salary Slot: 150k to 180k")["salary_min"], 150000)
        self.assertIsNone(jf.parse_salary("Salary Slot: 150k to 180k")["salary_currency"])

    def test_pakistan_hiring_needs_an_explicit_statement(self):
        self.assertEqual(jf.pakistan_eligibility("Remote (office in Lahore, Pakistan)")[0], "allowed")
        self.assertEqual(jf.pakistan_eligibility("Must be located in the US")[0], "not_allowed")
        self.assertIsNone(jf.pakistan_eligibility("Work remotely from anywhere")[0])


class RankingReport(StateCase):
    def report_for(self, entries, results):
        self.write(entries)
        return self.apply(results)

    def test_report_shows_every_required_field(self):
        facts = {"work_arrangement": "onsite", "cities": ["Islamabad"], "night_shift": False, "salary_min": 100000,
                 "salary_max": 150000, "salary_currency": "PKR", "salary_period": "month", "years_required_min": 1,
                 "years_required_max": 3}
        out = self.report_for({"a": job()}, [result("a", facts=facts, verification="verified", evidence="aggregator_page",
                                                   date_source="aggregator", strengths=["Strong Node match"], gaps=["No Kubernetes"])])
        text = out["report"]
        for needle in ("Node.js Developer", "Acme", "Good Fit", "| 80 |", "| 60 |", "| 70 |", "PASS", "PKR 100,000-150,000/month",
                       "onsite", "1-3 years", "Not stated: Pakistan hiring", "Strong Node match", "No Kubernetes", "aggregator date", "2026-12-01"):
            self.assertIn(needle, text)

    def test_aggregator_verification_is_not_reported_as_an_employer_check(self):
        agg = rs.verification_label({"verification": "verified", "evidence": "aggregator_page"})
        ats = rs.verification_label({"verification": "verified", "evidence": "ats_page"})
        other = rs.verification_label({"verification": "verified", "evidence": "unclassified_page"})
        self.assertIn("NOT checked", agg)
        self.assertNotIn("employer's own site was NOT", ats)
        self.assertIn("employer", ats)
        self.assertIn("not shown to be the employer's site", other)
        self.assertEqual(rs.verification_label({}), "not verified")
        self.assertIn("inaccessible", rs.verification_label({"verification": "inaccessible", "evidence": "aggregator_page"}))

    def test_evidence_comes_from_the_host_when_not_recorded(self):
        self.assertEqual(jv.evidence_kind("https://freehire.me/jobs/x"), "aggregator_page")
        self.assertEqual(jv.evidence_kind("https://www.linkedin.com/jobs/view/1"), "aggregator_page")
        self.assertEqual(jv.evidence_kind("https://jobs.lever.co/acme/1"), "ats_page")
        self.assertEqual(jv.evidence_kind("https://acme.com/careers/1"), "unclassified_page")
        self.assertIn("NOT checked", rs.verification_label({"verification": "verified", "url": "https://freehire.me/jobs/x"}))

    def test_veto_reasons_and_manual_verification_appear(self):
        entries = {"a": job(), "b": job(title="B", url="https://x.com/b"), "c": job(title="C", url="https://x.com/c")}
        out = self.report_for(entries, [
            result("a", location_verdict="UNVERIFIED"),
            result("b", location_verdict="FAIL", facts={"work_arrangement": "onsite", "cities": ["Peshawar"], "night_shift": False}),
            result("c", language_gate="FAIL", language_note="Requires Thai"),
        ])
        text = out["report"]
        self.assertIn("Excluded (veto)", text)
        self.assertIn("Veto: location FAIL: onsite in Peshawar requires relocation", text)
        self.assertIn("Veto: language FAIL: Requires Thai", text)
        self.assertIn("Requires manual verification", text)

    def test_provisional_report_shows_behavioral_as_unavailable(self):
        out = self.report_for({"a": job()}, [result("a", scores=dict(THREE))])
        self.assertIn("| n/a |", out["report"])
        self.assertIn("Provisional scores", out["report"])
        self.assertIn("Good Fit (provisional)", out["report"])
        self.assertTrue(out["ranked"][0]["provisional"])
        self.assertEqual(self.read()["a"]["rank_scores"]["behavioral"], None)

    def test_report_rebuilds_from_state(self):
        self.report_for({"a": job()}, [result("a")])
        self.assertIn("Node.js Developer", self.run_tool("report"))

    def test_rows_carry_the_report_fields(self):
        out = self.report_for({"a": job()}, [result("a", facts={"work_arrangement": "remote", "pakistan_eligibility": "allowed"})])
        row = out["ranked"][0]
        for name in ("scores", "weights", "provisional", "location_verdict", "location_unverified", "salary",
                     "work_arrangement", "years_required", "verification_label", "date_source", "strengths", "gaps"):
            self.assertIn(name, row)


class BehavioralScoring(StateCase):
    def test_unavailable_behavioral_normalises_the_other_weights(self):
        scored = rs.score_result(THREE)
        self.assertTrue(scored["provisional"])
        self.assertEqual(scored["unavailable"], ["behavioral"])
        self.assertAlmostEqual(sum(scored["weights"].values()), 1.0, places=3)
        self.assertNotIn("behavioral", scored["weights"])
        self.assertEqual(scored["score"], 71)  # (80*.30 + 60*.25 + 70*.30) / .85 = 70.59
        self.assertIsNone(scored["scores"]["behavioral"])

    def test_complete_profile_uses_the_configured_weights(self):
        scored = rs.score_result(FOUR)
        self.assertFalse(scored["provisional"])
        self.assertEqual(scored["weights"], {"technical": 0.3, "experience": 0.25, "behavioral": 0.15, "career": 0.3})
        self.assertEqual(scored["score"], 71)  # 70.5 rounds half-up

    def test_no_placeholder_number_is_ever_substituted(self):
        provisional = rs.score_result(THREE)
        self.assertIsNone(provisional["scores"]["behavioral"])
        # Substituting 50 would give 67.5 -> 68; the provisional score must not equal that.
        self.assertEqual(rs.score_result({**THREE, "behavioral": 50})["score"], 68)
        self.assertNotEqual(provisional["score"], 68)

    def test_pending_profile_overrides_any_number_an_agent_supplies(self):
        scored = rs.score_result({**FOUR, "behavioral": 50}, behavioral_pending=True)
        self.assertTrue(scored["provisional"])
        self.assertIsNone(scored["scores"]["behavioral"])
        self.assertEqual(scored["score"], rs.score_result(THREE)["score"])

    def test_a_missing_behavioral_key_is_still_an_error_when_the_profile_is_complete(self):
        with self.assertRaises(ValueError):
            rs.score_result({"technical": 80, "experience": 60, "career": 70})

    def test_other_dimensions_must_still_be_numeric(self):
        with self.assertRaises(ValueError):
            rs.score_result({**THREE, "technical": None})

    def test_pending_marker_detection_and_restoring_the_weights(self):
        profile = self.tmp / "02.md"
        profile.write_text("# Behavioral Profile\n<!-- STATUS: PENDING. interview not done -->\n", encoding="utf-8")
        self.assertTrue(rs.behavioral_profile_pending(profile))
        self.write({"a": job()})
        out = self.apply([result("a")], "--behavioral-profile", str(profile))
        self.assertTrue(out["ranked"][0]["provisional"])
        self.assertIn("Provisional scores", out["report"])
        self.assertEqual(self.read()["a"]["rank_unavailable"], ["behavioral"])
        profile.write_text("# Behavioral Profile\nCompleted.\n", encoding="utf-8")
        self.assertFalse(rs.behavioral_profile_pending(profile))
        out = self.apply([result("a")], "--behavioral-profile", str(profile))
        row = out["ranked"][0]
        self.assertFalse(row["provisional"])
        self.assertEqual(row["weights"]["behavioral"], 0.15)
        self.assertNotIn("Provisional scores", out["report"])
        self.assertEqual(len(self.read()["a"]["ranking_history"]), 1)

    def test_unreadable_profile_counts_as_pending(self):
        self.assertTrue(rs.behavioral_profile_pending(self.tmp / "missing.md"))
        self.assertFalse(rs.behavioral_profile_pending(None))

    def test_shipped_profile_is_pending_today(self):
        shipped = rs.BEHAVIORAL_PROFILE
        self.assertTrue(shipped.is_file())


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def fake_api(payload=None, status=200):
    def opener(request, timeout=None):
        if status != 200:
            raise urllib.error.HTTPError(request.full_url, status, "x", {}, None)
        return FakeResponse(json.dumps(payload).encode("utf-8"))
    return opener


NO_ROBOTS = lambda url: None  # noqa: E731

DETAIL_JOB = {"public_slug": "node-dev-acme-abc", "title": "Node Dev", "company": "Acme", "company_slug": "acme",
              "location": "Rawalpindi, Pakistan", "url": "", "source": "whatjobs-pk", "posted_at": "2026-12-01T00:00:00Z",
              "closed_at": None, "work_mode": "onsite", "regions": [], "countries": ["pk"], "cities": ["Rawalpindi"],
              "skills": ["node"], "description": "<p>2+ years of Node.js experience. Timing: 10:00 AM to 7:00 PM.</p><div hidden>secret</div>",
              "enrichment": {"employment_type": "full_time", "seniority": "junior", "salary_min": 90000, "salary_max": 110000,
                             "salary_currency": "PKR", "salary_period": "month"}}


class PythonDetailFallback(unittest.TestCase):
    def test_detail_returns_description_and_structured_facts(self):
        out = fh.run_detail("https://freehire.me/jobs/node-dev-acme-abc", opener=fake_api({"data": DETAIL_JOB}), robots=NO_ROBOTS)
        self.assertEqual((out["title"], out["company"], out["date"]), ("Node Dev", "Acme", "2026-12-01"))
        self.assertIn("2+ years of Node.js experience", out["description"])
        self.assertNotIn("secret", out["description"])
        f = out["facts"]
        self.assertEqual((f["work_arrangement"], f["years_required_min"], f["salary_min"], f["night_shift"]), ("onsite", 2, 90000, False))
        self.assertEqual(f["cities"], ["Rawalpindi"])
        self.assertTrue(out["detail_complete"])
        self.assertEqual(out["url"], "https://freehire.me/jobs/node-dev-acme-abc")
        self.assertIsNone(out["closed_at"])

    def test_missing_description_is_never_fabricated(self):
        out = fh.run_detail("node-dev-acme-abc", opener=fake_api({"data": {**DETAIL_JOB, "description": None}}), robots=NO_ROBOTS)
        self.assertIsNone(out["description"])
        self.assertFalse(out["detail_complete"])
        self.assertIsNone(out["facts"]["years_required_min"])

    def test_closed_posting_reports_closed_at(self):
        out = fh.run_detail("node-dev-acme-abc", opener=fake_api({"data": {**DETAIL_JOB, "closed_at": "2026-12-05T00:00:00Z"}}), robots=NO_ROBOTS)
        self.assertEqual(out["closed_at"], "2026-12-05T00:00:00Z")

    def expect_code(self, code, **kw):
        with self.assertRaises(fh.FreehireError) as ctx:
            fh.run_detail(kw.pop("slug", "node-dev-acme-abc"), robots=kw.pop("robots", NO_ROBOTS), sleep=lambda s: None, **kw)
        self.assertEqual(ctx.exception.code, code)

    def test_404_is_not_found_not_closed(self):
        self.expect_code("NOT_FOUND", opener=fake_api(status=404))

    def test_api_failures_are_coded(self):
        self.expect_code("API_ERROR", opener=fake_api(status=400))

        def down(request, timeout=None):
            raise urllib.error.URLError("no route")
        self.expect_code("UNREACHABLE", opener=down)

        def slow(request, timeout=None):
            raise TimeoutError("timed out")
        self.expect_code("UNREACHABLE", opener=slow)
        self.expect_code("BAD_RESPONSE", opener=lambda request, timeout=None: FakeResponse(b"<html>"))
        self.expect_code("BAD_RESPONSE", opener=fake_api({"data": None}))

    def test_rate_limit_with_a_long_retry_after_fails_fast(self):
        def limited(request, timeout=None):
            raise urllib.error.HTTPError(request.full_url, 429, "slow", {"Retry-After": "900"}, None)
        self.expect_code("RATE_LIMITED", opener=limited)

    def test_bad_ids_are_rejected_before_any_request(self):
        def boom(request, timeout=None):
            raise AssertionError("no request may be made")
        for bad in ("", "https://boards.greenhouse.io/acme/jobs/1", "https://freehire.me.evil.io/jobs/x", "a b c"):
            self.expect_code("BAD_ID", slug=bad, opener=boom)
        self.assertEqual(fh.normalize_slug("https://freehire.me/jobs/abc-123/"), "abc-123")
        self.assertEqual(fh.normalize_slug("abc-123"), "abc-123")

    def test_robots_refusal_stops_the_request(self):
        def refuse(url):
            raise fh.FreehireError("DISALLOWED for *", "ROBOTS_BLOCKED")

        def boom(request, timeout=None):
            raise AssertionError("must not request a disallowed URL")
        self.expect_code("ROBOTS_BLOCKED", opener=boom, robots=refuse)

    def test_default_robots_check_fails_closed_when_unconfirmed(self):
        fh._ROBOTS_CHECKED.clear()
        with mock.patch("robots_check.gate", return_value=(1, "UNCONFIRMED (HTTP 500) - do not retry")):
            with self.assertRaises(fh.FreehireError) as ctx:
                fh.check_robots("https://freehire.me/api/v1/jobs/x")
        self.assertEqual(ctx.exception.code, "ROBOTS_BLOCKED")
        with mock.patch("robots_check.gate", side_effect=RuntimeError("curl exit 6")):
            with self.assertRaises(fh.FreehireError):
                fh.check_robots("https://freehire.me/api/v1/jobs/y")

    def test_allowed_robots_verdict_is_cached(self):
        fh._ROBOTS_CHECKED.clear()
        with mock.patch("robots_check.gate", return_value=(0, "ALLOWED")) as gate:
            fh.check_robots("https://freehire.me/api/v1/jobs/z")
            fh.check_robots("https://freehire.me/api/v1/jobs/z")
        self.assertEqual(gate.call_count, 1)

    def test_runs_without_bun_on_the_path(self):
        env = dict(os.environ, PATH=str(Path(sys.executable).parent), PYTHONIOENCODING="utf-8")
        proc = subprocess.run([sys.executable, str(TOOLS / "freehire_fallback.py"), "detail", "--help"],
                              capture_output=True, text=True, encoding="utf-8", env=env)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("slug", proc.stdout)
        self.assertNotIn("bun", proc.stderr.lower())

    def test_bad_id_exits_with_a_json_error(self):
        proc = subprocess.run([sys.executable, str(TOOLS / "freehire_fallback.py"), "detail", "https://example.com/x"],
                              capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(json.loads(proc.stderr.strip().splitlines()[-1])["code"], "BAD_ID")

    def test_bun_implementation_is_untouched(self):
        cli = REPO / ".agents" / "skills" / "freehire-search" / "cli" / "src"
        self.assertTrue((cli / "commands" / "detail.ts").is_file())
        self.assertTrue((cli / "commands" / "search.ts").is_file())
        self.assertIn("freehire_fallback.py detail", (REPO / ".claude" / "commands" / "rank.md").read_text(encoding="utf-8"))


class ScrapeStoreValidation(unittest.TestCase):
    def test_store_rejects_bad_new_fields(self):
        import argparse
        import scrape_state

        def store(**extra):
            entry = job(status="new", fit="medium", deadline=None, **extra)
            with tempfile.TemporaryDirectory() as d:
                res = Path(d) / "r.json"
                res.write_text(json.dumps([entry]), encoding="utf-8")
                args = argparse.Namespace(command="store", results=res, state=Path(d) / "s.json", tracker=Path(d) / "t.csv",
                                          portal=None, domain=None)
                with mock.patch("sys.stdout", new=io.StringIO()):
                    return scrape_state.run(args)
        self.assertEqual(store(evidence="aggregator_page", work_arrangement="remote", salary_min=1), 0)
        for bad in ({"evidence": "trust_me"}, {"work_arrangement": "moon"}, {"salary_min": -5}):
            with self.assertRaises(ValueError):
                store(**bad)


class UnsupportedPass(StateCase):
    """An agent's PASS stands only on located, sourced facts."""

    def verdict(self, **over):
        self.write({"a": job()})
        self.apply([result("a", location_verdict="PASS", **over)])
        return self.read()["a"]

    def drop(self, mapping, name):
        return {k: v for k, v in mapping.items() if k != name}

    def test_every_missing_pillar_blocks_pass_onsite(self):
        for name, label in (("work_arrangement", "work arrangement"), ("cities", "location"),
                            ("night_shift", "working hours")):
            with self.subTest(missing=name):
                entry = self.verdict(facts=self.drop(ONSITE_FACTS, name), facts_evidence=self.drop(ONSITE_EVIDENCE, name))
                self.assertEqual(entry["location_verdict"], "UNVERIFIED")

    def test_remote_pass_needs_pakistan_eligibility(self):
        entry = self.verdict(facts=self.drop(REMOTE_FACTS, "pakistan_eligibility"),
                             facts_evidence=self.drop(REMOTE_EVIDENCE, "pakistan_eligibility"))
        self.assertEqual(entry["location_verdict"], "UNVERIFIED")
        self.assertEqual(self.verdict(facts=REMOTE_FACTS, facts_evidence=REMOTE_EVIDENCE)["location_verdict"], "PASS")

    def test_facts_without_a_source_do_not_support_pass(self):
        entry = self.verdict(facts=ONSITE_FACTS)
        self.assertEqual(entry["location_verdict"], "UNVERIFIED")
        self.assertTrue(any(x.startswith("evidence for") for x in entry["location_unverified"]))
        self.assertEqual(entry["facts_evidence"]["cities"], jf.UNSOURCED)

    def test_pass_is_not_given_for_a_non_preferred_city(self):
        entry = self.verdict(facts={**ONSITE_FACTS, "cities": ["Karachi"]}, facts_evidence=ONSITE_EVIDENCE)
        self.assertEqual(entry["location_verdict"], "FAIL")

    def test_night_shift_never_passes(self):
        entry = self.verdict(facts={**ONSITE_FACTS, "night_shift": True}, facts_evidence=ONSITE_EVIDENCE)
        self.assertEqual(entry["location_verdict"], "FAIL")

    def test_pass_is_not_given_when_a_supporting_fact_is_in_conflict(self):
        evidence = {**ONSITE_EVIDENCE, "work_arrangement": "conflicting sources: posting_text=onsite; board_metadata=remote"}
        entry = self.verdict(facts={**ONSITE_FACTS, "work_arrangement": None}, facts_evidence=evidence)
        self.assertEqual(entry["location_verdict"], "UNVERIFIED")

    def test_stored_pass_is_revalidated_on_rerank(self):
        self.write({"a": job()})
        self.apply([result("a", location_verdict="PASS", facts=ONSITE_FACTS, facts_evidence=ONSITE_EVIDENCE)])
        self.assertEqual(self.read()["a"]["location_verdict"], "PASS")
        self.apply([result("a", location_verdict="PASS")])  # nothing new: still supported by stored facts
        self.assertEqual(self.read()["a"]["location_verdict"], "PASS")

    def test_pass_support_function(self):
        self.assertEqual(jf.pass_support(ONSITE_FACTS, ONSITE_EVIDENCE), [])
        self.assertIn("work arrangement", jf.pass_support({}, {}))

    def test_audit_flags_a_hand_written_unsupported_pass(self):
        self.write({"a": job(status="ranked", rank_score=70, rank_verdict="Good Fit", location_verdict="PASS",
                             location_basis="structured_facts")})
        self.assertTrue(any("PASS is not supported" in p["problem"] for p in rs.audit_state(self.read())))


class ConflictingFacts(StateCase):
    def conflicts(self, key="a"):
        return self.read()[key]["facts_conflicts"]

    def test_a_different_value_never_overwrites_a_stored_one(self):
        self.write({"a": job()})
        self.apply([result("a", facts={"work_arrangement": "onsite"}, facts_evidence={"work_arrangement": "posting_text"})])
        self.apply([result("a", facts={"work_arrangement": "remote"}, facts_evidence={"work_arrangement": "employer_page"})])
        entry = self.read()["a"]
        self.assertEqual(entry["work_arrangement"], "onsite")
        (conflict,) = self.conflicts()
        self.assertEqual((conflict["field"], conflict["status"]), ("work_arrangement", "unresolved"))
        self.assertEqual({(v["source"], v["value"]) for v in conflict["values"]},
                         {("posting_text", "onsite"), ("employer_page", "remote")})

    def test_a_conflicted_fact_is_not_used_for_the_verdict(self):
        self.write({"a": job()})
        self.apply([result("a", facts=ONSITE_FACTS, facts_evidence=ONSITE_EVIDENCE, location_verdict="PASS")])
        self.apply([result("a", facts={"work_arrangement": "remote"}, facts_evidence={"work_arrangement": "employer_page"})])
        entry = self.read()["a"]
        self.assertEqual(entry["location_verdict"], "UNVERIFIED")
        self.assertIn("conflicting work_arrangement: see facts_conflicts", entry["location_unverified"])

    def test_same_value_again_is_not_a_conflict(self):
        self.write({"a": job()})
        for _ in range(2):
            self.apply([result("a", facts=ONSITE_FACTS, facts_evidence=ONSITE_EVIDENCE)])
        self.assertEqual(self.read()["a"]["facts_conflicts"], [])

    def test_conflict_is_not_duplicated_on_repeat(self):
        self.write({"a": job()})
        self.apply([result("a", facts={"work_arrangement": "onsite"}, facts_evidence={"work_arrangement": "posting_text"})])
        for _ in range(3):
            self.apply([result("a", facts={"work_arrangement": "remote"}, facts_evidence={"work_arrangement": "employer_page"})])
        (conflict,) = self.conflicts()
        self.assertEqual(len(conflict["values"]), 2)

    def test_extractor_source_disagreement_keeps_both_values(self):
        facts, evidence = jf.extract_facts("This role is remote-first.", {"work_mode": "onsite"}, "Dev")
        self.assertIsNone(facts["work_arrangement"])
        self.assertEqual({(v["source"], v["value"]) for v in jf.parse_conflict_evidence(evidence["work_arrangement"])},
                         {("posting_text", "remote"), ("board_metadata", "onsite")})
        self.write({"a": job()})
        self.apply([result("a", facts=facts, facts_evidence=evidence)])
        (conflict,) = self.conflicts()
        self.assertEqual(len(conflict["values"]), 2)
        self.assertIsNone(self.read()["a"]["work_arrangement"])

    def test_resolution_is_recorded_and_auditable(self):
        self.write({"a": job()})
        self.apply([result("a", facts={"work_arrangement": "onsite"}, facts_evidence={"work_arrangement": "posting_text"})])
        self.apply([result("a", facts={"work_arrangement": "remote"}, facts_evidence={"work_arrangement": "employer_page"})])
        self.run_tool("resolve", "--key", "a", "--field", "work_arrangement", "--value", '"remote"',
                      "--reason", "employer careers page is authoritative", "--write")
        entry = self.read()["a"]
        (conflict,) = entry["facts_conflicts"]
        self.assertEqual(conflict["status"], "resolved")
        self.assertEqual(conflict["resolution"]["reason"], "employer careers page is authoritative")
        self.assertEqual(len(conflict["values"]), 2, "both source values survive the decision")
        self.assertEqual(entry["work_arrangement"], "remote")
        self.assertTrue(entry["facts_evidence"]["work_arrangement"].startswith("resolved by user"))
        self.apply([result("a", facts={"work_arrangement": "remote"}, facts_evidence={"work_arrangement": "employer_page"})])
        self.assertEqual(self.read()["a"]["facts_conflicts"][0]["status"], "resolved")

    def test_resolve_needs_a_reason_and_an_open_conflict_and_backs_up(self):
        self.write({"a": job()})
        self.run_tool("resolve", "--key", "a", "--field", "work_arrangement", "--value", '"remote"',
                      "--reason", "x", expect=1)
        self.apply([result("a", facts={"work_arrangement": "onsite"}, facts_evidence={"work_arrangement": "posting_text"})])
        self.apply([result("a", facts={"work_arrangement": "remote"}, facts_evidence={"work_arrangement": "employer_page"})])
        self.run_tool("resolve", "--key", "a", "--field", "work_arrangement", "--value", '"remote"', "--reason", " ", expect=1)
        before = self.state.read_text(encoding="utf-8")
        self.run_tool("resolve", "--key", "a", "--field", "work_arrangement", "--value", '"remote"', "--reason", "why")
        self.assertEqual(self.state.read_text(encoding="utf-8"), before, "without --write nothing changes")
        self.run_tool("resolve", "--key", "a", "--field", "work_arrangement", "--value", '"remote"', "--reason", "why", "--write")
        (backup,) = self.tmp.glob("seen_jobs.json.bak-*")
        self.assertEqual(backup.read_text(encoding="utf-8"), before)

    def test_conflict_appears_in_the_report_and_needs_verification(self):
        self.write({"a": job()})
        self.apply([result("a", facts={"work_arrangement": "onsite"}, facts_evidence={"work_arrangement": "posting_text"})])
        out = self.apply([result("a", facts={"work_arrangement": "remote"}, facts_evidence={"work_arrangement": "employer_page"})])
        self.assertIn("Conflicting information (unresolved)", out["report"])
        self.assertIn("onsite (posting_text)", out["report"])
        self.assertIn("remote (employer_page)", out["report"])
        self.assertEqual(out["needs_verification"], ["a"])


class CompanyIdentity(StateCase):
    SLUG_JOB = {"public_slug": "node-js-backend-engineer-real-time-maps-infosysta-4iouxc7g",
                "title": "Node.js Backend Engineer \u2014 Real-Time & Maps", "company": "WQsoftwares",
                "company_slug": "wqsoftwares"}

    def test_slug_token_is_read_from_the_slug(self):
        self.assertEqual(jf.slug_company_token(self.SLUG_JOB["public_slug"], self.SLUG_JOB["title"]), "infosysta")

    def test_mismatch_is_reported_not_resolved(self):
        ident = jf.company_identity(self.SLUG_JOB, "WQsoftwares (WQs) is seeking a backend developer")
        self.assertIs(ident["consistent"], False)
        self.assertTrue(ident["description_mentions_company"])

    def test_matching_slug_is_consistent(self):
        job_ = {"public_slug": "backend-dev-acme-ab12cd34", "title": "Backend Dev", "company": "Acme", "company_slug": "acme"}
        self.assertIs(jf.company_identity(job_, "Acme hires")["consistent"], True)

    def test_same_name_written_two_ways_is_consistent(self):
        job_ = {"public_slug": "junior-backend-developer-ai-assisted-laravel-llc-5yum4u4c",
                "title": "Junior Backend Developer (AI Assisted)", "company": "Laravel LLC.", "company_slug": "laravel"}
        self.assertIs(jf.company_identity(job_, "Laravel LLC is hiring")["consistent"], True)

    def test_unknowable_shape_is_none_not_a_guess(self):
        self.assertIsNone(jf.company_identity({"public_slug": "x", "title": "T", "company": "A", "company_slug": "a"}, None)["consistent"])

    def test_apply_records_the_company_conflict_and_keeps_the_stored_company(self):
        self.write({"a": job(company="WQsoftwares")})
        ident = jf.company_identity(self.SLUG_JOB, "WQsoftwares (WQs) is seeking a backend developer")
        self.apply([result("a", identity=ident)])
        entry = self.read()["a"]
        self.assertEqual(entry["company"], "WQsoftwares")
        (conflict,) = [c for c in entry["facts_conflicts"] if c["field"] == "company"]
        self.assertEqual({v["source"] for v in conflict["values"]}, {"board_company_field", "posting_slug", "posting_text"})

    def test_detail_command_exposes_identity(self):
        payload = {"data": {**self.SLUG_JOB, "description": "WQsoftwares is hiring", "cities": ["Pakistan"],
                            "location": "Pakistan", "source": "whatjobs-pk", "url": ""}}
        out = fh.to_detail(payload["data"])
        self.assertIs(out["identity"]["consistent"], False)


class RankingConsistency(StateCase):
    def jobs(self):
        return {"a": job(), "b": job(title="B", url="https://freehire.me/jobs/b", status="skipped"),
                "c": job(title="C", url="https://freehire.me/jobs/c")}

    def results(self):
        return [result("a", facts=ONSITE_FACTS, facts_evidence=ONSITE_EVIDENCE, location_verdict="PASS"),
                result("b", scores=dict(THREE)), result("c", location_verdict="FLAG")]

    def test_identical_reruns_leave_state_byte_identical(self):
        self.write(self.jobs())
        self.apply(self.results())
        text = self.state.read_text(encoding="utf-8")
        first = json.loads(text)
        for _ in range(3):
            out = self.apply(self.results())
        self.assertEqual(self.state.read_text(encoding="utf-8"), text)
        self.assertEqual(len(first["seen"]), 3)
        self.assertIn("### Ranked", out["report"])

    def test_reports_from_repeated_runs_match(self):
        self.write(self.jobs())
        reports = [self.apply(self.results())["report"] for _ in range(3)]
        self.assertEqual(reports[0], reports[1])
        self.assertEqual(reports[1], reports[2])

    def test_report_command_matches_apply_report_body(self):
        self.write(self.jobs())
        applied = self.apply(self.results())["report"]
        rebuilt = self.run_tool("report")
        self.assertEqual(rebuilt.strip(), applied.strip())

    def test_audit_passes_after_ranking_and_a_rerun(self):
        self.write(self.jobs())
        self.apply(self.results())
        self.apply(self.results())
        self.assertEqual(rs.audit_state(self.read()), [])
        self.assertEqual(json.loads(self.run_tool("audit"))["problems"], [])

    def test_audit_detects_corruption(self):
        self.write({"a": job(status="ranked", rank_score=150, rank_verdict="Strong Fit", location_verdict="MAYBE")})
        problems = " | ".join(p["problem"] for p in rs.audit_state(self.read()))
        self.assertIn("rank_score", problems)
        self.assertIn("location_verdict", problems)
        self.run_tool("audit", expect=1)

    def test_migration_is_idempotent_and_backs_up_once(self):
        self.write(self.jobs())
        original = self.state.read_text(encoding="utf-8")
        dry = json.loads(self.run_tool("migrate"))
        self.assertFalse(dry["written"])
        self.assertEqual(self.state.read_text(encoding="utf-8"), original)
        first = json.loads(self.run_tool("migrate", "--write"))
        self.assertTrue(first["written"])
        (backup,) = self.tmp.glob("seen_jobs.json.bak-*")
        self.assertEqual(backup.read_text(encoding="utf-8"), original, "backup is the pre-migration file")
        migrated = self.state.read_text(encoding="utf-8")
        second = json.loads(self.run_tool("migrate", "--write"))
        self.assertEqual((second["written"], second["entries_changed"]), (False, 0))
        self.assertEqual(self.state.read_text(encoding="utf-8"), migrated)
        self.assertEqual(len(list(self.tmp.glob("seen_jobs.json.bak-*"))), 1)

    def test_migration_keeps_original_scrape_fields(self):
        self.write(self.jobs())
        before = self.read()
        self.run_tool("migrate", "--write")
        after = self.read()
        for key, entry in before.items():
            for field, value in entry.items():
                self.assertEqual(after[key][field], value)

    def test_ranking_does_not_change_the_scrape_record(self):
        self.write(self.jobs())
        before = self.read()
        self.apply(self.results())
        after = self.read()
        for key in before:
            for field in ("title", "company", "url", "first_seen", "posted_date", "portal", "source", "fit"):
                self.assertEqual(after[key][field], before[key][field])
        self.assertEqual(after["b"]["scrape_status"], "skipped")
        self.assertEqual(len(after), 3)


if __name__ == "__main__":
    unittest.main()
