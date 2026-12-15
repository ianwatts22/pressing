import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { analyze, adaptivePlan } from './adaptive.mjs'
import { identifyWindows, localOnly, seconds } from './scan.mjs'

async function readPlan(path) {
  const info = await stat(path)
  if (!info.isFile() || info.size > 1024 * 1024) throw Error('Choose a local verification plan up to 1 MiB.')
  const plan = JSON.parse(await readFile(path, 'utf8'))
  if (
    typeof plan?.videoId !== 'string' ||
    !/^[a-zA-Z0-9_-]{11}$/.test(plan.videoId) ||
    typeof plan.revision !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(plan.revision) ||
    !Array.isArray(plan.checks)
  )
    throw Error('Invalid video ID, revision or verification checks.')
  for (const item of plan.checks) {
    if (
      !Number.isFinite(item?.start) ||
      item.start < 0 ||
      !Number.isFinite(item.end) ||
      item.end <= item.start ||
      typeof item.reason !== 'string' ||
      !item.reason.trim() ||
      (item.exclude !== undefined &&
        (!Array.isArray(item.exclude) ||
          item.exclude.some((x) => !Number.isFinite(x) || x < item.start || x + seconds > item.end)))
    )
      throw Error('Invalid check bounds, reason or excluded offsets.')
  }
  const ordered = plan.checks.toSorted((a, b) => a.start - b.start)
  if (ordered.some((item, i) => i && item.start < ordered[i - 1].end))
    throw Error('Verification checks overlap. No clips sent.')
  return plan
}

export function schedule(frames, checks) {
  const windows = []
  const skipped = []
  for (const { start, end: requestedEnd, reason, exclude = [] } of checks) {
    // YouTube rounds durations while the decoder counts complete seconds.
    if (requestedEnd > frames.length + 1 || start >= frames.length)
      throw Error('Verification plan exceeds the recording. No clips sent.')
    const end = Math.min(requestedEnd, frames.length)
    if (end - start < 30) {
      skipped.push({ start, reason: 'too_short' })
      continue
    }
    const from = Math.ceil(start + 5)
    const segment = frames.slice(from, Math.floor(end - 5))
    // Treat every second covered by a disputed clip as a gap, without altering the recording.
    for (const offset of exclude) {
      const left = Math.max(0, Math.floor(offset) - from)
      segment.fill({ level: 0 }, left, Math.ceil(offset + seconds) - from)
    }
    // A late breakdown can already belong to the next track, especially on imprecise cue sheets.
    const inset = Math.max(0, Math.floor((end - start) / 4) - 5)
    const choose = (padding) =>
      adaptivePlan(segment, [[padding, segment.length - padding]], 1, seconds).offsets[0]
    const local = (end - start >= 60 ? choose(inset) : undefined) ?? choose(0)
    if (local === undefined)
      skipped.push({ start, reason: exclude.length ? 'no_fresh_window' : 'no_audible_window' })
    else windows.push({ start, end, reason, offset: from + local })
  }
  return { windows, skipped }
}

function observation({ start, offset }, candidates) {
  if (!candidates.length) return { start, offset, artist: '', title: '', score: 0, margin: 0 }
  for (const c of candidates) {
    if (
      !Number.isFinite(c?.score) ||
      c.score < 0 ||
      c.score > 100 ||
      typeof c.artist !== 'string' ||
      !c.artist.trim() ||
      typeof c.title !== 'string' ||
      !c.title.trim()
    )
      throw Error('Invalid recognition candidate. Stopped verification.')
  }
  const [best, next] = candidates.toSorted((a, b) => b.score - a.score)
  const { artist, title, score } = best
  if (artist.length > 2048 || title.length > 512)
    return { start, offset, artist: '', title: '', score: 0, margin: 0 }
  return { start, offset, artist, title, score, margin: score - (next?.score ?? 0) }
}

export async function run(args, env, request = fetch) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { send: { type: 'boolean' }, budget: { type: 'string' } },
  })
  if (positionals.length !== 2) throw Error('Usage: node verify.mjs AUDIO PLAN.json [--send --budget N]')
  const budget = Number(values.budget)
  if ((values.send || values.budget !== undefined) && (!Number.isSafeInteger(budget) || budget < 1))
    throw Error('Provide a positive integer --budget before sending clips.')
  const file = resolve(positionals[0])
  if (!(await stat(file)).isFile()) throw Error('Choose a regular local recording.')
  const { videoId, revision, checks, expiresAt } = await readPlan(positionals[1])
  function requireCurrentPlan() {
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())
      throw Error('Verification plan expired or missing its expiry. Refresh it before sending more clips.')
  }
  if (values.send) requireCurrentPlan()
  const { windows, skipped } = schedule(await analyze(file, localOnly), checks)
  if (!values.send)
    return {
      mode: 'preview',
      expiresAt,
      videoId,
      revision,
      windowSeconds: seconds,
      maxRequests: windows.length,
      windows,
      skipped,
    }
  if (!windows.length) throw Error('No eligible verification windows. No clips sent.')
  const offsets = windows.map((w) => w.offset)
  const observations = await Array.fromAsync(
    identifyWindows(file, offsets, budget, env, (url, options) => {
      requireCurrentPlan()
      return request(url, options)
    }),
    ({ candidates }, i) => observation(windows[i], candidates),
  )
  return { videoId, revision, observations }
}

if (import.meta.main) {
  run(process.argv.slice(2), process.env)
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
}
