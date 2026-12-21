import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { internal } from '../convex/_generated/api'
import schema from '../convex/schema'
import { parseRecording } from '../convex/catalogData'

const modules = import.meta.glob('../convex/**/*.ts')
const catalog = internal.catalog
const isrc = 'USZZZ2600001'
const id = (n: number) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0')
const credit = [{ name: 'Pilot', joinphrase: '' }]
function album(n: number, compilation = false) {
  return {
    id: id(100 + n),
    title: 'Album ' + n,
    'artist-credit': credit,
    status: 'Official',
    barcode: '0001234',
    'release-group': {
      id: id(200 + n),
      'primary-type': 'Album',
      'secondary-types': compilation ? ['Compilation'] : [],
    },
    media: [{ position: 1, tracks: [{ id: id(300 + n), title: 'Tune', position: n + 1 }] }],
  }
}
function detail(n = 1) {
  return {
    id: id(n),
    title: 'Tune',
    video: false,
    length: 151000,
    'artist-credit': credit,
    isrcs: [isrc],
    releases: [album(0), album(1, true)],
    unrelated: 'unwanted data',
  }
}
const index = { isrc, recordings: [{ id: id(1) }] }
beforeEach(() => {
  vi.useFakeTimers()
  vi.setTimerTickMode('nextTimerAsync')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('uses independent catalog data, preserves track positions, and skips the network on a warm read', async () => {
  const t = convexTest(schema, modules)
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(index))
    .mockResolvedValueOnce(Response.json(detail()))
  vi.stubGlobal('fetch', fetcher)
  expect(await t.action(catalog.refresh, { isrc: 'us-zzz-26-00001' })).toEqual({ status: 'updated' })
  const result = await t.query(catalog.lookup, { isrc })
  expect(result?.entries[0]?.recording.tracks).toMatchObject([{ position: 1 }, { position: 2 }])
  expect(result?.entries[0]?.releases[1]).toMatchObject({
    secondaryTypes: ['Compilation'],
    barcode: '0001234',
  })
  expect(JSON.stringify(result)).not.toContain('unwanted')
  expect(await t.action(catalog.refresh, { isrc })).toEqual({ status: 'cached' })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls[0]?.[1].headers['User-Agent']).toContain('PassTheSet')
})

it('keeps distinct recordings per code, deduplicates releases and rejects stale refreshes', async () => {
  const t = convexTest(schema, modules)
  const entries = [1, 2].map((n) => {
    const r = detail(n)
    for (const a of r.releases) a.media[0]!.tracks[0]!.id = id(n * 1000 + a.media[0]!.tracks[0]!.position)
    return parseRecording(r, r.id, isrc)
  })
  const fetchedAt = Date.now()
  await t.mutation(catalog.save, { isrc, entries, fetchedAt })
  expect(await t.mutation(catalog.save, { isrc, entries: [], fetchedAt: fetchedAt - 1 })).toBe(false)
  expect((await t.query(catalog.lookup, { isrc }))?.entries).toHaveLength(2)
  expect(await t.run((ctx) => ctx.db.query('mbReleases').take(5))).toHaveLength(2)
  await t.mutation(catalog.save, { isrc, entries: entries.slice(0, 1), fetchedAt: fetchedAt + 1 })
  expect((await t.query(catalog.lookup, { isrc }))?.entries).toHaveLength(1)
})

it('does not replace good results on invalid data, failed reads or ambiguous overflow', async () => {
  const t = convexTest(schema, modules)
  const entries = [parseRecording(detail(), id(1), isrc)]
  await t.mutation(catalog.save, { isrc, entries, fetchedAt: Date.now() - 31 * 86400000 })
  const old = await t.query(catalog.lookup, { isrc })
  expect(old?.fresh).toBe(false)
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...index, isrc: 'USZZZ2600002' }))
      .mockResolvedValueOnce(Response.json({ isrc, recordings: [1, 2, 3, 4, 5].map((n) => ({ id: id(n) })) }))
      .mockRejectedValueOnce(new Error('offline')),
  )
  for (const status of ['invalid_response', 'ambiguous', 'unavailable']) {
    expect(await t.action(catalog.refresh, { isrc })).toEqual({ status })
    const hit = await t.query(catalog.lookup, { isrc })
    expect(hit?.entries).toEqual(old?.entries)
    expect(hit?.fresh).toBe(false)
  }
})
it('shares the service cooldown between requests and honors Retry-After', async () => {
  const t = convexTest(schema, modules)
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '90' } }))
  vi.stubGlobal('fetch', fetcher)
  const now = Date.now()
  const result = await t.action(catalog.refresh, { isrc })
  if (result.status !== 'retry') throw Error('Expected backoff')
  expect(result.retryAt).toBeGreaterThanOrEqual(now + 90000)
  expect(await t.action(catalog.refresh, { isrc: 'USZZZ2600002' })).toEqual(result)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(await t.query(catalog.lookup, { isrc })).toBeNull()
})
it('rejects mismatched recordings and marks capped release lists for review', () => {
  expect(() => parseRecording(detail(), id(2), isrc)).toThrow()
  expect(() => parseRecording(detail(), id(1), 'USZZZ2600002')).toThrow()
  const full = { ...detail(), releases: Array.from({ length: 25 }, (_, n) => album(n)) }
  expect(parseRecording(full, id(1), isrc).recording.possiblyTruncated).toBe(true)
})

