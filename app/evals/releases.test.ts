import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { eligibleForSuggestion } from '../engine/matcher.ts'
import { gold, jsonl, providerCases } from './cases.ts'
import { jsonl as original } from './gold.ts'
import { predict, scoreEngine, scoreRecommendations } from './score.ts'

it('ships exactly the labeled JSONL with synthetic and human review status on every row', () => {
  expect(readFileSync(new URL('./releases.v1.jsonl', import.meta.url), 'utf8')).toBe(original())
  const published = readFileSync(new URL('./releases.v2.jsonl', import.meta.url), 'utf8')
  expect(published).toBe(jsonl())
  expect(
    published
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
  ).toStrictEqual(gold)
  expect(new Set(gold.map((c) => c.id)).size).toBe(160)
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
  expect(development).toHaveLength(106)
  expect(holdout).toHaveLength(54)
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

describe.each(gold)('$id', ({ input, expected, metadata }) => {
  it('preserves the intended release and append behavior under reversed candidate order', () => {
    const { recommendationId, ...engine } = expected
    expect(predict(input, metadata)).toEqual(engine)
    expect(predict({ ...input, candidates: [...input.candidates].reverse() }, metadata)).toEqual(engine)
    expect(new Set(input.candidates.map((c) => c.id)).size).toBe(input.candidates.length)
    if (recommendationId !== null) {
      const chosen = input.candidates.find((c) => c.id === recommendationId)
      expect(chosen && eligibleForSuggestion(input.source, chosen)).toBe(true)
    }
  })
})

it('flags a planted compilation swap even if both state and append flag remain correct', () => {
  const { metrics, baseline } = scoreEngine(gold, true)
  expect(metrics).toMatchObject({ exact: 159, wrongAppends: 1, appendPrecision: 40 / 41 })
  expect(metrics.errors.map((e) => e.id)).toEqual(['pr1-01-2'])
  // The baseline rejects compilation suggestions. Also score an unfiltered wrong model answer.
  expect(scoreRecommendations(gold, baseline)).toMatchObject({ wrong: 0, missed: 37 })
  const corrupted = baseline.map((p) => (p.id === 'pr1-01-2' ? { ...p, recommendationId: 'd0121' } : p))
  expect(scoreRecommendations(gold, corrupted)).toMatchObject({ wrong: 1, ineligible: 1 })
  expect(scoreEngine(gold).metrics).toMatchObject({
    exact: 160,
    reviews: 109,
    appends: 41,
    wrongAppends: 0,
  })
})

it('separates cautious automation from editorial suggestions', () => {
  const { baseline } = scoreEngine(gold)
  expect(scoreRecommendations(gold, baseline)).toMatchObject({
    correct: 48,
    wrong: 0,
    missed: 36,
    warrantedReview: 76,
    recall: 48 / 84,
  })
  const allReview = gold.map((c) => ({ id: c.id, recommendationId: null }))
  expect(scoreRecommendations(gold, allReview)).toMatchObject({ precision: null, recall: 0, missed: 84 })
})

it('counts unknown IDs and a false match on an expected review, with order-independent scoring', () => {
  const predictions = gold
    .map((c) => ({ id: c.id, recommendationId: c.expected.recommendationId }))
    .reverse()
  expect(scoreRecommendations(gold, predictions)).toMatchObject({
    correct: 84,
    warrantedReview: 76,
    precision: 1,
    recall: 1,
  })
  const altered = predictions.map((p) =>
    p.id === 'pr1-07-2' ? { ...p, recommendationId: 'unknown' } : p,
  )
  expect(scoreRecommendations(gold, altered)).toMatchObject({
    wrong: 1,
    invalidIds: 1,
    precision: 84 / 85,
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

it('retains the provider envelopes behind every new normalized example', () => {
  expect(providerCases).toHaveLength(112)
  expect(new Set(providerCases.map((c) => c.metadata.storefront)).size).toBe(19)
  const formats = new Set(
    providerCases.flatMap(({ metadata: m }) => [m.sourceFormat, m.destinationFormat]),
  )
  expect(formats.size).toBe(9)
  for (const { metadata: m } of providerCases) {
    for (const [format, body] of [
      [m.sourceFormat, m.responses.source],
      [m.destinationFormat, m.responses.destination],
    ] as const) {
      if (format === 'youtube-music-csv')
        expect(body).toMatch(/^Video ID,Song Title,Album Title,Artist Name/)
      else expect(() => JSON.parse(body)).not.toThrow()
    }
  }
})
