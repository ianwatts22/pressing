import limiter from '@convex-dev/rate-limiter/test'
import { searchBatchReadyAt } from '../convex/searchBudget'
import { startingPlaylist } from '../engine/sync'
import { it, expect, vi, afterEach } from 'vitest'
import { convexTest } from 'convex-test'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { internal } from '../convex/_generated/api'
import schema from '../convex/schema'
import { encryptedGrant, exchange } from '../src/personal/auth'
const modules = import.meta.glob('../convex/**/*.ts')
const target = 'x'.repeat(22)
const binding = { target, market: 'us', source: 'pl.u-test' }
const daily = internal.daily
const runner = internal.dialRunner
const key = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'der' })
  .toString('base64')
const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString()
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
async function setup(initial = ['11']) {
  vi.useFakeTimers()
  vi.stubEnv('DIAL_ENCRYPTION_KEY', key)
  vi.stubEnv('APPLE_MUSIC_TEAM_ID', 'demo')
  vi.stubEnv('APPLE_MUSIC_KEY_ID', 'demo')
  vi.stubEnv('APPLE_MUSIC_PRIVATE_KEY', ec)
  const t = convexTest(schema, modules)
  limiter.register(t)
  const fixture = {
    owner: 'me',
    source: initial,
    dest: ['11'],
    calls: [] as string[],
    writes: 0,
    bulk: false,
    timeout: false,
    limited: false,
    fault: undefined as ((path: string, method: string) => Response | undefined) | undefined,
    losePlayback: false,
    explicit: true,
    rotations: 0,
  }
  const recordingCode = (id: string) => 'USAAA2400' + id.padStart(3, '0')
  const apple = (id: string) => ({
    id,
    type: 'songs',
    attributes: {
      playParams:
        fixture.losePlayback && fixture.calls.filter((p) => p.endsWith('/tracks')).length > 1
          ? undefined
          : { id },
      artistName: 'Joy',
      name: 'Hello ' + id,
      albumName: 'Seasons',
      isrc: recordingCode(id),
      durationInMillis: 200000,
      contentRating: 'explicit',
    },
    relationships: { albums: { data: [{ attributes: { artistName: 'Joy', isCompilation: false } }] } },
  })
  const track = (id: string) => ({
    id,
    type: 'track',
    name: 'Hello ' + id,
    artists: [{ name: 'Joy' }],
    external_ids: { isrc: recordingCode(id) },
    album: { name: 'Seasons', album_type: 'album', artists: [{ name: 'Joy' }] },
    explicit: fixture.explicit,
    duration_ms: 200000,
  })
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) =>
      k === 'pts.publicId'
        ? target
        : JSON.stringify({
            sync: true,
            daily: true,
            state: 'ok',
            at: Date.now(),
            verifier: 'pkce',
            publicId: target,
          }),
    removeItem: () => {},
  })
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit) => {
    const u = new URL(input)
    const p = u.pathname
    fixture.calls.push(p)
    const fault = fixture.fault?.(p, init.method ?? 'GET')
    if (fault) return fault
    const ok = (data: unknown) => Response.json(data)
    if (p === '/api/token') {
      const body = init.body as URLSearchParams
      if (body.get('grant_type') === 'refresh_token') {
        if (body.get('refresh_token') !== 'test-refresh-' + fixture.rotations)
          return new Response(null, { status: 401 })
        fixture.rotations++
      }
      return ok({
        access_token: 'token',
        refresh_token: 'test-refresh-' + fixture.rotations,
        scope: 'playlist-modify-public',
      })
    }
    if (p === '/v1/catalog/us/playlists/pl.u-test/tracks') {
      if (fixture.limited) return new Response(null, { status: 429, headers: { 'Retry-After': '3600' } })
      return ok({ data: fixture.source.map(apple) })
    }
    if (p === '/v1/catalog/us/songs') return ok({ data: [apple('12')] })
    if (p === '/v1/me') return ok({ id: 'me' })
    if (p === '/v1/playlists/' + target)
      return ok({
        id: target,
        public: true,
        collaborative: false,
        owner: { id: fixture.owner },
        name: 'dial',
        description: '',
        images: [],
      })
    if (p === '/v1/search')
      return ok({
        tracks: { items: [track(fixture.bulk ? String(Number(u.searchParams.get('q')!.slice(-3))) : '12')] },
      })
    if (p === '/v1/playlists/' + target + '/items') {
      if (init.method === 'POST') {
        fixture.writes++
        if (fixture.timeout) throw Error('lost response')
        if (fixture.bulk) {
          fixture.dest.push(...JSON.parse(String(init.body)).uris.map((uri: string) => uri.split(':')[2]))
          return ok({})
        }
        if (JSON.parse(String(init.body)).uris.join() !== 'spotify:track:12') throw Error('Wrong addition')
        fixture.dest.push('12')
        return ok({})
      }
      return ok({
        items: fixture.dest.map((id) => ({ item: track(id) })),
        offset: 0,
        total: fixture.dest.length,
        next: null,
      })
    }
    throw Error('Unexpected request ' + p)
  })
  await exchange('client', new URLSearchParams('state=ok&code=fake'), true)
  const grant = await encryptedGrant('client', await t.action(runner.publicKey, {}))
  const fingerprint = createHash('sha256').update(JSON.stringify(fixture.source)).digest('hex')
  expect(await t.action(runner.enroll, { ...binding, grant, fingerprint })).toBe('connected')
  fixture.calls = []
  const request = () => t.mutation(daily.request, { manual: true })
  const status = () => t.query(daily.status, {})
  async function run() {
    expect(await request()).toBe('queued')
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    return status()
  }
  return { t, fixture, request, status, run }
}
it('skips Spotify and full libraries when unchanged and shares a single lease across triggers', async () => {
  const { t, fixture, request, status } = await setup()
  expect(await t.mutation(daily.request, { manual: false })).toBe('recent')
  vi.advanceTimersByTime(86400000)
  expect(await t.mutation(daily.request, { manual: false })).toBe('queued')
  expect(await request()).toBe('busy')
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await status()).toMatchObject({ outcome: 'unchanged', enabled: true, running: false })
  expect(fixture.calls).toEqual(['/v1/catalog/us/playlists/pl.u-test/tracks'])
  expect(JSON.stringify(await status())).not.toContain('grant')
})
it('only appends verified new tracks once, confirms order and stores a rotated grant', async () => {
  const { fixture, run } = await setup()
  fixture.source.push('12')
  expect(await run()).toMatchObject({ outcome: 'verified', size: 2, added: 1 })
  expect(fixture.dest).toEqual(['11', '12'])
  expect(await run()).toMatchObject({ outcome: 'unchanged' })
  fixture.source.push('13')
  expect(await run()).toMatchObject({ outcome: 'verified', held: 1, added: 0 })
  expect(fixture.writes).toBe(1)
  expect(fixture.rotations).toBe(4)
})
it('never retries an uncertain write, including after resume', async () => {
  const { t, fixture, run, request } = await setup()
  fixture.source.push('12')
  fixture.timeout = true
  expect(await run()).toMatchObject({ pending: true, enabled: false, outcome: 'unconfirmed', size: 1 })
  expect(await t.mutation(daily.control, { command: 'resume' })).toBe(false)
  expect(await request()).toBe('paused')
  expect(fixture.writes).toBe(1)
})
it('refuses another owner and never promotes uncertain versions', async () => {
  const { fixture, run } = await setup()
  fixture.source.push('12')
  fixture.owner = 'different'
  expect((await run())?.size).toBe(1)
  fixture.owner = 'me'
  fixture.explicit = false
  expect(await run()).toMatchObject({ held: 1, added: 0 })
  expect(fixture.writes).toBe(0)
})
it('persists rate limits for manual checks and supports pause, resume, and disconnect', async () => {
  const { t, fixture, run, request, status } = await setup()
  fixture.limited = true
  expect(await run()).toMatchObject({
    outcome: 'cooldown',
    recentRuns: [
      {
        requests: [{ provider: 'Apple Music', endpoint: 'playlist', count: 1 }],
        incidents: [
          {
            provider: 'Apple Music',
            endpoint: 'playlist',
            reason: 'rate_limit',
            status: 429,
            retryAfterMs: 3600000,
            delayMs: 3600000,
            retry: false,
          },
        ],
      },
    ],
  })
  expect(await request()).toBe('cooldown')
  expect(await t.mutation(daily.control, { command: 'pause' })).toBe(true)
  expect(await request()).toBe('paused')
  expect(await t.mutation(daily.control, { command: 'resume' })).toBe(true)
  expect(await request()).toBe('cooldown')
  await t.mutation(daily.control, { command: 'disconnect' })
  expect(await status()).toBeNull()
})
it('requires a consistent starting order and only tolerates missing metadata on existing entries', () => {
  const tracks = Array.from({ length: 20 }, (_, i) => ({
    id: String(i),
    isrc: '',
    title: 'Song ' + i,
  })) as import('../engine/types').Track[]
  const shared = tracks.map((t) => ({ ...t }))
  shared[0]!.id = 'another'
  shared[0]!.title = 'Song 0 (Extended)'
  expect(startingPlaylist(tracks, shared)).toBe(true)
  expect(startingPlaylist(tracks, [...shared].reverse())).toBe(false)
  expect(startingPlaylist(tracks, shared.slice(1))).toBe(false)
  tracks[0]!.isrc = 'USAAA2400001'
  expect(startingPlaylist(tracks, shared)).toBe(false)
})
it('rechecks availability at the write boundary', async () => {
  const { fixture, run } = await setup()
  fixture.source.push('12')
  fixture.losePlayback = true
  expect(await run()).toMatchObject({ enabled: false, outcome: 'changed' })
  expect(fixture.writes).toBe(0)
})
it('holds oversized batches until explicitly reset', async () => {
  const { fixture, t, run } = await setup()
  fixture.source.push(...Array.from({ length: 26 }, (_, i) => String(i + 12)))
  expect(await run()).toMatchObject({ enabled: false, outcome: 'batch' })
  expect(await t.mutation(daily.control, { command: 'resume' })).toBe(false)
  expect(fixture.writes).toBe(0)
})
it('excludes browser appends to the enrolled playlist and blocks overlapping enrollment', async () => {
  const { t } = await setup()
  expect(await t.mutation(daily.reserve, { target })).toBeNull()
  await t.mutation(daily.control, { command: 'disconnect' })
  const lease = await t.mutation(daily.reserve, { target })
  expect(lease).toBeTruthy()
  expect(await t.mutation(daily.connect, { ...binding, owner: 'me', grant: 'mock', seen: [] })).toBe(false)
  await t.mutation(daily.release, { lease: lease! })
  expect(await t.mutation(daily.connect, { ...binding, owner: 'me', grant: 'mock', seen: [] })).toBe(true)
})
it('distinguishes an untouched Apple baseline from Spotify coverage and repairs only missing entries', async () => {
  const { fixture, t, status, run } = await setup(['11', '12'])
  expect(await run()).toMatchObject({ outcome: 'unchanged', coverage: { apple: 2, spotify: 1, matched: 1 } })
  expect(fixture.writes).toBe(0)
  const repair = { target, expectedSize: 2, apply: false, exclude: [] }
  const request = async (apply: boolean) => {
    expect(await t.mutation(daily.request, { manual: true, repair: { ...repair, apply } })).toBe('queued')
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    return status()
  }
  expect(await request(false)).toMatchObject({ outcome: 'preview', coverage: { planned: 1, matched: 1 } })
  expect(fixture.writes).toBe(0)
  expect(await request(true)).toMatchObject({ added: 1, coverage: { apple: 2, spotify: 2, matched: 2 } })
  expect(await request(true)).toMatchObject({ added: 0, coverage: { matched: 2 } })
  expect(fixture.writes).toBe(1)
})
it.each(['retry', 'pause', 'changed'])('respects cooldown and recovery boundaries for %s', async (mode) => {
  const { fixture, t, status, request } = await setup(['11', '12'])
  const repair = { target, expectedSize: 2, apply: false, exclude: [] }
  await t.mutation(daily.request, { manual: true, repair })
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  const previewAt = (await status())!.coverage!.at
  fixture.limited = true
  await request()
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  const until = (await status())!.retryAt
  expect(until).toBeGreaterThan(Date.now())
  const at = await t.mutation(daily.scheduleRepair, { target, previewAt })
  expect(at).toBe(until + 60000)
  expect(await t.mutation(daily.scheduleRepair, { target, previewAt })).toBeNull()
  expect(await request()).toBe('cooldown')
  expect(fixture.writes).toBe(0)
  if (mode === 'pause') await t.mutation(daily.control, { command: 'pause' })
  if (mode === 'changed') fixture.dest.push('13')
  fixture.limited = false
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(fixture.writes).toBe(mode === 'retry' ? 1 : 0)
  if (mode === 'retry')
    expect(await status()).toMatchObject({ added: 1, coverage: { matched: 2, spotify: 2 } })
  expect((await status())?.recoveryAt).toBeUndefined()
})
it('rejects a same-size destination replacement between preview and repair', async () => {
  const { fixture, t, status } = await setup(['11', '12'])
  const repair = { target, expectedSize: 2, apply: false, exclude: [] }
  await t.mutation(daily.request, { manual: true, repair })
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  fixture.dest[0] = '12'
  await t.mutation(daily.request, { manual: true, repair: { ...repair, apply: true } })
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await status()).toMatchObject({ outcome: 'stale', enabled: true })
  expect(fixture.writes).toBe(0)
})
it('handles a source-only removal on manual check without changing Spotify or pausing', async () => {
  const { fixture, run } = await setup(['11', '12'])
  fixture.source.pop()
  expect(await run()).toMatchObject({ enabled: true, size: 1, coverage: { matched: 1, spotify: 1 } })
  expect(fixture.writes).toBe(0)
})
it.each([
  ['search', '/v1/search', 'GET', 429, 'quota'],
  ['token', '/api/token', 'POST', 429, 'quota'],
  ['append', '/v1/playlists/' + target + '/items', 'POST', 429, 'quota'],
  ['search', '/v1/search', 'GET', 503, 'server'],
] as const)(
  'attributes Spotify %s HTTP error without retaining request data (%s)',
  async (endpoint, path, method, status, reason) => {
    const { fixture, run, request } = await setup()
    fixture.source.push('12')
    fixture.fault = (p, verb) => {
      if (p === path && verb === method)
        return Response.json(
          { error: { reason: 'QUOTA_EXCEEDED', message: 'sensitive text' } },
          { status, headers: { 'Retry-After': '40062' } },
        )
    }
    const state = await run()
    expect(state).toMatchObject({ outcome: 'cooldown', pending: false, added: 0 })
    const latest = state!.recentRuns[0]!
    expect(latest.requests).toContainEqual({ provider: 'Spotify', endpoint, count: 1 })
    expect(latest.requests.reduce((sum, r) => sum + r.count, 0)).toBe(fixture.calls.length)
    expect(latest.incidents).toMatchObject([
      {
        provider: 'Spotify',
        endpoint,
        status,
        reason,
        retryAfterMs: 40062000,
        delayMs: 40062000,
        retry: false,
      },
    ])
    expect(state!.retryAt).toBe(latest.incidents[0]!.at + 40062000)
    expect(JSON.stringify(latest)).not.toMatch(/sensitive|xxxxx|pl\.u-test|USAAA|test-refresh|\/v1\//)
    const calls = fixture.calls.length
    expect(await request()).toBe('cooldown')
    expect(fixture.calls).toHaveLength(calls)
    expect(fixture.writes).toBe(0)
  },
)
it('distinguishes fallback delays and counts a recovered retry, keeping only ten runs', async () => {
  const { fixture, run } = await setup()
  fixture.fault = (p) =>
    p.endsWith('/tracks')
      ? Response.json({ error: { reason: 'QUOTA_EXCEEDED' } }, { status: 429 })
      : undefined
  const state = await run()
  expect(state?.recentRuns[0]?.incidents[0]).toMatchObject({
    retryAfterMs: null,
    delayMs: 60000,
    reason: 'quota',
  })
  vi.advanceTimersByTime(61000)
  fixture.fault = () => {
    fixture.fault = undefined
    return new Response(null, { status: 429, headers: { 'Retry-After': '1' } })
  }
  const recovered = await run()
  expect(recovered?.recentRuns).toHaveLength(2)
  expect(recovered?.recentRuns[0]?.incidents[0]).toMatchObject({ retry: true, delayMs: 1000 })
  expect(recovered?.recentRuns[0]?.requests).toContainEqual({
    provider: 'Apple Music',
    endpoint: 'playlist',
    count: 2,
  })
  expect(recovered?.retryAt).toBe(0)
  for (let i = 0; i < 9; i++) await run()
  expect((await run())?.recentRuns).toHaveLength(10)
})

it('records only actual delays when network retries are exhausted', async () => {
  const { fixture, run } = await setup()
  fixture.fault = () => {
    throw new TypeError('network')
  }
  const latest = (await run())!.recentRuns[0]!
  expect(latest.outcome).toBe('failed')
  expect(latest.incidents.map((i) => [i.status, i.delayMs, i.retry])).toEqual([
    [null, 500, true],
    [null, 1000, true],
    [null, 0, false],
  ])
})

it('paces browser and worker requests together and applies an exact rolling cap', async () => {
  const { t } = await setup()
  const claim = (worker = false) => t.mutation(internal.searchBudget.claim, { worker })
  const start = Date.now()
  expect(await claim()).toEqual({ ok: true })
  expect(await claim(true)).toMatchObject({ ok: false, reason: 'pace' })
  for (let n = 1; n < 50; n++) {
    vi.advanceTimersByTime(1000)
    expect(await claim(n % 2 === 1)).toEqual({ ok: true })
  }
  expect(await claim()).toEqual({ ok: false, reason: 'budget', waitMs: 86400000 - 49000 })
  expect(await t.query(internal.searchBudget.status, {})).toMatchObject({
    remaining: 0,
    resetAt: start + 86400000,
  })
  vi.advanceTimersByTime(86400000 - 49000)
  expect(await claim(true)).toEqual({ ok: true })
  expect(await claim()).toMatchObject({ reason: 'budget', waitMs: 1000 })
})
it('shares the longest Spotify cooldown and does not charge blocked attempts', async () => {
  const { t } = await setup()
  await t.mutation(internal.searchBudget.block, { delayMs: 40062000 })
  await t.mutation(internal.searchBudget.block, { delayMs: 1000 })
  const result = await t.mutation(internal.searchBudget.claim, { worker: true })
  expect(result).toMatchObject({ ok: false, reason: 'provider' })
  if (!result.ok) expect(Math.abs(result.waitMs - 40062000)).toBeLessThan(10)
  expect(await t.query(internal.searchBudget.status, {})).toMatchObject({ remaining: 50 })
})
it('keeps the baseline and reports a local limit without claiming a Spotify incident', async () => {
  const { fixture, t, run, request } = await setup()
  fixture.source.push('12')
  const now = Date.now()
  await t.run((ctx) => ctx.db.insert('searchBudget', { hits: Array(50).fill(now), providerUntil: 0 }))
  const state = await run()
  expect(state).toMatchObject({ outcome: 'budget', retryAt: 0, size: 1 })
  expect(Math.abs(state!.budgetResetAt! - now - 86400000)).toBeLessThan(10)
  expect(state?.recentRuns[0]?.incidents).toEqual([])
  expect(fixture.calls).not.toContain('/v1/search')
  expect(fixture.writes).toBe(0)
  expect(await request()).toBe('budget')
  vi.advanceTimersByTime(86400000)
  expect(await run()).toMatchObject({ outcome: 'verified', added: 1 })
})
it('reuses the sealed preview only for the same verified pair and clears it after applying', async () => {
  const { fixture, t, status } = await setup(['11', '12'])
  const stage = () => t.run(async (ctx) => (await ctx.db.query('dailySync').unique())?.staged)
  async function step(apply: boolean) {
    const repair = { target, expectedSize: 2, exclude: [], apply }
    expect(await t.mutation(daily.request, { manual: true, repair })).toBe('queued')
    vi.advanceTimersByTime(1)
    await t.finishInProgressScheduledFunctions()
  }
  await step(false)
  expect((await status())?.outcome).toBe('preview')
  expect((await stage())?.box).toBeTruthy()
  expect(JSON.stringify(await status())).not.toContain('staged')
  await step(true)
  expect(fixture.calls.filter((path) => path === '/v1/search')).toHaveLength(1)
  expect(fixture.writes).toBe(1)
  expect(await stage()).toBeNull()
})

async function recoveryFixture() {
  const ids = Array.from({ length: 109 }, (_, i) => String(i + 10))
  const { t, fixture, status, request } = await setup(ids)
  // Scatter the same workload across the playlist, including three-digit IDs.
  const order = ids.map((_, i) => ((i * 37) % 109) + 1)
  const present = order.slice(0, 20).sort((a, b) => a - b)
  const positions = order.slice(20, 65).sort((a, b) => a - b)
  const select = (list: number[]) => list.map((n) => ids[n - 1]!)
  fixture.dest = select(present)
  fixture.bulk = true
  // Two flags concern tracks already present. They must not inflate the held count.
  const exclude = [...present.slice(0, 2), ...order.slice(65)]
  const recovery = await t.run(async (ctx) => {
    const row = (await ctx.db.query('dailySync').unique())!
    const at = Date.now() - 1000
    await ctx.db.patch(row._id, {
      recoveryAt: at,
      coverage: {
        at,
        apple: 109,
        spotify: 20,
        matched: 20,
        planned: 45,
        appleSeconds: 21800,
        spotifySeconds: 4000,
        reasons: [{ label: 'Review', positions: exclude }],
      },
      preview: { at, present, positions },
    })
    return { at, id: row._id, attempt: 1, generation: row.generation }
  })
  const start = async () => {
    expect(
      await t.mutation(daily.request, {
        manual: true,
        recovery,
        repair: { target, expectedSize: 109, apply: true, exclude },
      }),
    ).toBe('queued')
    await vi.advanceTimersByTimeAsync(65000)
    await t.finishInProgressScheduledFunctions()
  }
  const searches = () => fixture.calls.filter((x) => x === '/v1/search').length
  return {
    t,
    fixture,
    request,
    status,
    start,
    searches,
    recovery,
    exclude,
    expected: select([...present, ...positions]),
  }
}

it('recovers 45 scattered approved positions and confirms all 65 entries in order', async () => {
  const { fixture, status, start, searches, expected } = await recoveryFixture()
  await start()
  expect(searches()).toBe(45)
  expect(fixture.writes).toBe(1)
  expect(fixture.dest).toEqual(expected)
  expect(await status()).toMatchObject({
    added: 45,
    held: 44,
    coverage: { matched: 65, spotify: 65, apple: 109 },
  })
})

it('waits for enough searches to finish a repair when Spotify throttles halfway through', async () => {
  const { t, fixture, status, start, searches, expected, request } = await recoveryFixture()
  fixture.fault = (path) =>
    path === '/v1/search' && searches() === 22
      ? new Response(null, { status: 429, headers: { 'Retry-After': '3600' } })
      : undefined
  const before = Date.now()
  await start()
  const stopped = (await status())!
  expect(stopped).toMatchObject({ outcome: 'cooldown', added: 0, pending: false })
  expect(searches()).toBe(22)
  expect(fixture.writes).toBe(0)
  expect(await request()).toBe('cooldown')
  expect(stopped.recoveryAt).toBeGreaterThanOrEqual(before + 86400000)
  await vi.advanceTimersByTimeAsync(3600000 + 60000)
  expect(searches()).toBe(22)
  expect(fixture.writes).toBe(0)
  expect(await request()).toBe('cooldown')
  await vi.advanceTimersByTimeAsync(stopped.recoveryAt! - Date.now() + 65000)
  await t.finishInProgressScheduledFunctions()
  expect(searches()).toBe(67)
  expect(fixture.dest).toEqual(expected)
  expect(fixture.writes).toBe(1)
  expect(await status()).toMatchObject({ outcome: 'verified', added: 45 })
})

it('does not retry a throttled recovery after it is paused', async () => {
  const { t, fixture, status, start, searches } = await recoveryFixture()
  fixture.fault = (path) =>
    path === '/v1/search'
      ? new Response(null, { status: 429, headers: { 'Retry-After': '3600' } })
      : undefined
  await start()
  const stopped = (await status())!
  const { providerUntil } = await t.query(internal.searchBudget.status, {})
  expect(stopped.recoveryAt).toBe(Math.max(stopped.retryAt, providerUntil) + 60000)
  await t.mutation(daily.control, { command: 'pause' })
  await vi.advanceTimersByTimeAsync(86400000)
  await t.finishInProgressScheduledFunctions()
  expect(searches()).toBe(1)
  expect(fixture.writes).toBe(0)
})

it('waits for the last necessary slot or a longer provider pause and never spends a lookup to check', async () => {
  const { t } = await setup()
  const day = 86400000
  const now = Date.now()
  const hits = [now - day, now - 3000, now - 2000, now - 1000]
  await t.run(async (ctx) => {
    const id = await ctx.db.insert('searchBudget', { hits, providerUntil: 0 })
    expect(await searchBatchReadyAt(ctx, 47)).toBe(0)
    expect(await searchBatchReadyAt(ctx, 48)).toBe(now - 3000 + day)
    expect(await searchBatchReadyAt(ctx, 49)).toBe(now - 2000 + day)
    expect(await searchBatchReadyAt(ctx, 50)).toBe(now - 1000 + day)
    expect(await searchBatchReadyAt(ctx, 51)).toBeNull()
    await ctx.db.patch(id, { providerUntil: now + day + 10000 })
    expect(await searchBatchReadyAt(ctx, 50)).toBe(now + day + 10000)
    expect((await ctx.db.get(id))?.hits).toEqual(hits)
  })
})

it('does not attribute Apple throttling to Spotify searches', async () => {
  const { t, fixture, run } = await setup()
  fixture.limited = true
  expect(await run()).toMatchObject({ outcome: 'cooldown' })
  expect(await t.mutation(internal.searchBudget.claim, {})).toEqual({ ok: true })
})

it.each(['timeout', 'gateway'])(
  'verifies a committed append after a lost %s response without replaying',
  async (mode) => {
    const { fixture, run } = await setup()
    fixture.source.push('12')
    let posts = 0
    fixture.fault = (path, method) => {
      if (path.endsWith('/items') && method === 'POST') {
        posts++
        fixture.dest.push('12')
        if (mode === 'timeout') throw Error('lost response')
        return new Response(null, { status: 502 })
      }
    }
    expect(await run()).toMatchObject({
      pending: false,
      added: 1,
      enabled: true,
      outcome: 'verified',
      coverage: { matched: 2, planned: 0 },
    })
    expect(await run()).toMatchObject({ added: 0, outcome: 'unchanged' })
    expect(posts).toBe(1)
  },
)

it.each(['partial', 'reordered'])('pauses after a %s read-back and never resubmits a batch', async (mode) => {
  const { fixture, run, request } = await setup()
  fixture.source.push('12', '13')
  fixture.bulk = true
  let posts = 0
  fixture.fault = (path, method) => {
    if (path.endsWith('/items') && method === 'POST') {
      posts++
      fixture.dest.push(...(mode === 'partial' ? ['12'] : ['13', '12']))
      return Response.json({})
    }
  }
  const state = await run()
  expect(state).toMatchObject({
    outcome: 'unconfirmed',
    pending: true,
    enabled: false,
    added: 0,
    size: 1,
    coverage: { matched: mode === 'partial' ? 2 : 3, apple: 3, planned: 0 },
  })
  expect(await request()).toBe('paused')
  expect(posts).toBe(1)
})

it('carries review reasons forward only for unchanged source positions', async () => {
  const { t, fixture, run, status } = await setup()
  fixture.source.push('13')
  const first = await run()
  expect(first?.coverage?.reasons[0]?.positions).toEqual([2])
  expect((await run())?.coverage?.reasons).toEqual(first?.coverage?.reasons)
  fixture.source.reverse()
  fixture.calls = []
  vi.advanceTimersByTime(86400000)
  expect(await t.mutation(daily.request, { manual: false })).toBe('queued')
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect((await status())?.coverage).toBeUndefined()
  expect(fixture.calls).toEqual(['/v1/catalog/us/playlists/pl.u-test/tracks'])
})

it('reschedules an approved recovery before making requests if the shared window moved', async () => {
  const { t, fixture, status, searches, expected, recovery, exclude } = await recoveryFixture()
  await t.mutation(internal.searchBudget.block, { delayMs: 120000 })
  expect(
    await t.mutation(daily.request, {
      manual: true,
      recovery,
      repair: { target, expectedSize: 109, apply: true, exclude },
    }),
  ).toBe('cooldown')
  expect((await status())!.recoveryAt).toBeGreaterThanOrEqual(Date.now() + 120000)
  expect(fixture.calls).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(245000)
  await t.finishInProgressScheduledFunctions()
  expect(searches()).toBe(45)
  expect(fixture.writes).toBe(1)
  expect(fixture.dest).toEqual(expected)
})

it('blocks a second generation after a worker dies between sending and finishing', async () => {
  const { t, request, status } = await setup()
  const ticket = await t.run(async (ctx) => {
    const row = (await ctx.db.query('dailySync').unique())!
    await ctx.db.patch(row._id, { runningUntil: Date.now() + 100 })
    return { id: row._id, generation: row.generation }
  })
  expect(await t.mutation(daily.checkpoint, { ...ticket, pending: true })).toBe(true)
  vi.advanceTimersByTime(1000)
  expect(await request()).toBe('unconfirmed')
  expect(await status()).toMatchObject({ pending: true, running: false, outcome: 'interrupted' })
})

it('waits through a browser cooldown before reading either service, then allows one check', async () => {
  const { t, fixture, request, status } = await setup()
  const now = Date.now()
  await t.mutation(internal.searchBudget.block, { delayMs: 90000 })
  expect((await status())?.spotifyPauseUntil).toBe(now + 90000)
  expect(await request()).toBe('cooldown')
  expect(await t.mutation(daily.request, { manual: false })).toBe('cooldown')
  expect(fixture.calls).toEqual([])
  expect(await t.query(internal.searchBudget.status, {})).toMatchObject({ remaining: 50 })
  vi.advanceTimersByTime(90001)
  expect((await status())?.spotifyPauseUntil).toBe(0)
  expect(await request()).toBe('queued')
  expect(await request()).toBe('busy')
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(fixture.writes).toBe(0)
})

it('rechecks a private review within its original ten minutes without searching or writing twice', async () => {
  const { fixture, t, status } = await setup(['11', '12'])
  const stage = () => t.run(async (ctx) => (await ctx.db.query('dailySync').unique())?.staged)
  async function step(apply: boolean) {
    const reviewedSnapshot = (await t.query(daily.reviewChecks, {}))?.snapshot
    const repair = { target, expectedSize: 2, exclude: [], apply, review: true, reviewedSnapshot }
    expect(await t.mutation(daily.request, { manual: true, repair })).toBe('queued')
    vi.advanceTimersByTime(1)
    await t.finishInProgressScheduledFunctions()
  }
  await step(false)
  const expires = (await stage())?.expires
  expect((await t.query(daily.reviewChecks, {}))?.checks).toMatchObject([{ position: 2 }])
  vi.advanceTimersByTime(5000)
  await step(false)
  expect((await stage())?.expires).toBe(expires)
  expect(fixture.writes).toBe(0)
  await step(true)
  expect((await status())?.outcome).toBe('verified')
  expect(fixture.calls.filter((path) => path === '/v1/search')).toHaveLength(1)
  expect(fixture.writes).toBe(1)
  expect(await stage()).toBeNull()
  await step(true)
  expect((await status())?.outcome).toBe('stale')
  expect(fixture.writes).toBe(1)
})

it('cannot apply a private repair without the reviewed snapshot', async () => {
  const { fixture, t, status } = await setup(['11', '12'])
  for (const apply of [false, true]) {
    const repair = { target, expectedSize: 2, exclude: [], apply, review: true, reviewedSnapshot: 'old' }
    await t.mutation(daily.request, { manual: true, repair })
    vi.advanceTimersByTime(1)
    await t.finishInProgressScheduledFunctions()
  }
  expect((await status())?.outcome).toBe('stale')
  expect(fixture.writes).toBe(0)
})

it('invalidates private approval on a throttled append instead of scheduling a repair', async () => {
  const { fixture, t, status } = await setup(['11', '12'])
  for (const apply of [false, true]) {
    const reviewedSnapshot = (await t.query(daily.reviewChecks, {}))?.snapshot
    if (apply)
      fixture.fault = (path, method) =>
        path.endsWith('/items') && method === 'POST'
          ? new Response(null, { status: 429, headers: { 'Retry-After': '3600' } })
          : undefined
    const repair = { target, expectedSize: 2, exclude: [], apply, review: true, reviewedSnapshot }
    await t.mutation(daily.request, { manual: true, repair })
    vi.advanceTimersByTime(1)
    await t.finishInProgressScheduledFunctions()
  }
  const after = await status()
  expect(after?.outcome).toBe('cooldown')
  expect(after?.recoveryAt).toBeUndefined()
  expect(await t.query(daily.reviewChecks, {})).toBeNull()
  expect(fixture.writes).toBe(0)
})

async function previousHolds() {
  const state = await setup(['11', '12', '13'])
  await state.t.run(async (ctx) => {
    const row = (await ctx.db.query('dailySync').unique())!
    await ctx.db.patch(row._id, {
      coverage: {
        at: Date.now(),
        apple: 3,
        spotify: 1,
        matched: 1,
        planned: 0,
        appleSeconds: 600,
        spotifySeconds: 200,
        reasons: [
          { label: 'Title or version differs', positions: [3] },
          { label: 'Multiple matching editions', positions: [2] },
        ],
      },
    })
  })
  return state
}

it('lets the scheduled worker retry a tie once, verify the append and retain the rest across quota windows', async () => {
  const { fixture, t, status } = await previousHolds()
  vi.advanceTimersByTime(3600000)
  await t.run((ctx) => ctx.db.insert('searchBudget', { hits: Array(49).fill(Date.now()), providerUntil: 0 }))
  const tick = async () => {
    fixture.calls = []
    expect(await t.mutation(daily.request, { manual: false })).toBe('queued')
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    return status()
  }
  expect(await tick()).toMatchObject({
    outcome: 'verified',
    added: 1,
    held: 1,
    pending: false,
    coverage: { matched: 2, reasons: [{ positions: [3] }] },
  })
  expect(fixture.dest).toEqual(['11', '12'])
  expect(fixture.calls.filter((p) => p === '/v1/search')).toHaveLength(1)
  vi.advanceTimersByTime(3600000)
  expect(await tick()).toMatchObject({ outcome: 'unchanged', held: 1 })
  expect(fixture.calls).toEqual(['/v1/catalog/us/playlists/pl.u-test/tracks'])
  vi.advanceTimersByTime(86400000)
  expect(await tick()).toMatchObject({ added: 0, held: 1, coverage: { recheck: { checked: [3] } } })
  expect(fixture.calls).toContain('/v1/search')
  vi.advanceTimersByTime(86400000)
  expect(await tick()).toMatchObject({ outcome: 'unchanged', held: 1 })
  expect(fixture.calls).toEqual(['/v1/catalog/us/playlists/pl.u-test/tracks'])
  expect(fixture.writes).toBe(1)
})

it.each([true, false])(
  'rechecks catalog-only evidence before appending tied reissues (stable %s)',
  async (stable) => {
    const { fixture, run } = await setup()
    fixture.source.push('12')
    const song = {
      id: '12',
      type: 'songs',
      attributes: {
        playParams: { id: '12' },
        artistName: 'Joy',
        name: 'Hello (Mira Remix)',
        albumName: 'Seasons',
        durationInMillis: 200001,
        isrc: 'USAAA2400012',
        trackNumber: 4,
        discNumber: 1,
      },
      relationships: {
        albums: { data: [{ attributes: { artistName: 'Joy', releaseDate: '2022-02-02', isSingle: false } }] },
      },
    }
    const item = {
      type: 'track',
      id: '12',
      name: 'Hello - Mira Remix',
      artists: [{ name: 'Joy' }, { name: 'Mira' }],
      external_ids: { isrc: 'USAAA2400012' },
      album: { name: 'Seasons', artists: [{ name: 'Joy' }], album_type: 'album', release_date: '2022-02-02' },
      explicit: false,
      track_number: 4,
      disc_number: 1,
      duration_ms: 200000,
    }
    const other = { ...item, id: '99', album: { ...item.album, release_date: '2020-02-02' } }
    const first = {
      ...item,
      id: '11',
      name: 'Hello 11',
      artists: [{ name: 'Joy' }],
      external_ids: { isrc: 'USAAA2400011' },
    }
    fixture.fault = (path, method) => {
      if (path.endsWith('/tracks'))
        return Response.json({
          data: [
            { ...song, id: '11', attributes: { ...song.attributes, name: 'Hello 11', isrc: 'USAAA2400011' } },
            song,
          ],
        })
      if (path.endsWith('/songs')) {
        const changed = !stable && fixture.calls.filter((p) => p.endsWith('/songs')).length > 1
        return Response.json({
          data: [changed ? { ...song, attributes: { ...song.attributes, trackNumber: 5 } } : song],
        })
      }
      if (path.endsWith('/search')) return Response.json({ tracks: { items: [other, item] } })
      if (method === 'GET' && path.endsWith('/items'))
        return Response.json({
          items: fixture.dest.map((id) => ({ item: id === '11' ? first : item })),
          offset: 0,
          total: fixture.dest.length,
          next: null,
        })
    }
    if (!stable) {
      expect(await run()).toMatchObject({ outcome: 'changed', added: 0 })
      expect(fixture.writes).toBe(0)
      return
    }
    expect(await run()).toMatchObject({ outcome: 'verified', added: 1, coverage: { matched: 2 } })
    expect(fixture.dest).toEqual(['11', '12'])
    expect(await run()).toMatchObject({ outcome: 'unchanged', added: 0 })
    expect(fixture.writes).toBe(1)
  },
)

it('never promotes explicitly excluded repair positions during a daily retry', async () => {
  const { t, fixture, run } = await previousHolds()
  await t.run(async (ctx) => {
    const row = (await ctx.db.query('dailySync').unique())!
    await ctx.db.patch(row._id, { coverage: { ...row.coverage!, excluded: [2, 3] } })
  })
  expect(await run()).toMatchObject({ held: 2, added: 0, coverage: { excluded: [2, 3] } })
  expect(fixture.calls).not.toContain('/v1/search')
  expect(fixture.writes).toBe(0)
})

it('retains the previous holds when a retry fails before writing', async () => {
  const { fixture, run, status } = await previousHolds()
  const before = (await status())?.coverage
  fixture.fault = (p) =>
    p === '/v1/me' && fixture.calls.filter((x) => x === p).length > 1
      ? new Response(null, { status: 400 })
      : undefined
  expect(await run()).toMatchObject({ outcome: 'failed', coverage: before })
  expect(fixture.writes).toBe(0)
  fixture.fault = undefined
  expect(await run()).toMatchObject({ outcome: 'verified', added: 1 })
})

it('preserves exclusions and the current revision checkpoint through an ordinary repair', async () => {
  const { fixture, t, status } = await previousHolds()
  await t.run(async (ctx) => {
    const row = (await ctx.db.query('dailySync').unique())!
    await ctx.db.patch(row._id, {
      coverage: { ...row.coverage!, excluded: [2], recheck: { revision: 2, checked: [3] } },
    })
  })
  expect(
    await t.mutation(daily.request, {
      manual: true,
      repair: { target, expectedSize: 3, apply: false, exclude: [] },
    }),
  ).toBe('queued')
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await status()).toMatchObject({
    outcome: 'preview',
    coverage: { excluded: [2], recheck: { checked: [3] }, planned: 0 },
  })
  expect(fixture.writes).toBe(0)
})

