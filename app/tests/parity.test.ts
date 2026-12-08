import { describe, expect, it } from 'vitest'
import golden from './golden.json'
import { evaluateLocation } from '../src/backend/rules/location'
import { band, scoreResult } from '../src/backend/rules/scoring'

describe('TypeScript rules match the Python reference (tools/job_facts.py, tools/rank_state.py)', () => {
  it('location verdicts, reasons and unverified lists', () => {
    for (const c of golden.location) {
      expect(evaluateLocation(c.facts as never), JSON.stringify(c.facts)).toEqual(c.result)
    }
  })
  it('overall score, provisional flag, weights and band', () => {
    for (const c of golden.score) {
      const r = scoreResult(c.scores, c.pending)
      expect(r.score, JSON.stringify(c)).toBe(c.score)
      expect(r.provisional).toBe(c.provisional)
      expect(r.weights).toEqual(c.weights)
      expect(band(r.score)).toBe(c.band)
    }
  })
})
