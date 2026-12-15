import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run, schedule } from '../verify.mjs'
import { wav, run as scan } from '../scan.mjs'

const identity = { videoId: 'aBc-123_Xyz', revision: 'ab'.repeat(32) }
const planIdentity = { ...identity, expiresAt: Date.now() + 60000 }
const check = (start, end) => ({ start, end, reason: 'missing_id' })
const checks = [check(0, 30), check(30, 59), check(60, 90), check(90, 120), check(120, 150)]
const env = { PRESSING_SCAN_URL: 'https://worker.invalid/identify', PRESSING_SCAN_TOKEN: 'test' }
const noRequest = () => assert.fail('Unexpected upload')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'verify-set-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const audio = join(root, 'set.wav')
  const path = join(root, 'checks.json')
  const tone = Buffer.alloc(320000)
  for (let i = 0; i < 160000; i++)
    tone.writeInt16LE(Math.round(9000 * Math.sin((i * 2 * Math.PI * 440) / 16000)), i * 2)
  const data = Buffer.alloc(44 + tone.length * 15)
  wav(tone).copy(data)
  for (const i of [1, 2, 3, 4, 5, 9, 10, 11, 13]) tone.copy(data, 44 + i * tone.length)
  data.writeUInt32LE(data.length - 8, 4)
  data.writeUInt32LE(data.length - 44, 40)
  await writeFile(audio, data)
  await writeFile(path, JSON.stringify({ ...planIdentity, checks }))
  return [audio, path]
}

test('local preview chooses one padded clip per eligible check and reports exclusions', async (t) => {
  const args = await fixture(t)
  const result = await run(args, {}, noRequest)
  assert.equal(result.mode, 'preview')
  assert.equal(result.maxRequests, 3)
  assert.deepEqual(
    result.windows.map((w) => w.start),
    [0, 90, 120],
  )
  for (const w of result.windows) assert.ok(w.offset >= w.start + 5 && w.offset + 10 <= w.end - 5)
  assert.equal(result.windows.at(-1).offset, 130)
  assert.deepEqual(result.skipped, [
    { start: 30, reason: 'too_short' },
    { start: 60, reason: 'no_audible_window' },
  ])
})

test('mocked verification sends only audio and returns the winning score, margin and empty misses', async (t) => {
  const args = await fixture(t)
  const a = { artist: 'Artist', title: 'One', score: 96, id: 'private' }
  const b = { artist: 'Other', title: 'Two', score: 79 }
  const results = [[b, a], [b], []]
  let calls = 0
  const report = await run([...args, '--send', '--budget', '3'], env, async (url, options) => {
    assert.equal(url.href, env.PRESSING_SCAN_URL)
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.body.length, 320044)
    assert.equal(options.body.toString('ascii', 0, 4), 'RIFF')
    return Response.json({ cached: false, candidates: results[calls++] })
  })
  assert.equal(calls, 3)
  assert.deepEqual(report, {
    ...identity,
    observations: [
      { start: 0, offset: 10, artist: 'Artist', title: 'One', score: 96, margin: 17 },
      { start: 90, offset: 100, artist: 'Other', title: 'Two', score: 79, margin: 79 },
      { start: 120, offset: 130, artist: '', title: '', score: 0, margin: 0 },
    ],
  })
})

test('invalid plans, mismatched durations and budget errors send nothing', async (t) => {
  const args = await fixture(t)
  const send = [...args, '--send']
  for (const budget of [[], ['--budget', '0'], ['--budget', '2'], ['--budget', '2.5']])
    await assert.rejects(run([...send, ...budget], env, noRequest), /budget/)
  for (const patch of [
    { videoId: 'invalid' },
    { revision: '' },
    { checks: [check(90, 80)] },
    { checks: [check(-1, 60)] },
    { checks: [check(0, 30), check(25, 60)] },
    { checks: [check(0, 30), check(90, 151.01)] },
    { checks: [{ ...check(0, 30), exclude: '5' }] },
    { checks: [{ ...check(0, 30), exclude: [100] }] },
    { checks: [{ ...check(0, 30), exclude: [-1] }] },
    { checks: [{ ...check(0, 30), exclude: [null] }] },
    { checks: [check(60, 90)] },
    { checks: [check(0, 20)] },
  ]) {
    await writeFile(args[1], JSON.stringify({ ...planIdentity, checks, ...patch }))
    await assert.rejects(run([...send, '--budget', '10'], env, noRequest), /Invalid|check|exceeds|eligible/)
  }
})