it('resolves only prior holds via independent links and stages a verified track without Spotify search', async () => {
  const { fixture, t, status } = await previousHolds()
  const mbid = '12345678-abcd-4567-9123-123456789000'
  const id = 's'.repeat(22)
  const album = 'a'.repeat(22)
  const isrc = 'USAAA2400012'
  const entry = {
    recording: {
      title: 'Hello 12',
      artist: 'Joy',
      mbid: mbid.slice(0, -1) + '1',
      durationMs: 200000,
      isrcs: [isrc],
      video: false,
      version: '',
      possiblyTruncated: false,
      tracks: [{ mbid: 'slot', releaseId: mbid, disc: 1, position: 2, title: 'Hello 12' }],
    },
    releases: [
      {
        mbid,
        title: 'Seasons',
        artist: 'Joy',
        status: 'Official',
        country: null,
        groupId: 'group',
        edition: '',
        type: 'Album',
        date: null,
        barcode: null,
        secondaryTypes: [],
      },
    ],
  }
  await t.mutation(internal.catalog.save, { isrc, entries: [entry], fetchedAt: Date.now() })
  await t.mutation(internal.catalog.save, { isrc: 'USAAA2400013', entries: [], fetchedAt: Date.now() })
  vi.stubEnv('GEMINI_API_KEY', 'test-only')
  const fetcher = globalThis.fetch
  const prompts: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit) => {
    if (new URL(String(input)).hostname === 'generativelanguage.googleapis.com') {
      prompts.push(String(init.body))
      return Response.json({
        answers: {
          release: {
            type: 'choice',
            choice: 'release_1',
            probabilities: { release_1: 0.99, review: 0.01 },
            confidence: 0.99,
          },
        },
      })
    }
    return fetcher(input, init)
  })
  const item = {
    id,
    type: 'track',
    album: { id: album, name: 'Seasons', artists: [{ name: 'Joy' }], album_type: 'album' },
    artists: [{ name: 'Joy' }],
    name: 'Hello 12',
    external_ids: { isrc },
    disc_number: 1,
    track_number: 2,
    duration_ms: 200000,
    explicit: true,
  }
  fixture.fault = (p) => {
    if (p.endsWith('/release/' + mbid))
      return Response.json({
        id: mbid,
        relations: [{ ended: false, url: { resource: 'https://open.spotify.com/album/' + album } }],
      })
    if (p.endsWith('/albums/' + album)) return Response.json({ id: album, tracks: { items: [item] } })
    if (p.endsWith('/tracks/' + id)) return Response.json(item)
  }
  const repair = { target, expectedSize: 3, apply: false, review: true, links: true, exclude: [] }
  expect(await t.mutation(daily.request, { manual: true, repair })).toBe('queued')
  await vi.advanceTimersByTimeAsync(3000)
  await t.finishInProgressScheduledFunctions()
  expect(await status()).toMatchObject({
    outcome: 'preview',
    coverage: {
      planned: 1,
      assessments: [
        { position: 2, recording: 100, release: 90, evidence: 'suggestion · linked' },
        { position: 3, evidence: 'not_found' },
      ],
    },
  })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).not.toMatch(/USAAA|pl.u-test|test-only|12345678|spotify|apple/i)
  expect(fixture.calls).not.toContain('/v1/search')
  expect(fixture.writes).toBe(0)

  fixture.bulk = true
  const reviewedSnapshot = (await t.query(daily.reviewChecks, {}))!.snapshot!
  expect(
    await t.mutation(daily.request, { manual: true, repair: { ...repair, apply: true, reviewedSnapshot } }),
  ).toBe('queued')
  await vi.advanceTimersByTimeAsync(3000)
  await t.finishInProgressScheduledFunctions()
  expect(fixture.dest).toEqual(['11', id])
  expect((await status())?.outcome).toBe('verified')
  expect(prompts).toHaveLength(1)
  expect(fixture.calls).not.toContain('/v1/search')
})

