"""Tests for tools/job_verify.py, tools/freehire_fallback.py and the additive
verification fields in tools/scrape_state.py. No test touches the network."""
import argparse
import io
import json
import sys
import unittest
import urllib.error
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

TOOLS = Path(__file__).resolve().parent.parent / "tools"
sys.path.insert(0, str(TOOLS))

import freehire_fallback as fh  # noqa: E402
import job_verify as jv  # noqa: E402
import scrape_state  # noqa: E402

TODAY = date(2026, 12, 7)
NO_ROBOTS = lambda url: None  # robots.txt is exercised in tests/test_rank_improvements.py


def page(ld=None, extra=""):
    block = f'<script type="application/ld+json">{json.dumps(ld)}</script>' if ld else ""
    return f"<html><head><title>t</title>{block}</head><body>{extra}</body></html>"


POSTING = {
    "@context": "https://schema.org", "@type": "JobPosting", "title": "Node.js Developer",
    "hiringOrganization": {"@type": "Organization", "name": "Acme"},
    "datePosted": "2026-12-01T09:00:00Z", "validThrough": "2027-01-15",
    "employmentType": "FULL_TIME",
    "jobLocation": {"address": {"addressLocality": "Islamabad", "addressCountry": "PK"}},
    "baseSalary": {"currency": "PKR", "value": {"minValue": 100000, "maxValue": 150000, "unitText": "MONTH"}},
    "description": "<p>Build APIs. 3+ years of Node.js.</p>",
}


class DateTests(unittest.TestCase):
    def test_parse_absolute_dates(self):
        self.assertEqual(jv.parse_date("2026-12-01T09:00:00Z"), "2026-12-01")
        self.assertEqual(jv.parse_date("Dec 1, 2026"), "2026-12-01")
        self.assertEqual(jv.parse_date("1 December 2026"), "2026-12-01")

    def test_ambiguous_or_garbage_dates_are_refused(self):
        for bad in ("10/11/2026", "soon", "", None, "2026-13-45"):
            self.assertIsNone(jv.parse_date(bad), bad)

    def test_search_date_is_never_a_posting_date(self):
        out = jv.resolve_dates(search_date="2026-12-05")
        self.assertIsNone(out["posted_date"])
        self.assertEqual(out["date_source"], "search_result")
        self.assertFalse(out["date_trusted"])

    def test_page_date_beats_aggregator_beats_search(self):
        out = jv.resolve_dates("2026-12-01", "2026-11-20", "2026-12-06")
        self.assertEqual((out["posted_date"], out["date_source"]), ("2026-12-01", "posting"))
        out = jv.resolve_dates(None, "2026-11-20", "2026-12-06")
        self.assertEqual((out["posted_date"], out["date_source"]), ("2026-11-20", "aggregator"))

    def test_window(self):
        self.assertTrue(jv.in_window("2026-12-01", TODAY))
        self.assertFalse(jv.in_window("2026-11-01", TODAY))
        self.assertIsNone(jv.in_window(None, TODAY))
        self.assertIsNone(jv.in_window("2027-03-01", TODAY), "a future date is not evidence")

    def test_json_ld_extraction(self):
        f = jv.extract_job_fields(page(POSTING))
        self.assertTrue(f["has_job_posting"])
        self.assertEqual((f["title"], f["company"], f["posted_date"], f["valid_through"]),
                         ("Node.js Developer", "Acme", "2026-12-01", "2027-01-15"))
        self.assertEqual(f["location"], "Islamabad, PK")
        self.assertEqual(f["salary"], "PKR 100000-150000/MONTH")
        self.assertEqual(f["employment_type"], "FULL_TIME")
        self.assertEqual(f["experience_hint"], "3+ years")

    def test_json_ld_in_graph_and_list(self):
        wrapped = {"@context": "https://schema.org", "@graph": [{"@type": "WebSite"}, POSTING]}
        self.assertTrue(jv.extract_job_fields(page(wrapped))["has_job_posting"])

    def test_malformed_json_ld_does_not_raise(self):
        f = jv.extract_job_fields('<script type="application/ld+json">{oops</script>')
        self.assertFalse(f["has_job_posting"])


