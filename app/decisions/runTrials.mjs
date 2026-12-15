import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { trials } from './trials.ts'

const [mode, file] = process.argv.slice(2)
if (!file || !['--run', '--render'].includes(mode))
  throw Error('Use --run results.json or --render results.json')
const template = new URL('./review.html', import.meta.url)
const batch = 5
if (mode === '--run') {
  if (existsSync(file)) throw Error('Use a new output file for each paid run')
  const run = { model: 'gemini-decision-1', at: new Date().toISOString(), trials, rows: [] }
  writeFileSync(file, JSON.stringify(run), { flag: 'wx', mode: 0o600 })
  for (let start = 0; start < trials.length; start += batch) {
    const count = Math.min(batch, trials.length - start)
    let raw
    try {
      raw = execFileSync(
        'node_modules/.bin/convex',
        ['run', '--prod', 'adjudicate:creditTrial', JSON.stringify({ start, count })],
        { encoding: 'utf8', timeout: 120000 },
      )
    } catch {
      console.error('Convex call failed. Check the last completed batch before running again.')
      process.exitCode = 1
      break
    }
    const { rows, fixtures } = JSON.parse(raw)
    if (fixtures !== JSON.stringify(trials.slice(start, start + count)))
      throw Error('Deployed examples differ from local revision')
    run.rows.push(...rows)
    writeFileSync(file, JSON.stringify(run))
    console.log(run.rows.length, 'responses')
    const failure = rows.find((r) => r.result.kind === 'review')
    if (failure || rows.length !== count * 2) {
      console.error('Incomplete trial', failure?.result.reason ?? 'missing responses')
      process.exitCode = 1
      break
    }
  }
}
const run = JSON.parse(readFileSync(file, 'utf8'))
if (!run.rows.length) throw Error('No results')
const html = readFileSync(template, 'utf8').replace(/\/\*TRIAL_DATA\*\/\s*null/, () =>
  JSON.stringify(run).replaceAll('<', '\\u003c'),
)
writeFileSync(file + '.html', html)
console.log('Review at', file + '.html')