it('keeps the 46 extra permits inside manual barcode reviews and honors the provider cooldown', async () => {
  const { t } = await previousHolds()
  const now = Date.now()
  await t.run((ctx) =>
    ctx.db.insert('searchBudget', {
      hits: Array.from({ length: 95 }, (_, i) => now - 95000 + i * 1000),
      providerUntil: 0,
    }),
  )
  const claim = (worker: boolean, barcodes: boolean) =>
    t.mutation(internal.searchBudget.claim, { worker, barcodes })
  expect(await claim(true, false)).toMatchObject({ reason: 'budget' })
  expect(await claim(false, true)).toMatchObject({ reason: 'budget' })
  expect(await claim(true, true)).toEqual({ ok: true })
  expect(await claim(true, true)).toMatchObject({ reason: 'budget' })
  expect(await t.query(internal.searchBudget.status, {})).toMatchObject({
    remaining: 0,
    resetAt: now - 49000 + 86400000,
  })
  await t.mutation(internal.searchBudget.block, { delayMs: 5000 })
  expect(await claim(true, true)).toMatchObject({ reason: 'provider' })
})

it.each([true, false])(
  'checks the barcode slot even with partial dates, rating conflict %s',
  async (conflict) => {
    const { fixture, t, status } = await previousHolds()
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('dailySync').unique())!
      await ctx.db.patch(row._id, { budgetResetAt: Date.now() + 50000 })
    })
    const album = 'a'.repeat(22),
      id = 's'.repeat(22)
    const item = {
      id,
      type: 'track',
      album: {
        id: album,
        name: 'Seasons',
        artists: [{ name: 'Joy' }],
        release_date: '2020',
        album_type: 'album',
      },
      artists: [{ name: 'Joy' }],
      name: 'Hello 12',
      external_ids: { isrc: 'USAAA2400012' },
      disc_number: 1,
      track_number: 2,
      duration_ms: 200000,
      explicit: !conflict,
    }
    fixture.fault = (path) => {
      if (path.endsWith('/songs'))
        return Response.json({
          data: [
            {
              id: '12',
              type: 'songs',
              attributes: { name: 'Hello 12', artistName: 'Joy', discNumber: 1, trackNumber: 2 },
              relationships: {
                albums: {
                  data: [{ attributes: { upc: '036000291452', releaseDate: '2020', artistName: 'Joy' } }],
                },
              },
            },
          ],
        })
      if (path.endsWith('/search'))
        return Response.json({
          albums: { items: [{ id: 'b'.repeat(22) }, { id: album }] },
          tracks: { items: [] },
        })
      if (path.endsWith('/albums/' + 'b'.repeat(22)))
        return Response.json({ id: 'b'.repeat(22), external_ids: { upc: '4006381333931' } })
      if (path.endsWith('/albums/' + album))
        return Response.json({ id: album, external_ids: { upc: '0036000291452' }, tracks: { items: [item] } })
      if (path.endsWith('/tracks/' + id)) return Response.json(item)
    }
    const repair = {
      target,
      expectedSize: 3,
      apply: false,
      review: true,
      barcodes: true,
      positions: [2],
      exclude: [],
    }
    const run = async (apply: boolean, reviewedSnapshot?: string) => {
      expect(
        await t.mutation(daily.request, { manual: true, repair: { ...repair, apply, reviewedSnapshot } }),
      ).toBe('queued')
      await vi.advanceTimersByTimeAsync(3000)
      await t.finishInProgressScheduledFunctions()
    }
    await run(false)
    if (conflict) {
      expect(await status()).toMatchObject({
        outcome: 'preview',
        coverage: { planned: 0, assessments: [{ position: 2, recording: 0 }] },
      })
      expect(fixture.writes).toBe(0)
      expect(fixture.calls.filter((p) => p.endsWith('/search'))).toHaveLength(1)
      return
    }
    expect(await status()).toMatchObject({
      outcome: 'preview',
      coverage: {
        planned: 1,
        assessments: [
          { position: 2, recording: 100, release: 100, evidence: 'barcode verified · exact slot' },
        ],
      },
    })
    expect(fixture.writes).toBe(0)
    fixture.bulk = true
    await run(true, (await t.query(daily.reviewChecks, {}))!.snapshot)
    expect((await status())?.outcome).toBe('verified')
    expect(fixture.dest).toEqual(['11', id])
    expect(fixture.calls.filter((p) => p.endsWith('/search'))).toHaveLength(1)
  },
)