test('stops on a malformed score before requesting another clip', async (t) => {
  const args = await fixture(t)
  let calls = 0
  await assert.rejects(
    run([...args, '--send', '--budget', '3'], env, async () => {
      calls++
      return Response.json({ candidates: [{ artist: 'Artist', title: 'Song', score: 101 }] })
    }),
    /candidate/,
  )
  assert.equal(calls, 1)
})

test('the fixed-stride scanner retains its output with the shared Worker client', async (t) => {
  const [file] = await fixture(t)
  const candidate = { id: '1', title: 'Mock', artist: 'Fixture', score: 94 }
  const result = await scan([file, '--stride', '150', '--send', '--budget', '1'], env, async () =>
    Response.json({ cached: true, candidates: [candidate] }),
  )
  assert.deepEqual(result.windows, [{ offsetSeconds: 0, cached: true, candidates: [candidate] }])
  assert.deepEqual(result.tracks, [{ ...candidate, time: '00:00:00', hits: 1 }])
})

test('preview stays local when the expiry is stale or missing, while uploads require a current plan', async (t) => {
  const args = await fixture(t)
  for (const expiresAt of [undefined, 1, 'tomorrow']) {
    await writeFile(args[1], JSON.stringify({ ...identity, expiresAt, checks }))
    assert.equal((await run(args, {}, noRequest)).mode, 'preview')
    await assert.rejects(run([...args, '--send', '--budget', '3'], env, noRequest), /expired/)
  }
})

test('expiry stops the next upload even after verification started', async (t) => {
  const args = await fixture(t)
  let clock = planIdentity.expiresAt - 1
  t.mock.method(Date, 'now', () => clock)
  let calls = 0
  await assert.rejects(
    run([...args, '--send', '--budget', '3'], env, async () => {
      calls++
      clock++
      return Response.json({ candidates: [] })
    }),
    /expired/,
  )
  assert.equal(calls, 1)
})

test('a disputed window requires a fresh nonoverlapping sample or is skipped', async (t) => {
  const args = await fixture(t)
  const checks = [
    { ...check(0, 30), exclude: [5] },
    { ...check(30, 60), exclude: [40] },
    { ...check(90, 120), exclude: [95, 105] },
    check(120, 151),
  ]
  await writeFile(args[1], JSON.stringify({ ...planIdentity, checks }))
  const preview = await run(args, {}, noRequest)
  assert.deepEqual(preview.skipped, [
    { start: 30, reason: 'no_fresh_window' },
    { start: 90, reason: 'no_fresh_window' },
  ])
  assert.deepEqual(
    preview.windows.map((w) => w.offset),
    [15, 130],
  )
  assert.equal(preview.windows.at(-1).end, 150)
  const sent = await run([...args, '--send', '--budget', '2'], env, async () =>
    Response.json({ candidates: [] }),
  )
  assert.deepEqual(
    sent.observations.map((o) => o.offset),
    [15, 130],
  )
})

test('long cues prefer the middle, then use a fresh audible edge if necessary', () => {
  const audible = { level: 500, bands: new Array(16).fill(0.25) }
  const frames = Array(120).fill(audible)
  const choose = (exclude = []) => schedule(frames, [{ ...check(0, 120), exclude }]).windows[0]?.offset
  const first = choose()
  assert.ok(first >= 30 && first <= 80)
  frames.fill({ level: 0 }, 30, 120)
  assert.ok(choose() >= 5 && choose() <= 20)
  assert.equal(choose([5, 15, 25]), undefined)
})
