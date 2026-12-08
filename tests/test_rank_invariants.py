"""Safety invariants of the ranking pipeline (Milestone 0 audit).

These pin rules that must hold no matter what an LLM scoring agent returns:
a high score never overrides a deal-breaker, missing facts never become
verified facts, and aggregator evidence is never labelled as employer
verification. They complement test_rank_improvements.py and test_rank_state.py.
"""
import sys
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "tools"))

import job_facts as jf  # noqa: E402
import rank_state as rs  # noqa: E402

PERFECT = {"technical": 100, "experience": 100, "behavioral": 100, "career": 100}


class WeightInvariants(unittest.TestCase):
    def test_configured_weights_sum_to_one(self):
        self.assertEqual(round(sum(rs.WEIGHTS.values()), 10), 1.0)

    def test_perfect_and_zero_scores(self):
        self.assertEqual(rs.score_result(PERFECT)["score"], 100)
        self.assertEqual(rs.score_result({k: 0 for k in PERFECT})["score"], 0)

    def test_each_weight_is_applied_exactly(self):
        # one dimension at 100, the rest 0 -> score equals that dimension's weight
        for dim, weight in rs.WEIGHTS.items():
            scores = {k: 0 for k in PERFECT}
            scores[dim] = 100
            self.assertEqual(rs.score_result(scores)["score"], round(weight * 100), dim)

    def test_out_of_range_and_non_numeric_scores_are_rejected(self):
        for bad in (-1, 101, True, "90", float("nan"), float("inf")):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                rs.score_result({**PERFECT, "technical": bad})

    def test_pending_behavioral_profile_is_provisional_and_renormalised(self):
        result = rs.score_result(PERFECT, behavioral_pending=True)
        self.assertTrue(result["provisional"])
        self.assertEqual(result["unavailable"], ["behavioral"])
        self.assertAlmostEqual(sum(result["weights"].values()), 1.0, places=3)
        self.assertNotIn("behavioral", result["weights"])

    def test_pending_behavioral_score_is_ignored_not_substituted(self):
        low = rs.score_result({**PERFECT, "behavioral": 0}, behavioral_pending=True)["score"]
        high = rs.score_result({**PERFECT, "behavioral": 100}, behavioral_pending=True)["score"]
        self.assertEqual(low, high)


class BandBoundaries(unittest.TestCase):
    def test_band_edges(self):
        expected = {
            100: "Strong Fit", 75: "Strong Fit", 74: "Good Fit", 60: "Good Fit",
            59: "Moderate Fit", 45: "Moderate Fit", 44: "Weak Fit", 30: "Weak Fit",
            29: "Poor Fit", 0: "Poor Fit",
        }
        for score, name in expected.items():
            self.assertEqual(rs.band(score), name, score)


class DealBreakersCannotBeOutscored(unittest.TestCase):
    def test_location_fail_vetoes_even_a_perfect_score(self):
        row = {"score": 100, "location_verdict": "FAIL"}
        self.assertTrue(rs.is_vetoed(row))

    def test_language_fail_vetoes_even_a_perfect_score(self):
        self.assertTrue(rs.is_vetoed({"score": 100, "language_gate": "FAIL"}))

    def test_unverified_and_flag_are_not_vetoes_but_need_manual_verification(self):
        for verdict in ("UNVERIFIED", "FLAG"):
            row = {"score": 90, "location_verdict": verdict}
            self.assertFalse(rs.is_vetoed(row), verdict)
            self.assertTrue(rs.needs_manual_verification(row), verdict)

    def test_pass_is_neither_vetoed_nor_flagged(self):
        row = {"score": 50, "location_verdict": "PASS"}
        self.assertFalse(rs.is_vetoed(row))
        self.assertFalse(rs.needs_manual_verification(row))

    def test_night_shift_fails_regardless_of_arrangement_or_city(self):
        for arrangement in ("onsite", "hybrid", "remote"):
            verdict = jf.evaluate_location(
                {"work_arrangement": arrangement, "cities": ["Islamabad"], "night_shift": True,
                 "pakistan_eligibility": "allowed"}
            )["verdict"]
            self.assertEqual(verdict, "FAIL", arrangement)

    def test_missing_working_hours_never_pass(self):
        verdict = jf.evaluate_location({"work_arrangement": "onsite", "cities": ["Islamabad"]})["verdict"]
        self.assertEqual(verdict, "UNVERIFIED")


class VerificationHonesty(unittest.TestCase):
    def test_no_verification_is_reported_as_not_verified(self):
        self.assertEqual(rs.verification_label({}), "not verified")

    def test_aggregator_verification_is_never_called_employer_verification(self):
        label = rs.verification_label(
            {"verification": "verified", "evidence": "aggregator_page", "url": "https://freehire.me/jobs/x"}
        )
        self.assertIn("NOT checked", label)
        self.assertNotIn("employer's page", label)

    def test_unclassified_host_is_not_shown_as_employer_site(self):
        label = rs.verification_label({"verification": "verified", "evidence": "unclassified_page"})
        self.assertIn("not shown to be the employer's site", label)


if __name__ == "__main__":
    unittest.main()
