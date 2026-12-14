import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import * as v1 from './gold.ts'
import * as v2 from './cases.ts'
import { scoreEngine, scoreRecommendations, type Prediction } from './score.ts'

const { values } = parseArgs({
  options: {
    write: { type: 'boolean' },
    v1: { type: 'boolean' },
    'plant-error': { type: 'boolean' },
    predictions: { type: 'string' },
  },
})

const { gold, jsonl }: { gold: v1.GoldRow[]; jsonl: () => string } = values.v1 ? v1 : v2
const file = new URL(values.v1 ? './releases.v1.jsonl' : './releases.v2.jsonl', import.meta.url)
if (values.write) writeFileSync(file, jsonl())
if (readFileSync(file, 'utf8') !== jsonl())
  throw Error('Gold labels and JSONL differ. Check the diff before regenerating with --write.')

function loadPredictions(path: string): Prediction[] {
  return readFileSync(path, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line, i) => {
      const value = JSON.parse(line)
      if (
        typeof value?.id !== 'string' ||
        (value.recommendationId !== null && typeof value.recommendationId !== 'string')
      ) {
        throw Error('Invalid prediction at line ' + (i + 1))
      }
      return { id: value.id, recommendationId: value.recommendationId }
    })
}

const supplied = values.predictions === undefined ? undefined : loadPredictions(values.predictions)
function run(rows = gold) {
  const ids = new Set(rows.map((r) => r.id))
  const { metrics, baseline } = scoreEngine(rows, values['plant-error'])
  const predictions = rows === gold ? supplied : supplied?.filter((p) => ids.has(p.id))
  return {
    engine: metrics,
    deterministicShortlistBaseline: scoreRecommendations(rows, baseline),
    ...(predictions && { suppliedRecommendations: scoreRecommendations(rows, predictions) }),
  }
}

function breakdown(field: 'sourceFormat' | 'destinationFormat' | 'category') {
  const keys = new Set(gold.map((row) => row.metadata[field] ?? 'normalized'))
  return Object.fromEntries(
    [...keys].map((key) => {
      const rows = gold.filter((row) => (row.metadata[field] ?? 'normalized') === key)
      const { engine, deterministicShortlistBaseline, suppliedRecommendations } = run(rows)
      const shortlist = suppliedRecommendations ?? deterministicShortlistBaseline
      return [
        key,
        {
          count: rows.length,
          exact: engine.exact,
          reviews: engine.reviews,
          wrongAppends: engine.wrongAppends,
          correctSuggestions: shortlist.correct,
          wrongSuggestions: shortlist.wrong,
          missedSuggestions: shortlist.missed,
        },
      ]
    }),
  )
}

const overall = run()
console.log(
  JSON.stringify(
    {
      overall,
      development: run(gold.filter((row) => row.metadata.split === 'development')),
      holdout: run(gold.filter((row) => row.metadata.split === 'holdout')),
      breakdown: {
        suggestions: supplied ? 'supplied' : 'deterministic baseline',
        source: breakdown('sourceFormat'),
        destination: breakdown('destinationFormat'),
        category: breakdown('category'),
      },
    },
    null,
    2,
  ),
)
if (overall.engine.errors.length) process.exitCode = 1