it('scopes barcode previews to active holds without permanently excluding the other positions', async () => {
  const { t, status, fixture } = await previousHolds()
  const repair = {
    target,
    expectedSize: 3,
    apply: false,
    review: true,
    barcodes: true,
    positions: [1],
    exclude: [],
  }
  await t.mutation(daily.request, { manual: true, repair })
  await vi.advanceTimersByTimeAsync(1000)
  await t.finishInProgressScheduledFunctions()
  expect((await status())?.outcome).toBe('stale')
  expect(fixture.calls).not.toContain('/v1/search')
  expect(fixture.writes).toBe(0)
})

it.each([true, false])('binds the reviewed release to a fresh search, correct ID %s', async (correct) => {
  const { t, fixture, status } = await previousHolds()
  await t.run(async (ctx) => {
    const row = (await ctx.db.query('dailySync').unique())!
    await ctx.db.patch(row._id, {
      coverage: {
        ...row.coverage!,
        assessments: [{ position: 2, recording: 95, release: 30, evidence: 'other release' }],
      },
    })
  })
  const id = 'a'.repeat(22)
  fixture.fault = (path) =>
    path.endsWith('/search')
      ? Response.json({
          tracks: {
            items: [
              {
                id,
                type: 'track',
                name: 'Hello 12',
                artists: [{ name: 'Joy' }],
                album: {
                  name: 'Autumn Hits',
                  album_type: 'compilation',
                  artists: [{ name: 'Various Artists' }],
                },
                external_ids: { isrc: 'USAAA2400012' },
                duration_ms: 200000,
                explicit: true,
              },
            ],
          },
        })
      : undefined
  const repair = {
    target,
    expectedSize: 3,
    apply: false,
    review: true,
    barcodes: true,
    positions: [2],
    exclude: [],
    reviewedTrack: correct ? id : 'b'.repeat(22),
  }
  await t.mutation(daily.request, { manual: true, repair })
  await vi.advanceTimersByTimeAsync(2000)
  await t.finishInProgressScheduledFunctions()
  expect((await status())?.outcome).toBe(correct ? 'preview' : 'stale')
  expect(fixture.writes).toBe(0)
  const preview = await t.query(daily.reviewChecks, {})
  if (!correct) return expect(preview).toBeNull()
  expect(preview?.positions).toEqual([2])
  expect(preview?.checks?.[0]?.reason).toContain('different release')
  await t.mutation(daily.request, { manual: true, repair })
  await vi.advanceTimersByTimeAsync(2000)
  await t.finishInProgressScheduledFunctions()
  expect(fixture.calls.filter((p) => p.endsWith('/search'))).toHaveLength(2)
  await t.mutation(daily.request, {
    manual: true,
    repair: { ...repair, apply: true, reviewedTrack: 'b'.repeat(22), reviewedSnapshot: preview!.snapshot },
  })
  await vi.advanceTimersByTimeAsync(2000)
  await t.finishInProgressScheduledFunctions()
  expect((await status())?.outcome).toBe('stale')
  expect(fixture.writes).toBe(0)
})
