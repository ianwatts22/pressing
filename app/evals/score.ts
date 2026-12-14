import { eligibleForSuggestion, manifest, plan } from '../engine/matcher.ts'
import type { Scope, State } from '../engine/types.ts'
import type { GoldRow } from './gold.ts'

export type Prediction = { id: string; recommendationId: string | null }
export type EngineResult = { state: State; targetId: string | null; append: boolean }

export function predict(
  { source, prior, candidates }: GoldRow['input'],
  metadata?: GoldRow['metadata'],
): EngineResult {
  const scope: Scope = [
    'fixture',
    metadata?.sourceFormat ?? 'origin',
    metadata?.destinationFormat ?? 'destination',
    metadata?.storefront ?? 'XZ',
  ]
  const rows = plan({
    name: 'Synthetic release review',
    source: [...prior, source],
    destination: candidates,
    scope,
  })
  const { state, track } = rows.at(-1)!
  // Compare the contribution of this row only. Prior rows may have already appended this ID.
  const priorLength = manifest(rows.slice(0, -1), scope).append.length
  const additions = manifest(rows, scope).append.slice(priorLength)
  if (additions.length > 1 || (additions.length && additions[0] !== track?.id)) {
    throw Error('Preview and export disagree for ' + source.id)
  }
  return { state, targetId: track?.id ?? null, append: additions.length === 1 }
}

const ratio = (n: number, d: number) => (d ? n / d : null)

export function scoreEngine(rows: GoldRow[], plantError = false) {
  let appends = 0,
    desired = 0,
    correctAppends = 0,
    duplicateAppends = 0,
    reviews = 0
  const errors: { id: string; actual: EngineResult }[] = []
  const baseline: Prediction[] = []
  for (const { id, input, expected, metadata } of rows) {
    const actual = predict(input, metadata)
    if (plantError && id === 'pr1-01-2') {
      actual.targetId = input.candidates[0]!.id
    }
    if (
      actual.state !== expected.state ||
      actual.targetId !== expected.targetId ||
      actual.append !== expected.append
    )
      errors.push({ id, actual })
    if (actual.state === 'review') reviews++
    if (expected.append) desired++
    if (actual.append) {
      appends++
      if (expected.append && actual.targetId === expected.targetId) correctAppends++
      if (expected.state === 'present') duplicateAppends++
    }
    const chosen = input.candidates.find((t) => t.id === actual.targetId)
    const recommendationId = chosen && eligibleForSuggestion(input.source, chosen) ? chosen.id : null
    baseline.push({ id, recommendationId })
  }
  return {
    metrics: {
      count: rows.length,
      exact: rows.length - errors.length,
      reviews,
      appends,
      wrongAppends: appends - correctAppends,
      duplicateAppends,
      appendPrecision: ratio(correctAppends, appends),
      appendRecall: ratio(correctAppends, desired),
      reviewRate: ratio(reviews, rows.length),
      errors,
    },
    baseline,
  }
}

export function scoreRecommendations(rows: GoldRow[], predictions: Prediction[]) {
  const byId = new Map(predictions.map((p) => [p.id, p.recommendationId]))
  if (byId.size !== predictions.length || byId.size !== rows.length)
    throw Error('Expected one prediction per case')
  let correct = 0,
    wrong = 0,
    missed = 0,
    warrantedReview = 0,
    invalidIds = 0,
    ineligible = 0
  const errors: Prediction[] = []
  for (const { id, input, expected } of rows) {
    const selected = byId.get(id)
    if (selected === undefined) throw Error('Missing prediction for ' + id)
    if (selected !== expected.recommendationId) errors.push({ id, recommendationId: selected })
    if (selected === null) {
      if (expected.recommendationId === null) warrantedReview++
      else missed++
      continue
    }
    const target = input.candidates.find((t) => t.id === selected)
    if (!target) invalidIds++
    else if (!eligibleForSuggestion(input.source, target)) ineligible++
    if (selected === expected.recommendationId) correct++
    else wrong++
  }
  return {
    count: rows.length,
    correct,
    wrong,
    missed,
    warrantedReview,
    invalidIds,
    ineligible,
    precision: ratio(correct, correct + wrong),
    recall: ratio(correct, rows.filter((r) => r.expected.recommendationId !== null).length),
    reviewRate: ratio(missed + warrantedReview, rows.length),
    errors,
  }
}
