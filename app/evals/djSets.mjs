// Explicit live run against the private launcher. Only timestamps and aggregate scores leave this script.
import { estimatedRecognitionUsd } from './djCosts.ts'
import { readFileSync } from 'node:fs'
import { previewDjSet } from '../engine/djTracklist.ts'
const fixtures = JSON.parse(readFileSync(new URL('./djSets.json', import.meta.url), 'utf8'))
const url = 'http://127.0.0.1:4357'
const rows = []
const lookup = async (id) => {
  const res = await fetch(url + '/video-credits', {
    method: 'POST',
    body: id,
    headers: { 'content-type': 'text/plain', origin: url, 'x-audit': 'local' },
    redirect: 'error',
    signal: AbortSignal.timeout(48000),
  })
  if (!res.ok) throw Error('Lookup failed HTTP ' + res.status)
  const data = await res.json()
  if (data.evidence?.videoId !== id) throw Error('No set evidence returned for ' + id)
  return data
}
for (const { id, name, setSeconds, starts, gaps } of fixtures) {
  const { status, text, evidence: e } = await lookup(id)
  const live = new Map(previewDjSet(text ?? '').cues.map((c) => [c.startSeconds, c]))
  const usable = starts.filter((s) => live.has(s))
  const v = e.verdicts.filter((v) => usable.includes(v.start))
  const count = (state) => v.filter((x) => x.state === state).length
  const row = {
    id,
    name,
    source: status,
    setSeconds,
    eligible: starts.length,
    missing: starts.length - usable.length,
    changed: usable.filter((s) => live.get(s).issues.includes('unknown') !== gaps.includes(s)).length,
    cached: e.cached,
    discovery: e.discovery,
    links: e.links.length,
    lists: e.distinctLists,
    agree: count('corroborated'),
    conflict: count('conflict'),
    gaps: gaps.length,
    leads: v.filter((x) => x.state === 'candidate' && gaps.includes(x.start)).map((x) => x.start),
    supported: count('supported'),
    checks: e.checks.length,
    ...e.recovery,
  }
  if (process.argv.includes('--verify-cache')) {
    const second = await lookup(id)
    if (!second.evidence.cached || second.evidence.revision !== e.revision)
      throw Error('Expected a cached replay for ' + id)
  }
  rows.push(row)
  console.log(JSON.stringify({ ...row, estimatedRecognitionUsd: estimatedRecognitionUsd(row) }))
}
const totals = Object.fromEntries(
  [
    'setSeconds',
    'eligible',
    'missing',
    'changed',
    'links',
    'lists',
    'agree',
    'conflict',
    'gaps',
    'supported',
    'checks',
    'tested',
    'exact',
    'different',
    'abstained',
  ].map((k) => [k, rows.reduce((n, r) => n + r[k], 0)]),
)
console.log(
  JSON.stringify({
    totals: { ...totals, estimatedRecognitionUsd: estimatedRecognitionUsd(totals) },
    leads: rows.flatMap((r) => r.leads).length,
    uncached: rows.filter((r) => !r.cached).length,
  }),
)
if (rows.some((r) => r.missing || r.changed || r.discovery !== 'available' || !Number.isInteger(r.tested)))
  process.exitCode = 1
