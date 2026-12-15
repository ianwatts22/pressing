import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, stat } from 'node:fs/promises'

const rate = 8000
const frameBytes = rate * 2
const context = 8
const maxSpan = 120
const minSpacing = 15

// Haar detail energy across six octaves. Normalizing by level makes beat volume
// and gain changes much less important than sustained changes in tone.
function feature(pcm, samples) {
  for (let i = 0; i < rate; i++) samples[i] = pcm.readInt16LE(i * 2)
  const bands = []
  for (let size = rate; size >= 250; size /= 2) {
    let energy = 0
    for (let i = 0; i < size; i += 2) {
      const a = samples[i],
        b = samples[i + 1]
      samples[i / 2] = (a + b) / 2
      energy += (a - b) ** 2
    }
    bands.push(energy / (2 * size))
  }
  const level = Math.sqrt(bands.reduce((a, b) => a + b))
  return { level, bands: bands.map((x) => Math.sqrt(x) / (level || 1)) }
}

export async function analyze(file, localOnly) {
  const child = spawn(
    'ffmpeg',
    [
      '-nostdin',
      ...localOnly,
      '-xerror',
      '-i',
      file,
      '-map',
      '0:a:0',
      '-ac',
      '1',
      '-ar',
      String(rate),
      '-f',
      's16le',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const frames = []
  async function read() {
    const samples = new Float64Array(rate)
    let buffer = Buffer.alloc(0)
    for await (const chunk of child.stdout) {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= frameBytes) {
        if (frames.length >= 86400) throw Error('Recording exceeds 24 hours. No clips sent.')
        frames.push(feature(buffer, samples))
        buffer = buffer.subarray(frameBytes)
      }
    }
  }
  try {
    const [[status]] = await Promise.all([once(child, 'close'), read()])
    if (frames.length === 86400 && buffer.length) throw Error('Recording exceeds 24 hours. No clips sent.')
    if (status !== 0) throw Error('Could not decode the complete recording. No clips sent.')
    return frames
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
}

export async function unknownRanges(path, duration) {
  if (path === undefined) return [[0, Math.floor(duration)]]
  const info = await stat(path)
  if (!info.isFile() || info.size > 1024 * 1024) throw Error('Choose a local cue list up to 1 MiB.')
  const { previewDjSet } = await import('../app/engine/djTracklist.ts')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path))
  const { cues } = previewDjSet(text, { normalizeMarkers: true })
  if (!cues.length) throw Error('The cue list is empty.')
  const ranges = []
  for (const [i, cue] of cues.entries()) {
    const start = cue.startSeconds
    if (
      start === null ||
      start >= duration ||
      !cue.layers.length ||
      cue.layers.some((layer) => !layer.artist || !layer.title) ||
      cue.issues.some((x) => !['unknown', 'layered', 'unreleased'].includes(x))
    )
      throw Error(`Check the timestamp or track on cue line ${cue.line}. No clips sent.`)
    if (cue.layers.some((layer) => layer.unknown))
      ranges.push([start, cues[i + 1]?.startSeconds ?? Math.floor(duration)])
  }
  return ranges
}

function distance(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2
  return Math.sqrt(sum)
}

function average(frames, from) {
  const bands = Array(frames[from].bands.length).fill(0)
  for (let i = from; i < from + context; i++)
    for (let j = 0; j < bands.length; j++) bands[j] += frames[i].bands[j] / context
  return bands
}

function boundaries(frames, start, end) {
  const peaks = []
  for (let i = start + context; i <= end - context; i++) {
    const change = distance(average(frames, i - context), average(frames, i))
    if (change < 0.31) continue
    const previous = peaks.at(-1)
    if (!previous || i - previous.i >= minSpacing) peaks.push({ i, change })
    else if (previous.change < change) Object.assign(previous, { i, change })
  }
  return [start, ...peaks.map((peak) => peak.i), end]
}

// Prefer a stable, level window close to the middle of each section.
function representative(frames, start, end, seconds) {
  let best,
    lowest = Infinity
  for (let offset = start; offset + seconds <= end; offset++) {
    const center = Math.abs(offset + seconds / 2 - (start + end) / 2)
    if (center > 15) continue
    let lo = Infinity,
      hi = 0,
      drift = 0
    for (let i = offset; i < offset + seconds; i++) {
      lo = Math.min(lo, frames[i].level)
      hi = Math.max(hi, frames[i].level)
      drift += distance(frames[i].bands, frames[offset].bands)
    }
    const score = center / (end - start) + drift / seconds + (1 - lo / hi)
    if (score < lowest) {
      lowest = score
      best = offset
    }
  }
  return best
}

export function adaptivePlan(frames, ranges, budget, seconds) {
  const floor = Math.max(32, frames.reduce((max, f) => Math.max(max, f.level), 0) * 0.01)
  const candidates = []
  const firstPass = []
  for (const [start, end] of ranges) {
    const before = candidates.length
    let i = start
    while (i < end) {
      while (i < end && frames[i].level < floor) i++
      const from = i
      while (i < end && frames[i].level >= floor) i++
      const cuts = boundaries(frames, from, i)
      for (let k = 1; k < cuts.length; k++) {
        const length = cuts[k] - cuts[k - 1]
        if (length < seconds) continue
        const n = Math.ceil(length / maxSpan)
        const edge = (j) => cuts[k - 1] + Math.floor((j * length) / n)
        for (let j = 0; j < n; j++) {
          const offset = representative(frames, edge(j), edge(j + 1), seconds)
          candidates.push(offset)
        }
      }
    }
    // The earliest feasible window leaves the most room for the next cue.
    const first = candidates
      .slice(before)
      .find((x) => !firstPass.length || x - firstPass.at(-1) >= minSpacing)
    if (first !== undefined) firstPass.push(first)
  }
  const spaced = []
  let next = 0
  for (const x of candidates) {
    if (x === firstPass[next]) next++
    else if (
      (spaced.length && x - spaced.at(-1) < minSpacing) ||
      (next < firstPass.length && firstPass[next] - x < minSpacing)
    )
      continue
    spaced.push(x)
  }
  let offsets = spaced
  if (spaced.length > budget) {
    if (ranges.length === 1) offsets = spread(spaced, budget)
    else if (firstPass.length >= budget) offsets = spread(firstPass, budget)
    else {
      const used = new Set(firstPass)
      const extras = spread(
        spaced.filter((x) => !used.has(x)),
        budget - used.size,
      )
      offsets = [...firstPass, ...extras].sort((a, b) => a - b)
    }
  }
  return {
    offsets,
    skippedForBudget: spaced.length - offsets.length,
    unsampledRanges: ranges.length - Math.min(firstPass.length, budget),
  }
}

function spread(values, count) {
  return Array.from({ length: count }, (_, i) => values[Math.floor(((i + 0.5) * values.length) / count)])
}