class UrlTests(unittest.TestCase):
    def test_canonical_folds_equivalent_spellings(self):
        a = jv.canonical_url("http://www.Example.com/jobs/1/?utm_source=x&gh_jid=7#apply")
        b = jv.canonical_url("https://example.com/jobs/1?gh_jid=7")
        self.assertEqual(a, b)

    def test_canonical_keeps_identifying_query(self):
        self.assertNotEqual(jv.canonical_url("https://x.com/v?jk=1"), jv.canonical_url("https://x.com/v?jk=2"))

    def test_postings(self):
        for url in ("https://www.linkedin.com/jobs/view/123456",
                    "https://jobs.lever.co/acme/123e4567-e89b-12d3-a456-426614174000",
                    "https://boards.greenhouse.io/acme/jobs/4567",
                    "https://pk.indeed.com/viewjob?jk=abc",
                    "https://www.rozee.pk/senior-nodejs-developer-islamabad-jobs-123456"):
            self.assertEqual(jv.classify_url(url)[0], "posting", url)

    def test_listing_pages(self):
        for url in ("https://www.linkedin.com/jobs/search/?keywords=node",
                    "https://www.linkedin.com/in/someone",
                    "https://jobs.lever.co/acme",
                    "https://www.rozee.pk/job/jsearch/q/node",
                    "https://example.com/jobs/ciso/#ikerian",
                    "https://example.com/careers"):
            self.assertEqual(jv.classify_url(url)[0], "listing", url)

    def test_invalid_urls(self):
        for url in ("", "ftp://x.com/a", "not a url", "javascript:alert(1)"):
            self.assertEqual(jv.classify_url(url)[0], "invalid", url)


class StatusTests(unittest.TestCase):
    def classify(self, code, fields=None, **kw):
        return jv.classify_status(code, fields, today=TODAY, **kw)

    def test_open_posting_is_verified(self):
        f = jv.extract_job_fields(page(POSTING))
        self.assertEqual(self.classify(200, f)["verification"], "verified")

    def test_page_without_posting_data_is_only_unverified(self):
        f = jv.extract_job_fields(page(None, "<h1>Software Engineer</h1>"))
        self.assertEqual(self.classify(200, f)["verification"], "unverified")

    def test_closed_marker_closes(self):
        f = jv.extract_job_fields(page(POSTING, "<p>This job is no longer accepting applications.</p>"))
        self.assertEqual(self.classify(200, f)["verification"], "closed")

    def test_valid_through_in_the_past_closes(self):
        past = dict(POSTING, validThrough="2026-11-30")
        v = self.classify(200, jv.extract_job_fields(page(past)))
        self.assertEqual((v["verification"], v["reason"]), ("closed", "valid_through_passed"))

    def test_temporary_errors_are_never_closed(self):
        for code in (403, 429, 500, 502, 503, 408):
            v = self.classify(code)
            self.assertEqual(v["verification"], "inaccessible", code)
            self.assertTrue(v["retryable"], code)

    def test_404_without_marker_is_inaccessible_not_closed(self):
        v = self.classify(404)
        self.assertEqual(v["verification"], "inaccessible")
        self.assertTrue(v["suspected_removed"])

    def test_404_with_closed_page_is_closed(self):
        f = jv.extract_job_fields("<p>This position has been filled.</p>")
        self.assertEqual(self.classify(404, f)["verification"], "closed")

    def test_robots_refusal_and_transport_errors_are_inaccessible(self):
        self.assertEqual(self.classify(None, robots_refused=True)["reason"], "robots_disallowed")
        v = self.classify(None, fetch_error="timed out")
        self.assertEqual((v["verification"], v["retryable"]), ("inaccessible", True))

    def test_bot_challenge_on_200_is_inaccessible(self):
        f = jv.extract_job_fields("<title>Just a moment...</title><p>Just a moment...</p>")
        self.assertEqual(self.classify(200, f)["verification"], "inaccessible")