it('caches MusicBrainz misses briefly, without treating a missing recording detail as an empty lookup', async () => {
  const t = convexTest(schema, modules)
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(index))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', fetcher)
  for (let i = 0; i < 2; i++)
    expect(await t.action(catalog.refresh, { isrc })).toEqual({ status: 'not_found' })
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(await t.action(catalog.refresh, { isrc, force: true })).toEqual({ status: 'invalid_response' })
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('retries a short 503 once even when the detail request had to wait for the gate', async () => {
  const t = convexTest(schema, modules)
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(index))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json(detail()))
  vi.stubGlobal('fetch', fetcher)
  expect(await t.action(catalog.refresh, { isrc })).toEqual({ status: 'updated' })
  expect(fetcher).toHaveBeenCalledTimes(3)
}, 10000)

it('withdraws a fresh result on overflow and rejects a late miss', async () => {
  const t = convexTest(schema, modules)
  const entries = [parseRecording(detail(), id(1), isrc)]
  await t.mutation(catalog.save, { isrc, entries, fetchedAt: Date.now() - 5 })
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ isrc, recordings: [1, 2, 3, 4, 5].map((n) => ({ id: id(n) })) }),
      ),
  )
  expect(await t.action(catalog.refresh, { isrc, force: true })).toEqual({ status: 'ambiguous' })
  expect(await t.query(catalog.lookup, { isrc })).toMatchObject({ entries, fresh: false, ambiguous: true })
  expect(await t.mutation(catalog.save, { isrc, entries: [], fetchedAt: Date.now() - 1 })).toBe(false)
})

it('links two separately verified codes to a single recording and distinguishes blank and unknown barcodes', async () => {
  const t = convexTest(schema, modules)
  const raw = {
    ...detail(),
    isrcs: [isrc, 'USZZZ2600002'],
    releases: [
      { ...album(0), barcode: '' },
      { ...album(1), barcode: null },
    ],
  }
  for (const code of raw.isrcs) {
    const entries = [parseRecording(raw, id(1), code)]
    await t.mutation(catalog.save, { isrc: code, entries, fetchedAt: Date.now() })
    const found = await t.query(catalog.lookup, { isrc: code })
    expect(found?.entries[0]?.releases.map((r) => r.barcode)).toEqual(['', null])
  }
  expect(await t.run((ctx) => ctx.db.query('mbRecordings').take(2))).toHaveLength(1)
})

it('retains the credited and canonical name from one identified MusicBrainz artist', () => {
  const raw = {
    ...detail(),
    'artist-credit': [{ name: 'Pilot', joinphrase: '', artist: { id: id(123), name: 'The Pilot' } }],
  }
  expect(parseRecording(raw, id(1), isrc).recording.lead).toEqual({
    credited: 'Pilot',
    canonical: 'The Pilot',
    mbid: id(123),
  })
  expect(parseRecording(detail(), id(1), isrc).recording.lead).toBeUndefined()
})

it('limits alternate codes to fresh unambiguous cached recordings', async () => {
  const t = convexTest(schema, modules)
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(index))
    .mockResolvedValueOnce(Response.json({ ...detail(), isrcs: [isrc, 'USZZZ2600002'] }))
  vi.stubGlobal('fetch', fetcher)
  await t.action(catalog.refresh, { isrc })
  const query = () => t.query(catalog.alternateRecordings, { codes: [isrc, 'USZZZ2600003'] })
  expect(await query()).toMatchObject([{ isrc, recording: { isrcs: [isrc, 'USZZZ2600002'] } }])
  vi.setSystemTime(Date.now() + 31 * 86400000)
  expect(await query()).toEqual([])
  expect(fetcher).toHaveBeenCalledTimes(2)
})
