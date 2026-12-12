import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHmac } from 'node:crypto'
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare'
import { run, plan, wav, summarize } from '../scan.mjs'
import { parseMusic } from '../src/provider.ts'

const song = {
  title: 'After dark',
  artists: [{ name: 'Echo' }, { name: 'June' }],
  album: { name: 'Album' },
  score: 96,
  duration_ms: 201000,
  external_ids: { isrc: 'ZZ0002600001' },
  acrid: 'test012',
}
const found = { status: { code: 0 }, metadata: { music: [song] } }
const [match] = parseMusic(found)
const silence = wav(Buffer.alloc(320000))
const env = {
  PRESSING_SCAN_TOKEN: 'fixture-token',
  PRESSING_SCAN_URL: 'http://127.0.0.1/identify',
  ACR_HOST: 'identify-test.acrcloud.com',
  ACR_ACCESS_KEY: 'fixture',
  ACR_ACCESS_SECRET: 'fixture-key',
}

test('bounded sample plan and canonical headers', () => {
  assert.deepEqual(plan(100), [0, 45, 90])
  assert.equal(plan(3600).length, 80)
  for (const duration of [0, 9.9, Infinity, NaN, 90000]) assert.throws(() => plan(duration))
  assert.throws(() => plan(20, 1))
  assert.throws(() => wav(Buffer.alloc(123)))
  assert.equal(silence.length, 320044)
})

test('preserve song duration, artists, ISRC and separate provider faults from misses', () => {
  assert.deepEqual(match, {
    title: 'After dark',
    artist: 'Echo; June',
    id: 'acrcloud:test012',
    isrc: 'ZZ0002600001',
    album: 'Album',
    score: 96,
    seconds: 201,
  })
  assert.deepEqual(parseMusic({ status: { code: 1001 } }), [])
  assert.throws(() => parseMusic({ status: { code: 3003 } }))
  assert.throws(() => parseMusic({ status: { code: 0 }, metadata: { music: [{}] } }))
})

test('hold uncertain windows, collapse repeats and preserve later reprises', () => {
  const next = { ...match, id: 'acrcloud:second', score: 94 }
  const windows = [[match], [], [match], [match, next], [{ ...match, score: 71 }], [next], [match]].map(
    (candidates, i) => ({ candidates, offsetSeconds: i * 45 }),
  )
  const result = summarize(windows)
  assert.deepEqual(
    result.tracks.map((t) => [t.time, t.hits]),
    [
      ['00:00:00', 2],
      ['00:03:45', 1],
      ['00:04:30', 1],
    ],
  )
  assert.deepEqual(
    result.pending.map((w) => w.reason),
    ['no_match', 'ambiguous', 'low_score'],
  )
})

async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'pressing-recognition-'))
  const file = resolve(root, 'synthetic.wav')
  const source = Buffer.concat([silence, Buffer.alloc(320000)])
  source.writeUInt32LE(source.length - 8, 4)
  source.writeUInt32LE(source.length - 44, 40)
  // Two identical, deterministic synthetic tones.
  for (let i = 0; i < 320000; i++)
    source.writeInt16LE(Math.round(12000 * Math.sin((i * 2 * Math.PI * 440) / 16000)), 44 + i * 2)
  await writeFile(file, source)
  t.after(async () => {
    await unlink(file)
    await rmdir(root)
  })
  return file
}

test('local preview, request budget and endpoint validation never upload', async (t) => {
  const file = await fixture(t)
  const request = async () => assert.fail('unexpected request')
  assert.equal((await run([file, '--stride', '10'], {}, request)).maxRequests, 2)
  await assert.rejects(run([file, '--stride', '10', '--send', '--budget', '1'], env, request), /budget/)
  await assert.rejects(
    run(
      [file, '--send', '--budget', '1'],
      { ...env, PRESSING_SCAN_URL: 'http://example.org/identify' },
      request,
    ),
    /HTTPS/,
  )
})

function worker(t, responder) {
  const instance = new Miniflare(
    convertV4MiniflareOptions({
      scriptPath: '.cloudflare/output/v1/workers/default/bundle/index.js',
      modules: true,
      compatibilityDate: '2026-12-07',
      bindings: env,
      r2Buckets: ['RESULTS'],
      outboundService: responder,
      cf: false,
    }),
  )
  t.after(() => instance.dispose())
  return instance
}

function post(instance, body, token = env.PRESSING_SCAN_TOKEN) {
  return instance.dispatchFetch(env.PRESSING_SCAN_URL, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'audio/wav', Authorization: 'Bearer ' + token },
  })
}

test('FFmpeg → Worker → mocked signed request → local R2 → importable timeline', async (t) => {
  const file = await fixture(t)
  let calls = 0
  const instance = worker(t, async (request) => {
    calls++
    assert.equal(request.url, 'https://identify-test.acrcloud.com/v1/identify')
    const form = await request.formData()
    const expected = createHmac('sha1', env.ACR_ACCESS_SECRET)
      .update('POST\n/v1/identify\nfixture\naudio\n1\n' + form.get('timestamp'))
      .digest('base64')
    assert.equal(form.get('signature'), expected)
    assert.equal(form.get('sample').size, 320044)
    assert.equal(form.get('sample_bytes'), '320044')
    assert.equal(form.get('sample').name, 'window.wav')
    return Response.json(found)
  })
  const result = await run([file, '--stride', '10', '--send', '--budget', '2'], env, (url, init) =>
    instance.dispatchFetch(url.href, init),
  )
  assert.equal(calls, 1)
  assert.equal(result.tracks.length, 1)
  assert.equal(result.tracks[0].hits, 2)
  assert.deepEqual(
    result.windows.map((w) => w.cached),
    [false, true],
  )
  const bucket = await instance.getR2Bucket('RESULTS')
  const { objects } = await bucket.list()
  assert.equal(objects.length, 1)
  assert.deepEqual(await (await bucket.get(objects[0].key)).json(), [match])
})

test('missing authorization, malformed WAV and oversized inputs never hit provider', async (t) => {
  let calls = 0
  const instance = worker(t, () => {
    calls++
    return Response.json(found)
  })
  assert.equal((await post(instance, silence, 'wrong')).status, 401)
  assert.equal((await post(instance, Buffer.alloc(320044))).status, 400)
  assert.equal((await post(instance, Buffer.alloc(320045))).status, 400)
  assert.equal(calls, 0)
})

test('overlapping requests claim a single paid lookup and a no-match is reusable', async (t) => {
  let calls = 0
  const instance = worker(t, async () => {
    calls++
    await new Promise((resolve) => setTimeout(resolve, 50))
    return Response.json({ status: { code: 1001 } })
  })
  const responses = await Promise.all([post(instance, silence), post(instance, silence)])
  assert.ok(responses.every((r) => [200, 409].includes(r.status)))
  assert.ok(responses.some((r) => r.status === 200))
  assert.deepEqual(await (await post(instance, silence)).json(), { cached: true, candidates: [] })
  assert.equal(calls, 1)
})

test('provider failures remain explicit, suppress immediate rebilling and do not leak details', async (t) => {
  const instance = worker(t, () => Response.json({ status: { code: 3003, msg: 'fixture-key' } }))
  const failure = await post(instance, silence)
  assert.equal(failure.status, 502)
  assert.deepEqual(await failure.json(), { error: 'recognition_failed' })
  assert.equal((await post(instance, silence)).status, 409)
})
