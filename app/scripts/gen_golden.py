"""Generate tests/golden.json from the Python reference implementation.
Run from the repo root:  python app/scripts/gen_golden.py
The TypeScript port must reproduce these outputs exactly (tests/parity.test.ts)."""
import itertools, json, random, sys
from pathlib import Path
root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / "tools"))
import job_facts as jf, rank_state as rs

arr = [None, "onsite", "hybrid", "remote"]
cities = [None, ["Islamabad"], ["Rawalpindi", "Karachi"], ["Lahore"], ["Karachi"], ["Dubai"], ["Atlantis"], ["Karachi", "Lahore"]]
country = [None, "Pakistan", "India"]
night = [None, True, False]
elig = [None, "allowed", "not_allowed"]
loc = []
for a, c, k, n, e in itertools.product(arr, cities, country, night, elig):
    facts = dict(work_arrangement=a, cities=c, country=k, night_shift=n, pakistan_eligibility=e)
    r = jf.evaluate_location(facts)
    loc.append({"facts": facts, "result": r})

rnd = random.Random(7)
vals = [0, 30, 44.5, 45, 59.5, 60, 74.5, 75, 100, 12.25, 87.75, 33.3]
score = []
for _ in range(400):
    s = {d: rnd.choice(vals) for d in rs.WEIGHTS}
    pend = rnd.random() < 0.4
    r = rs.score_result(s, pend)
    score.append({"scores": s, "pending": pend, "score": r["score"], "provisional": r["provisional"],
                  "weights": r["weights"], "band": rs.band(r["score"])})
json.dump({"location": loc, "score": score}, open(root / "app" / "tests" / "golden.json", "w"), indent=1)
print(len(loc), len(score))