class VerifyUrlTests(unittest.TestCase):
    def test_listing_url_is_not_fetched(self):
        def boom(url):
            raise AssertionError("must not fetch a listing page")
        r = jv.verify_url("https://jobs.lever.co/acme", today=TODAY, fetcher=boom)
        self.assertEqual((r["verification"], r["reason"]), ("unverified", "listing_page_not_a_posting"))

    def test_search_date_stays_out_of_posted_date(self):
        r = jv.verify_url("https://jobs.lever.co/acme", today=TODAY, search_date="2026-12-06")
        self.assertIsNone(r["posted_date"])
        self.assertEqual(r["date_source"], "search_result")

    def test_full_flow_with_fake_fetcher(self):
        url = "https://boards.greenhouse.io/acme/jobs/4567"
        r = jv.verify_url(url, today=TODAY, fetcher=lambda u: {"code": 200, "body": page(POSTING)})
        self.assertEqual((r["verification"], r["posted_date"], r["date_source"], r["in_window"]),
                         ("verified", "2026-12-01", "posting", True))

    def test_fetcher_failure_degrades_to_inaccessible(self):
        url = "https://boards.greenhouse.io/acme/jobs/4567"
        r = jv.verify_url(url, today=TODAY, fetcher=lambda u: {"code": None, "body": "", "error": "dns"})
        self.assertEqual(r["verification"], "inaccessible")


class DedupeTests(unittest.TestCase):
    def test_same_url_different_spelling(self):
        out = jv.dedupe([{"url": "http://www.a.com/j/1/", "company": "A", "title": "X"},
                         {"url": "https://a.com/j/1?utm_source=z", "company": "A", "title": "X"}])
        self.assertEqual(len(out), 1)

    def test_same_company_title_across_sources_keeps_best_evidence(self):
        out = jv.dedupe([
            {"url": "https://rozee.pk/x-jobs-1", "company": "Acme Ltd.", "title": "Node.js Developer", "verification": "unverified"},
            {"url": "https://jobs.lever.co/acme/1", "company": "ACME Ltd", "title": "Node.js  Developer",
             "verification": "verified", "posted_date": "2026-12-01"},
        ])
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["verification"], "verified")
        self.assertEqual(len(out[0]["also_listed_on"]), 1)

    def test_distinct_jobs_survive(self):
        out = jv.dedupe([{"url": "https://a.com/1", "company": "A", "title": "X"},
                         {"url": "https://a.com/2", "company": "A", "title": "Y"}])
        self.assertEqual(len(out), 2)


class ScrapeStateTests(unittest.TestCase):
    def test_select_dedupes_on_canonical_url(self):
        seen = {"k": {"url": "https://a.com/j/1", "company": "A", "title": "X"}}
        selected, counts = scrape_state.select(
            [{"url": "http://www.a.com/j/1/?utm_medium=e", "company": "Other", "title": "Else"}], seen, set())
        self.assertEqual((selected, counts["already_seen"]), ([], 1))

    def store(self, **extra):
        job = {"title": "T", "company": "C", "url": "https://c.com/j/1", "first_seen": "2026-12-07",
               "posted_date": None, "deadline": None, "fit": "low", "status": "skipped",
               "portal": "p", "source": "cli", **extra}
        with TemporaryDirectory() as d:
            res = Path(d) / "r.json"
            res.write_text(json.dumps([job]), encoding="utf-8")
            args = argparse.Namespace(command="store", results=res, state=Path(d) / "s.json",
                                      tracker=Path(d) / "t.csv", portal=None, domain=None)
            return scrape_state.run(args)

    def test_accepts_valid_verification_fields(self):
        with contextlib_redirect():
            self.assertEqual(self.store(verification="inaccessible", date_source="search_result"), 0)

    def test_rejects_unknown_verification(self):
        with self.assertRaises(ValueError):
            self.store(verification="dead")

    def test_expired_requires_closed(self):
        with self.assertRaises(ValueError):
            self.store(status="expired", verification="inaccessible")
        with contextlib_redirect():
            self.assertEqual(self.store(status="expired", verification="closed"), 0)

    def test_search_date_cannot_be_posted_date(self):
        with self.assertRaises(ValueError):
            self.store(date_source="search_result", posted_date="2026-12-05")


def contextlib_redirect():
    import contextlib
    return contextlib.redirect_stdout(io.StringIO())


