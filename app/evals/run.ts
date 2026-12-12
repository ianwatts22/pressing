import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { gold, jsonl } from './gold.ts'
import { scoreEngine, scoreRecommendations, type Prediction } from './score.ts'

const { values } = parseArgs({
  options: {
    write: { type: 'boolean' },
    'plant-error': { type: 'boolean' },
    predictions: { type: 'string' },
  },
})

const file = new URL('./releases.v1.jsonl', import.meta.url)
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
function run(split?: 'holdout' | 'development') {
  const rows = split ? gold.filter((c) => c.metadata.split === split) : gold
  const ids = new Set(rows.map((r) => r.id))
  const { metrics, baseline } = scoreEngine(rows, values['plant-error'])
  const predictions = split ? supplied?.filter((p) => ids.has(p.id)) : supplied
  return {
    engine: metrics,
    deterministicShortlistBaseline: scoreRecommendations(rows, baseline),
    ...(predictions && { suppliedRecommendations: scoreRecommendations(rows, predictions) }),
  }
}

const overall = run()
console.log(
  JSON.stringify({ overall, development: run('development'), holdout: run('holdout') }, null, 2),
)
if (overall.engine.errors.length) process.exitCode = 1
