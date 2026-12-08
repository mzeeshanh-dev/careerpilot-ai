// Deterministic overall score, bands and veto. Port of tools/rank_state.py
// (score_result, band, is_vetoed). AI supplies the four dimension scores;
// code owns the weights, rounding, provisional handling and vetoes.
export const WEIGHTS = { technical: 0.30, experience: 0.25, behavioral: 0.15, career: 0.30 } as const
export type Dimension = keyof typeof WEIGHTS
export const BANDS: [number, string][] = [[75, 'Strong Fit'], [60, 'Good Fit'], [45, 'Moderate Fit'], [30, 'Weak Fit'], [0, 'Poor Fit']]

export interface ScoreResult {
  score: number
  provisional: boolean
  weights: Partial<Record<Dimension, number>>
  unavailable: Dimension[]
  scores: Record<Dimension, number | null>
}

// Integer arithmetic in hundredths avoids binary-float drift (59.5 must stay 59.5).
const hundredths = (n: number) => Math.round(n * 100)
const weightPct = (w: number) => Math.round(w * 100)

export function scoreResult(
  scores: Partial<Record<Dimension, number | null>>,
  behavioralPending = false,
  alsoUnavailable: Dimension[] = []   // dimensions that cannot be assessed; excluded and the result is provisional
): ScoreResult {
  const unavailable: Dimension[] = []
  const values = {} as Record<Dimension, number | null>
  for (const dim of Object.keys(WEIGHTS) as Dimension[]) {
    const v = scores[dim]
    if (alsoUnavailable.includes(dim) || (dim === 'behavioral' && (behavioralPending || (dim in scores && v === null)))) {
      unavailable.push(dim); values[dim] = null; continue
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`missing or non-numeric score '${dim}'`)
    if (v < 0 || v > 100) throw new Error(`score '${dim}' must be between 0 and 100`)
    values[dim] = v
  }
  const used = (Object.keys(WEIGHTS) as Dimension[]).filter((d) => !unavailable.includes(d))
  const scale = used.reduce((s, d) => s + weightPct(WEIGHTS[d]), 0)
  const numerator = used.reduce((s, d) => s + hundredths(values[d] as number) * weightPct(WEIGHTS[d]), 0)
  // numerator / (scale * 100) with round-half-up
  const score = Math.floor((numerator * 2 + scale * 100) / (scale * 200))
  const weights: Partial<Record<Dimension, number>> = {}
  for (const d of used) weights[d] = Math.round((weightPct(WEIGHTS[d]) / scale) * 10000) / 10000
  return { score, provisional: unavailable.length > 0, weights, unavailable, scores: values }
}

export function band(score: number): string {
  for (const [floor, name] of BANDS) if (score >= floor) return name
  return 'Poor Fit'
}

export interface GateInputs { locationVerdict?: string | null; languageGate?: string | null }
/** Only a literal FAIL vetoes. UNVERIFIED/FLAG stay ranked but need manual verification. */
export const isVetoed = (g: GateInputs) => g.locationVerdict === 'FAIL' || g.languageGate === 'FAIL'
export const needsManualVerification = (g: GateInputs) =>
  !isVetoed(g) && (g.locationVerdict === 'UNVERIFIED' || g.locationVerdict === 'FLAG')