class FreehireFallbackTests(unittest.TestCase):
    JOB = {"public_slug": "s1", "title": "Node &amp; API​ Dev ", "company": "Acme", "company_slug": "acme",
           "location": "Rawalpindi, Pakistan", "url": "https://x.com/1", "posted_at": "2026-11-24T23:04:48Z",
           "work_mode": "onsite", "regions": [], "countries": ["pk"], "skills": ["node"],
           "description": "<p>ok</p><div hidden>ignore me</div><script>x()</script>",
           "enrichment": {"employment_type": "full_time", "salary_min": 1, "salary_max": 2,
                          "salary_currency": "PKR", "salary_period": "month"}}

    def test_to_result_contract(self):
        r = fh.to_result(self.JOB)
        self.assertEqual((r["title"], r["date"], r["salary"]), ("Node & API Dev", "2026-11-24", "PKR 1–2/month"))
        self.assertNotIn("ignore me", r["description"])
        self.assertNotIn("x()", r["description"])
        for key in ("id", "title", "company", "location", "date", "url"):
            self.assertIn(key, r)

    def test_empty_source_url_falls_back_to_freehire_page(self):
        r = fh.to_result({**self.JOB, "url": "", "source": "whatjobs-pk", "closed_at": None})
        self.assertEqual(r["url"], "https://freehire.me/jobs/s1")
        self.assertEqual((r["url_origin"], r["source_board"], r["closed_at"]), ("freehire", "whatjobs-pk", None))
        self.assertEqual(fh.to_result(self.JOB)["url_origin"], "source")

    def test_freehire_page_date_is_labeled_aggregator(self):
        url = "https://freehire.me/jobs/s1"
        r = jv.verify_url(url, today=TODAY, fetcher=lambda u: {"code": 200, "body": page(POSTING)})
        self.assertEqual((r["verification"], r["date_source"]), ("verified", "aggregator"))
        self.assertEqual(r["evidence"], "aggregator_page")
        self.assertIsNone(r["fields"]["valid_through"], "freehire's validThrough is not an employer deadline")

    def test_missing_date_is_none(self):
        self.assertIsNone(fh.to_result({**self.JOB, "posted_at": None})["date"])

    def args(self, *argv):
        return fh.parse_args(["search", *argv])

    def test_query_building(self):
        q = dict(fh.build_query(self.args("-q", "node", "--country", "PK", "--jobage", "14")))
        self.assertEqual((q["q"], q["countries"], q["posted_within_days"]), ("node", "PK", "14"))

    @staticmethod
    def opener_returning(payload):
        class R(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        return lambda req, timeout=None: R(json.dumps(payload).encode())

    def test_run_search_with_fake_api(self):
        out = fh.run_search(self.args("-q", "node"), robots=NO_ROBOTS, opener=self.opener_returning(
            {"data": [self.JOB], "meta": {"total": 9}}))
        self.assertEqual((out["meta"]["count"], out["meta"]["total"]), (1, 9))

    def test_unreachable_api_is_a_clean_error(self):
        def down(req, timeout=None):
            raise urllib.error.URLError("no route")
        with self.assertRaises(fh.FreehireError):
            fh.run_search(self.args("-q", "node"), robots=NO_ROBOTS, opener=down)

    def test_503_retries_then_succeeds(self):
        calls = {"n": 0}
        ok = self.opener_returning({"data": []})

        def flaky(req, timeout=None):
            calls["n"] += 1
            if calls["n"] < 3:
                raise urllib.error.HTTPError(req.full_url, 503, "busy", {}, None)
            return ok(req, timeout)
        out = fh.run_search(self.args("-q", "node"), robots=NO_ROBOTS, opener=flaky, sleep=lambda s: None)
        self.assertEqual((out["meta"]["count"], calls["n"]), (0, 3))

    def test_long_retry_after_fails_fast(self):
        def limited(req, timeout=None):
            raise urllib.error.HTTPError(req.full_url, 429, "slow", {"Retry-After": "600"}, None)
        with self.assertRaises(fh.FreehireError):
            fh.run_search(self.args("-q", "node"), robots=NO_ROBOTS, opener=limited, sleep=lambda s: None)

    def test_malformed_body_is_a_clean_error(self):
        class R(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        with self.assertRaises(fh.FreehireError):
            fh.api_get("/x", [], robots=NO_ROBOTS, opener=lambda req, timeout=None: R(b"<html>"))


if __name__ == "__main__":
    unittest.main()
