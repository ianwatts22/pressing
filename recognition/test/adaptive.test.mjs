import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { run, wav, plan } from '../scan.mjs'
import { adaptivePlan, unknownRanges } from '../adaptive.mjs'

const rate = 8000
const noUpload = () => assert.fail('unexpected request')

async function fixture(t, duration, signal) {
  const dir = await mkdtemp(join(tmpdir(), 'adaptive-mix-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'mix.wav')
  const data = Buffer.alloc(44 + rate * duration * 2)
  wav(Buffer.alloc(320000)).copy(data, 0, 0, 44)
  data.writeUInt32LE(data.length - 8, 4)
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 2, 28)
  data.writeUInt32LE(data.length - 44, 40)
  for (let second = 0; second < duration; second++) {
    const block = signal(second)
    for (let i = 0; i < rate; i++) data.writeInt16LE(Math.round(block[i]), 44 + 2 * (second * rate + i))
  }
  await writeFile(file, data)
  return { file, cues: join(dir, 'cues.txt') }
}

const tone = (hz) =>
  Float64Array.from({ length: rate }, (_, i) => {
    const beat = 0.65 + 0.35 * Math.cos((4 * Math.PI * i) / rate)
    return beat * 12000 * Math.sin((2 * Math.PI * i * hz) / rate)
  })
const bass = tone(110),
  lead = tone(900),
  high = tone(2850),
  silence = tone(0)

test('chooses clean windows on either side of a transition, skipping silence and fades', async (t) => {
  const { file } = await fixture(t, 110, (s) => {
    if (s < 15 || s >= 95) return silence
    const source = s < 55 ? bass : high
    const gain = Math.min(1, (s - 15) / 10, (95 - s) / 10)
    return source.map((x) => x * gain)
  })
  const { offsets } = await run([file, '--adaptive'], {}, noUpload)
  assert.equal(offsets.length, 2)
  assert.ok(offsets[0] >= 25 && offsets[0] + 10 <= 55)
  assert.ok(offsets[1] >= 55 && offsets[1] + 10 <= 85)
  assert.deepEqual((await run([file], {}, noUpload)).offsets, plan(110))
})

test('unknown and layered cues constrain the entire window, with a hard budget on mocked sends', async (t) => {
  const { file, cues } = await fixture(t, 150, () => lead)
  await writeFile(cues, '00:00 Ocean - Air\n00:40 ID\n01:00 Anna - Wave\n02:00 Blue - Sea w/ ID')
  const args = [file, '--adaptive', '--cues', cues]
  const preview = await run(args, {}, noUpload)
  assert.deepEqual(preview.offsets, [45, 130])
  const limited = await run([...args, '--budget', '1'], {}, noUpload)
  assert.equal(limited.maxRequests, 1)
  assert.equal(limited.skippedForBudget, 1)
  const calls = []
  const actual = await run(
    [...args, '--send', '--budget', '1'],
    {
      PRESSING_SCAN_TOKEN: 'fixture',
      PRESSING_SCAN_URL: 'http://127.0.0.1/identify',
    },
    async (_url, { body }) => {
      calls.push(body.length)
      return Response.json({ cached: false, candidates: [] })
    },
  )
  assert.deepEqual(calls, [320044])
  assert.deepEqual(
    actual.windows.map((w) => w.offsetSeconds),
    limited.offsets,
  )
})

test('a small budget covers short unknown cues before repeating a long cue', async (t) => {
  const { cues } = await fixture(t, 10, () => bass)
  await writeFile(cues, '00:00 ID - ID\n00:20 Known - Song\n123:45 ID - ID')
  const ranges = await unknownRanges(cues, 8000)
  assert.deepEqual(ranges, [
    [0, 20],
    [7425, 8000],
  ])
  const frames = Array(8000).fill({ bands: [1], level: 900 })
  const { offsets, unsampledRanges } = adaptivePlan(frames, ranges, 2, 10)
  assert.equal(offsets.length, 2)
  assert.equal(offsets[0], 5)
  assert.ok(offsets[1] >= 7425)
  assert.equal(unsampledRanges, 0)
})

test('bad options, silence and unsafe cue lists fail closed', async (t) => {
  const { file, cues } = await fixture(t, 60, () => silence)
  const args = [file, '--adaptive']
  for (const options of [
    ['--stride', '45'],
    ['--budget', '0'],
    ['--budget', '2.2'],
    ['--send'],
    ['--budget', 'x'],
  ])
    await assert.rejects(run([...args, ...options], {}, noUpload), /stride|budget/)
  await assert.rejects(run([file, '--cues', cues], {}, noUpload), /requires/)
  await assert.rejects(run(args, {}, noUpload), /audible/)
  for (const text of [
    '',
    '00:00 Artist - Named',
    'bad cue',
    '00:00',
    '00:00 Track list heading',
    '00:00 ID\n00:00 Other',
    '01:05 ID',
    '00:00 https://example.org',
  ]) {
    await writeFile(cues, text)
    await assert.rejects(run([...args, '--cues', cues, '--send', '--budget', '1'], {}, noUpload), /cue/i)
  }
})

test('one-hour benchmark with 120 BPM, 16-second crossfades and a short insert', async (t) => {
  const tones = [bass, lead, high]
  const blend = (a, b, f) => a.map((x, i) => x * (1 - f) + b[i] * f)
  const segments = 24
  const span = 150
  const insert = 17 * span + 71
  const { file } = await fixture(t, segments * span, (s) => {
    if (s >= insert && s < insert + 8) return bass
    const i = Math.floor(s / span)
    const offset = s % span
    const current = tones[i % 3]
    if (i > 0 && offset < 8) return blend(tones[(i - 1) % 3], current, (offset + 8) / 16)
    if (i < segments - 1 && offset >= span - 8)
      return blend(current, tones[(i + 1) % 3], (offset - span + 8) / 16)
    return current
  })
  const report = await run([file, '--adaptive'], {}, noUpload)
  const clean = (start) =>
    (start < span || start % span >= 8) &&
    (start >= (segments - 1) * span || (start % span) + 10 <= span - 8) &&
    (start + 10 <= insert || start >= insert + 8)
  const covered = new Set(report.offsets.filter(clean).map((start) => Math.floor(start / span)))
  t.diagnostic(
    JSON.stringify({
      planned: report.maxRequests,
      fixed: plan(3600).length,
      clean: report.offsets.filter(clean).length,
      covered: covered.size,
      segments,
      insertSeconds: 8,
      fixedClean: plan(3600).filter(clean).length,
    }),
  )
  assert.equal(covered.size, segments)
  assert.ok(report.maxRequests < plan(3600).length)
  assert.equal(report.offsets.every(clean), true)
  const limited = await run([file, '--adaptive', '--budget', '24'], {}, noUpload)
  const limitedCoverage = new Set(limited.offsets.filter(clean).map((s) => Math.floor(s / span))).size
  t.diagnostic(JSON.stringify({ budget: 24, planned: limited.maxRequests, covered: limitedCoverage }))
  assert.equal(limitedCoverage, segments)
  assert.equal(limited.maxRequests, 24)
})

test('a repeat cannot crowd out a short adjacent cue', () => {
  const frames = Array.from({ length: 100 }, (_, i) => ({ bands: i < 80 ? [1, 0] : [0, 1], level: 900 }))
  const plan = adaptivePlan(
    frames,
    [
      [0, 90],
      [90, 100],
    ],
    2,
    10,
  )
  assert.deepEqual(plan.offsets, [35, 90])
  assert.equal(plan.unsampledRanges, 0)
})
test('uses decoded audio length for compressed mixes', async (t) => {
  const { file } = await fixture(t, 300, () => lead)
  const { execFileSync } = await import('node:child_process')
  execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ar', '44100', '-c:a', 'aac', file + '.aac'])
  const preview = await run([file + '.aac', '--adaptive'], {}, noUpload)
  assert.equal(preview.duration, 300)
})
