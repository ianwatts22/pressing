import { execFile } from 'node:child_process'
import { adaptivePlan, analyze, unknownRanges } from './adaptive.mjs'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

const exec = promisify(execFile)
export const seconds = 10
const sampleRate = 16000
const pcmBytes = seconds * sampleRate * 2
export const localOnly = [
  '-v',
  'error',
  '-protocol_whitelist',
  'file,pipe',
  '-format_whitelist',
  'wav,mp3,flac,aac,ogg,mov,matroska,aiff',
]

export function plan(duration, stride = 45) {
  if (!Number.isFinite(duration) || duration < seconds || duration > 86400) {
    throw Error('Choose a local recording between 10 seconds and 24 hours long.')
  }
  if (!Number.isInteger(stride) || stride < 10 || stride > 300) throw Error('Stride must be 10–300 seconds.')
  const offsets = []
  for (let offset = 0; offset + seconds <= duration; offset += stride) offsets.push(offset)
  return offsets
}

export function wav(pcm) {
  if (pcm.byteLength !== pcmBytes) throw Error('Expected exactly 10 seconds of audio.')
  const data = Buffer.alloc(44 + pcmBytes)
  data.write('RIFF')
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(sampleRate, 24)
  data.writeUInt32LE(sampleRate * 2, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(pcmBytes, 40)
  data.set(pcm, 44)
  return data
}

export async function clipAt(file, offset) {
  const { stdout } = await exec(
    'ffmpeg',
    [
      '-nostdin',
      ...localOnly,
      '-ss',
      String(offset),
      '-i',
      file,
      '-map',
      '0:a:0',
      '-t',
      String(seconds),
      '-ar',
      String(sampleRate),
      '-ac',
      '1',
      '-f',
      's16le',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: pcmBytes + 4096, timeout: 30000 },
  )
  return wav(stdout)
}

function clock(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

export function summarize(windows) {
  const tracks = []
  const pending = []
  let current
  for (const { offsetSeconds, candidates } of windows) {
    const [first, second] = candidates
    const reason = !first
      ? 'no_match'
      : first.score < 85
        ? 'low_score'
        : second && first.score - second.score < 5
          ? 'ambiguous'
          : null
    if (reason) {
      pending.push({ offsetSeconds, reason })
      continue
    }
    if (current && current.id === first.id) {
      current.hits++
      current.score = Math.max(first.score, current.score)
      continue
    }
    current = { ...first, time: clock(offsetSeconds), hits: 1 }
    tracks.push(current)
  }
  return { tracks, pending, windows }
}

function endpoint(raw) {
  if (!raw) throw Error('Set PRESSING_SCAN_URL to the private /identify endpoint.')
  const url = new URL(raw)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    url.pathname !== '/identify' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
  ) {
    throw Error('Use a private HTTPS /identify endpoint or loopback development URL.')
  }
  return url
}

export async function run(args, env, request = fetch) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      send: { type: 'boolean' },
      budget: { type: 'string' },
      stride: { type: 'string' },
      adaptive: { type: 'boolean' },
      cues: { type: 'string' },
    },
  })
  if (positionals.length !== 1)
    throw Error('Usage: node scan.mjs INPUT [--stride 45 | --adaptive [--cues FILE]] [--send] [--budget N]')
  if (values.adaptive && values.stride !== undefined) throw Error('Choose either --stride or --adaptive.')
  if (values.cues !== undefined && !values.adaptive) throw Error('--cues requires --adaptive.')
  const budget = Number(values.budget)
  if ((values.send || values.budget !== undefined) && (!Number.isSafeInteger(budget) || budget < 1))
    throw Error('Provide a positive integer --budget before sending clips.')
  const file = resolve(positionals[0])
  if (!(await stat(file)).isFile()) throw Error('Choose a regular local recording.')
  // Container duration can be a bitrate estimate. Plan only within decoded whole seconds.
  const frames = values.adaptive ? await analyze(file, localOnly) : null
  const duration = frames
    ? frames.length
    : Number(
        (
          await exec(
            'ffprobe',
            [...localOnly, '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
            { timeout: 30000 },
          )
        ).stdout.trim(),
      )
  const stride = Number(values.stride ?? 45)
  let offsets = plan(duration, stride)
  let strategy = { stride }
  if (values.adaptive) {
    const limit = values.budget === undefined ? offsets.length : Math.min(budget, offsets.length)
    const ranges = await unknownRanges(values.cues, duration)
    if (!ranges.length) throw Error('No unknown cues to check. No clips sent.')
    const result = adaptivePlan(frames, ranges, limit, seconds)
    offsets = result.offsets
    if (!offsets.length) throw Error('No complete audible windows were found. No clips sent.')
    strategy = {
      adaptive: true,
      skippedForBudget: result.skippedForBudget,
      ...(values.cues ? { unknownCues: ranges.length, unsampledCues: result.unsampledRanges } : {}),
    }
  }
  const summary = { duration, ...strategy, windowSeconds: seconds, maxRequests: offsets.length }
  if (!values.send) return { ...summary, mode: 'preview', offsets }
  const windows = await Array.fromAsync(identifyWindows(file, offsets, budget, env, request))
  return { ...summary, mode: 'recognition', ...summarize(windows) }
}

export async function* identifyWindows(file, offsets, budget, env, request) {
  if (!Number.isSafeInteger(budget) || budget < offsets.length) {
    throw Error(`This scan needs a budget of at least ${offsets.length}. No clips sent.`)
  }
  const url = endpoint(env.PRESSING_SCAN_URL)
  if (!env.PRESSING_SCAN_TOKEN) throw Error('Missing PRESSING_SCAN_TOKEN.')
  for (const offsetSeconds of offsets) {
    const body = await clipAt(file, offsetSeconds)
    const response = await request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav', Authorization: 'Bearer ' + env.PRESSING_SCAN_TOKEN },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    })
    if (!response.ok)
      throw Error(
        `Stopped at ${clock(offsetSeconds)} (HTTP ${response.status}). Earlier calls may be billable.`,
      )
    const { cached, candidates } = await response.json()
    if (!Array.isArray(candidates)) throw Error('Unexpected recognition response.')
    yield { offsetSeconds, cached, candidates }
  }
}

if (import.meta.main) {
  run(process.argv.slice(2), process.env)
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
}
