// Never run discovery, refresh a set or submit audio from a benchmark.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { benchmark } from './djAudio.ts'
import sets from './djSets.json' with { type: 'json' }
import pilot from './djPilot.json' with { type: 'json' }

if (process.argv.length !== 3 || process.argv[2] !== '--prod-cache')
  throw Error('Run node evals/djAudio.mjs --prod-cache for a read-only replay.')

const query = `
  const out = []
  for(const id of ${JSON.stringify(sets.map((s) => s.id))}){
    const row = await ctx.db.query("djSets").withIndex("by_video",q=>q.eq("videoId",id)).unique()
    if (!row?.sheet || row.expires <= Date.now()) continue
    const { analysis, observations } = JSON.parse(row.sheet)
    out.push({id,analysis,observations:observations.filter(o=>o.provider==="audd")})
  }
  return out
`
const bin = fileURLToPath(new URL('../node_modules/.bin/convex', import.meta.url))
const data = execFileSync(bin, ['run', '--prod', '--inline-query', query], {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
  encoding: 'utf8',
  timeout: 45000,
  maxBuffer: 2 ** 21,
  stdio: ['ignore', 'pipe', 'ignore'],
})
let cache
try {
  cache = JSON.parse(data)
} catch {
  throw Error('Unreadable benchmark cache')
}
const report = benchmark(sets, pilot, cache)
console.log(JSON.stringify(report, null, 2))
if (!report.complete) process.exitCode = 1
