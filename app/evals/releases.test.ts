import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { eligibleForSuggestion } from '../engine/matcher.ts'
import { gold, jsonl } from './gold.ts'
import { predict, scoreEngine, scoreRecommendations } from './score.ts'

it('ships exactly the labeled JSONL with synthetic and human review status on every row', () => {
  const published = readFileSync(new URL('./releases.v1.jsonl', import.meta.url), 'utf8')
  expect(published).toBe(jsonl())
  expect(
    published
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
  ).toStrictEqual(gold)
  expect(new Set(gold.map((c) => c.id)).size).toBe(48)
  expect(new Set(gold.map((c) => c.metadata.category)).size).toBe(9)
  for (const c of gold) {
    expect(c.metadata).toMatchObject({ synthetic: true, reviewed: false, reviewStatus: 'unreviewed' })
    expect(c.metadata.rationale.length).toBeGreaterThan(25)
    expect(Object.keys(c.input).sort()).toEqual(['candidates', 'prior', 'source'])
  }
})

it('keeps every recording family in one split, including repeated source versions', () => {
  const development = gold.filter((c) => c.metadata.split === 'development')
  const holdout = gold.filter((c) => c.metadata.split === 'holdout')
  expect(development).toHaveLength(30)
  expect(holdout).toHaveLength(18)
  for (const c of holdout) {
    expect(
      development.some(
        (other) =>
          c.metadata.family === other.metadata.family ||
          c.input.source.id === other.input.source.id ||
          c.input.source.title === other.input.source.title,
      ),
    ).toBe(false)
  }
})

describe.each(gold)('$id', ({ input, expected }) => {
  it('preserves the intended release and append behavior under reversed candidate order', () => {
    const { recommendationId, ...engine } = expected
    expect(predict(input)).toEqual(engine)
    expect(predict({ ...input, candidates: [...input.candidates].reverse() })).toEqual(engine)
    expect(new Set(input.candidates.map((c) => c.id)).size).toBe(input.candidates.length)
    if (recommendationId !== null) {
      const chosen = input.candidates.find((c) => c.id === recommendationId)
      expect(chosen && eligibleForSuggestion(input.source, chosen)).toBe(true)
    }
  })
})

it('flags a planted compilation swap even if both state and append flag remain correct', () => {
  const { metrics, baseline } = scoreEngine(gold, true)
  expect(metrics).toMatchObject({ exact: 47, wrongAppends: 1, appendPrecision: 15 / 16 })
  expect(metrics.errors.map((e) => e.id)).toEqual(['pr1-01-2'])
  // The baseline rejects compilation suggestions. Also score an unfiltered wrong model answer.
  expect(scoreRecommendations(gold, baseline)).toMatchObject({ wrong: 0, missed: 8 })
  const corrupted = baseline.map((p) => (p.id === 'pr1-01-2' ? { ...p, recommendationId: 'd0121' } : p))
  expect(scoreRecommendations(gold, corrupted)).toMatchObject({ wrong: 1, ineligible: 1 })
  expect(scoreEngine(gold).metrics).toMatchObject({
    exact: 48,
    reviews: 27,
    appends: 16,
    wrongAppends: 0,
  })
})

it('separates cautious automation from editorial suggestions', () => {
  const { baseline } = scoreEngine(gold)
  expect(scoreRecommendations(gold, baseline)).toMatchObject({
    correct: 19,
    wrong: 0,
    missed: 7,
    warrantedReview: 22,
    recall: 19 / 26,
  })
  const allReview = gold.map((c) => ({ id: c.id, recommendationId: null }))
  expect(scoreRecommendations(gold, allReview)).toMatchObject({ precision: null, recall: 0, missed: 26 })
})

it('counts unknown IDs and a false match on an expected review, with order-independent scoring', () => {
  const predictions = gold
    .map((c) => ({ id: c.id, recommendationId: c.expected.recommendationId }))
    .reverse()
  expect(scoreRecommendations(gold, predictions)).toMatchObject({
    correct: 26,
    warrantedReview: 22,
    precision: 1,
    recall: 1,
  })
  const altered = predictions.map((p) =>
    p.id === 'pr1-07-2' ? { ...p, recommendationId: 'unknown' } : p,
  )
  expect(scoreRecommendations(gold, altered)).toMatchObject({
    wrong: 1,
    invalidIds: 1,
    precision: 26 / 27,
    recall: 1,
  })
  expect(() => scoreRecommendations(gold, predictions.slice(1))).toThrow(/one prediction/)
  expect(() => scoreRecommendations(gold, [...predictions, predictions[0]!])).toThrow(/one prediction/)
  expect(() =>
    scoreRecommendations(gold, [
      ...predictions.slice(1),
      { id: 'unrecognized', recommendationId: null },
    ]),
  ).toThrow(/Missing prediction/)
})
