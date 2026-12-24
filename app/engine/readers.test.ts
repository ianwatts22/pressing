import { afterEach, expect, it, vi } from 'vitest'
import {
  applePlaylists,
  applePlaylistTracks,
  appleTracks,
  createReadSession,
  spotifyPlaylists,
  spotifyTracks,
} from './readers'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function responses(...pages: unknown[]) {
  const get = vi.fn(async (_url: URL, _options: RequestInit) => {
    const page = pages.shift()
    if (page === undefined) throw Error('Unexpected request')
    return page instanceof Response ? page : Response.json(page)
  })
  vi.stubGlobal('fetch', get)
  return get
}

const saved = {
  type: 'track',
  id: 'spotifyId',
  name: 'Cinders',
  artists: [{ name: 'Ginkgo' }],
  external_ids: { isrc: 'USXYZ2500001' },
  duration_ms: 200100,
  explicit: false,
}
const entry = {
  type: 'library-songs',
  id: 'i.track',
  attributes: {
    name: saved.name,
    artistName: 'Ginkgo',
    playParams: { id: 'i.track', catalogId: '99' },
  },
}
const storefront = { data: [{ id: 'ca' }] }
const details = {
  type: 'songs',
  id: '99',
  attributes: {
    name: saved.name,
    artistName: 'Ginkgo',
    isrc: saved.external_ids.isrc,
    albumName: 'Sound of the Summer',
    contentRating: 'clean',
  },
  relationships: {
    albums: { data: [{ attributes: { artistName: 'Various Artists', isCompilation: true } }] },
  },
}

it('reads saved Spotify pages, counts unsupported rows, and preserves repeated entries', async () => {
  const progress = vi.fn()
  const next = 'https://api.spotify.com/v1/me/tracks?offset=2&limit=2'
  const get = responses(
    { total: 6, offset: 0, next, items: [{ track: saved }, { track: null }] },
    {
      total: 6,
      offset: 2,
      next: null,
      items: [
        { track: { ...saved, is_local: true } },
        { track: { type: 'episode' } },
        { track: saved },
        { track: { ...saved, id: null } },
      ],
    },
  )
  const { tracks, skipped } = await spotifyTracks('spotify', null, progress)
  expect(get.mock.calls.map(([url]) => url.href)).toEqual([
    'https://api.spotify.com/v1/me/tracks?limit=50',
    next,
  ])
  expect(get.mock.calls[1]?.[1]).toMatchObject({
    method: 'GET',
    headers: { Authorization: 'Bearer spotify' },
    redirect: 'error',
    cache: 'no-store',
  })
  expect(progress.mock.calls).toEqual([
    [2, 6, 'tracks'],
    [6, 6, 'tracks'],
  ])
  expect(skipped).toBe(4)
  expect(tracks).toHaveLength(2)
  expect(tracks[0]).toMatchObject({ id: 'spotifyId', library: true, inPlaylist: false, seconds: 200.1 })
  expect(tracks[1]).toEqual(tracks[0])
})

it('reads a Spotify playlist using current item wrappers, preserving market restrictions', async () => {
  const get = responses({
    total: 2,
    offset: 0,
    next: null,
    items: [{ item: { ...saved, restrictions: { reason: 'market' } } }, { item: saved, is_local: true }],
  })
  const result = await spotifyTracks('spotify', 'test', vi.fn())
  expect(get.mock.calls[0]?.[0].pathname).toBe('/v1/playlists/test/items')
  expect(result.skipped).toBe(1)
  expect(result.tracks[0]).toMatchObject({ available: false, inPlaylist: true, library: false })
})

it('reads playlist names and identifiers on both services', async () => {
  responses(
    { total: 1, offset: 0, next: null, items: [{ id: 'one', name: 'Playlist' }] },
    { data: [{ id: 'p.ab', attributes: { name: 'Transfer' } }] },
  )
  expect(await spotifyPlaylists('spotify')).toEqual([{ id: 'one', name: 'Playlist' }])
  expect(await applePlaylists('developer', 'user')).toEqual([{ id: 'p.ab', name: 'Transfer' }])
})

it('merges Apple catalog details by ID without collapsing repeats or overwriting library edits', async () => {
  const progress = vi.fn()
  const get = responses(
    {
      data: [entry, { type: 'library-music-videos' }],
      next: '/v1/me/library/playlists/p.id/tracks?offset=2',
      meta: { total: 4 },
    },
    {
      data: [
        { ...entry, id: 'i.two', attributes: { ...entry.attributes, albumName: 'Custom album' } },
        { ...entry, id: 'i.local', attributes: { ...entry.attributes, playParams: { id: 'i.local' } } },
      ],
    },
    storefront,
    { data: [details] },
  )
  const { tracks, skipped, skippedPositions } = await appleTracks('developer', 'user', 'p.id', progress)
  expect(skippedPositions).toEqual([2])
  expect(tracks[0]?.libraryId).toBe('i.track')
  expect(skipped).toBe(1)
  expect(progress.mock.calls).toEqual([
    [2, 4, 'tracks'],
    [4, 4, 'tracks'],
    [0, 1, 'catalog'],
    [1, 1, 'catalog'],
  ])
  expect(tracks.map((track) => track.id)).toEqual(['99', '99', 'i.local'])
  expect(tracks[0]).toMatchObject({
    isrc: 'USXYZ2500001',
    explicit: false,
    album: 'Sound of the Summer',
    compilation: true,
    albumArtist: 'Various Artists',
    inPlaylist: true,
    library: false,
  })
  expect(tracks[1]?.album).toBe('Custom album')
  expect(tracks[2]).toMatchObject({ isrc: '', explicit: null })
  expect(get.mock.calls[0]?.[1].headers).toEqual({
    Authorization: 'Bearer developer',
    'Music-User-Token': 'user',
  })
  expect(get.mock.calls[3]?.[0].pathname).toBe('/v1/catalog/ca/songs')
  expect(get.mock.calls[3]?.[0].searchParams.get('ids')).toBe('99')
  expect(get.mock.calls[3]?.[1].headers).toEqual({ Authorization: 'Bearer developer' })
})

it('batches Apple requests and keeps songs without a corresponding available catalog release', async () => {
  const data = Array.from({ length: 101 }, (_, i) => ({
    ...entry,
    id: 'i.' + i,
    attributes: { ...entry.attributes, playParams: { id: 'i.' + i, catalogId: String(i + 1) } },
  }))
  const get = responses({ data }, storefront, { data: [details] }, { data: [] })
  const result = await appleTracks('developer', 'user', null, vi.fn())
  expect(get.mock.calls[0]?.[0].pathname).toBe('/v1/me/library/songs')
  expect(get.mock.calls[2]?.[0].searchParams.get('ids')?.split(',')).toHaveLength(100)
  expect(get.mock.calls[3]?.[0].searchParams.get('ids')).toBe('101')
  expect(result.tracks[98]).toMatchObject({
    id: '99',
    isrc: 'USXYZ2500001',
    library: true,
    inPlaylist: false,
  })
  expect(result.tracks[100]).toMatchObject({ id: '101', isrc: '', explicit: null })
})

it.each([
  'https://elsewhere.invalid/v1/me/tracks?offset=1',
  '/v1/me/playlists?offset=1',
  '/v1/me/tracks?offset=0',
  '/v1/me/tracks?offset=2',
  null,
])('refuses a missing or invalid Spotify continuation (%s)', async (next) => {
  const get = responses({ total: 2, offset: 0, next, items: [{ track: saved }] })
  await expect(spotifyTracks('spotify', null, vi.fn())).rejects.toThrow('incomplete')
  expect(get).toHaveBeenCalledTimes(1)
})

it('rejects a second Apple authorization failure after one retry on a later page', async () => {
  vi.useFakeTimers()
  const get = responses(
    { data: [entry], next: '/v1/me/library/songs?offset=1' },
    Response.json({}, { status: 401 }),
    Response.json({ errors: [{ detail: 'private data' }] }, { status: 401 }),
  )
  const rejected = expect(appleTracks('developer', 'user', null, vi.fn())).rejects.toThrow(
    /^Reconnect Apple Music/,
  )
  await vi.runAllTimersAsync()
  await rejected
  expect(get).toHaveBeenCalledTimes(3)
})

it('recovers one transient Apple 401 on a continuation and respects server delay on 503', async () => {
  vi.useFakeTimers()
  const get = responses(
    { data: [entry], next: '?offset=1' },
    Response.json({}, { status: 401 }),
    { data: [entry] },
    storefront,
    Response.json({}, { status: 503, headers: { 'Retry-After': '2' } }),
    { data: [details] },
  )
  const result = appleTracks('dev', 'user', null, vi.fn())
  await vi.advanceTimersByTimeAsync(2499)
  expect(get).toHaveBeenCalledTimes(5)
  await vi.runAllTimersAsync()
  expect((await result).tracks.map((t) => t.isrc)).toEqual([details.attributes.isrc, details.attributes.isrc])
})

it.each(['network', '5xx'])('degrades only failed catalog IDs after persistent %s errors', async (mode) => {
  vi.useFakeTimers()
  const data = Array.from({ length: 101 }, (_, i) => ({
    ...entry,
    attributes: {
      ...entry.attributes,
      isrc: details.attributes.isrc,
      playParams: { id: entry.id, catalogId: String(i + 1) },
    },
  }))
  data.push(data[100]!)
  const get = vi.fn(async (url: URL) => {
    if (url.pathname.endsWith('/storefront')) return Response.json(storefront)
    if (!url.pathname.includes('/catalog/')) return Response.json({ data })
    if (url.searchParams.get('ids') !== '101') return Response.json({ data: [details] })
    if (mode === 'network') throw new TypeError('Failed to fetch')
    return Response.json({}, { status: 502 })
  })
  vi.stubGlobal('fetch', get)
  const result = appleTracks('dev', 'user', null, vi.fn())
  await vi.runAllTimersAsync()
  const { tracks, degradedCatalog } = await result
  expect(get).toHaveBeenCalledTimes(6)
  expect(degradedCatalog).toBe(1)
  expect(tracks[98]?.isrc).toBe(details.attributes.isrc)
  expect(tracks.slice(100).map((t) => t.isrc)).toEqual(['', ''])
})

it('rejects exhausted collection errors and never softens a catalog permission denial', async () => {
  vi.useFakeTimers()
  const get = responses(
    ...Array.from({ length: 3 }, () => Response.json({}, { status: 503 })),
    { data: [entry] },
    storefront,
    Response.json({}, { status: 403 }),
  )
  const failed = expect(appleTracks('dev', 'user', null, vi.fn())).rejects.toThrow('temporarily unavailable')
  await vi.runAllTimersAsync()
  await failed
  await expect(appleTracks('dev', 'user', null, vi.fn())).rejects.toThrow('Check access')
  expect(get).toHaveBeenCalledTimes(6)
})

it('honors short rate limit waits and avoids automatic retries for Spotify quota exhaustion', async () => {
  const headers = { 'Retry-After': '0' }
  const get = responses(
    Response.json({ error: {} }, { status: 429, headers }),
    { total: 0, offset: 0, next: null, items: [] },
    Response.json({ error: { reason: 'QUOTA_EXCEEDED' } }, { status: 429, headers }),
  )
  expect(await spotifyPlaylists('spotify')).toEqual([])
  await expect(spotifyPlaylists('spotify')).rejects.toThrow('temporarily limited')
  expect(get).toHaveBeenCalledTimes(3)
})

it('fills Spotify offset windows concurrently and joins out-of-order completions in source order', async () => {
  let active = 0
  let peak = 0
  const finished: number[] = []
  vi.stubGlobal('fetch', async (url: URL) => {
    const offset = Number(url.searchParams.get('offset'))
    peak = Math.max(peak, ++active)
    await new Promise((resolve) => setTimeout(resolve, offset === 50 ? 20 : 0))
    active--
    finished.push(offset)
    const items = Array.from({ length: Math.min(50, 207 - offset) }, (_, i) => ({
      track: { ...saved, id: String(offset + i) },
    }))
    const next = offset < 200 ? '?limit=50&offset=' + (offset + 50) : null
    return Response.json({ items, offset, total: 207, next })
  })
  const { tracks } = await spotifyTracks('token', null, vi.fn())
  expect(peak).toBe(3)
  expect(finished.indexOf(50)).toBeGreaterThan(finished.indexOf(100))
  expect(tracks.map((t) => t.id)).toEqual(Array.from({ length: 207 }, (_, i) => String(i)))
})

it('shares Apple capacity and one storefront and catalog lookup across playlist and library', async () => {
  let active = 0
  let peak = 0
  const get = vi.fn(async (url: URL) => {
    peak = Math.max(peak, ++active)
    await new Promise((resolve) => setTimeout(resolve, 1))
    active--
    if (url.pathname.endsWith('/storefront')) return Response.json(storefront)
    if (url.pathname.includes('/catalog/')) return Response.json({ data: [details] })
    expect(url.searchParams.get('limit')).toBe('100')
    const offset = Number(url.searchParams.get('offset'))
    return Response.json({
      data: Array(Math.min(100, 408 - offset)).fill(entry),
      meta: { total: 408 },
      next: offset < 400 ? '?offset=' + (offset + 100) : null,
    })
  })
  vi.stubGlobal('fetch', get)
  const session = createReadSession()
  const results = await Promise.all(
    [null, 'p.a'].map((key) => appleTracks('dev', 'user', key, vi.fn(), session)),
  )
  expect(peak).toBe(4)
  expect(get).toHaveBeenCalledTimes(12)
  for (const result of results) {
    expect(result.tracks).toHaveLength(408)
    expect(result.tracks.every((t) => t.isrc === saved.external_ids.isrc)).toBe(true)
  }
})

// The library holds song 99. So does every playlist p.N, and all but p.0 add their own song 100 + N.
function playlistServer(answer: (n: number, attempt: number) => Response | undefined = () => undefined) {
  const stats = { active: 0, readers: [] as number[], started: [] as number[], lookups: [] as string[][] }
  const attempts = new Map<number, number>()
  vi.stubGlobal('fetch', async (url: URL) => {
    if (url.pathname.endsWith('/storefront')) return Response.json(storefront)
    const ids = url.searchParams.get('ids')?.split(',')
    if (ids) {
      stats.lookups.push(ids)
      const failed = ids.includes('103') && answer(-1, stats.lookups.length)
      return failed || Response.json({ data: ids.map((id) => ({ ...details, id })) })
    }
    const n = Number(/p\.(\d+)\/tracks$/.exec(url.pathname)?.[1] ?? NaN)
    if (Number.isNaN(n)) return Response.json({ data: [entry] })
    const attempt = (attempts.get(n) ?? 0) + 1
    attempts.set(n, attempt)
    stats.started.push(n)
    stats.readers.push(++stats.active)
    // Later playlists answer first.
    await new Promise((resolve) => setTimeout(resolve, 12 - n))
    stats.active--
    const song = (id: string) => ({
      ...entry,
      id: 'i.' + id,
      attributes: { ...entry.attributes, playParams: { id: 'i.' + id, catalogId: id } },
    })
    return answer(n, attempt) ?? Response.json({ data: n ? [entry, song(String(100 + n))] : [entry] })
  })
  return stats
}
const twelve = Array.from({ length: 12 }, (_, n) => 'p.' + n)
const own = twelve.slice(1).map((_, n) => String(101 + n))
async function readTwelve() {
  const session = createReadSession()
  await appleTracks('dev', 'user', null, vi.fn(), session)
  return applePlaylistTracks(twelve, 'dev', 'user', session)
}

it('reads four playlists at a time, keeps their order and looks up their other songs together', async () => {
  const stats = playlistServer()
  const lists = await readTwelve()
  expect(Math.max(...stats.readers)).toBe(4)
  expect(stats.started).toHaveLength(12)
  expect(lists.map((l) => l.tracks.map((t) => t.id))).toEqual([['99'], ...own.map((id) => ['99', id])])
  expect(lists.every((l) => !l.degradedCatalog && l.tracks.every((t) => t.isrc && t.compilation))).toBe(true)
  expect(stats.lookups).toEqual([['99'], own])
})

it('continues with two playlist readers once Apple asks for a pause', async () => {
  const stats = playlistServer((n, attempt) =>
    n === 3 && attempt === 1
      ? Response.json({}, { status: 429, headers: { 'Retry-After': '0' } })
      : undefined,
  )
  const lists = await readTwelve()
  expect(lists.map((l) => l.tracks.length)).toEqual([1, ...own.map(() => 2)])
  expect(stats.started.filter((n) => n === 3)).toHaveLength(2)
  expect(stats.readers.slice(0, 4)).toEqual([1, 2, 3, 4])
  expect(Math.max(...stats.readers.slice(-6))).toBe(2)
})

it('starts no more playlists after one cannot be read', async () => {
  const stats = playlistServer((n) => (n === 3 ? Response.json({}, { status: 404 }) : undefined))
  await expect(readTwelve()).rejects.toThrow('could not open this collection')
  await new Promise((resolve) => setTimeout(resolve, 40))
  expect(stats.started.length).toBeLessThan(8)
  expect(stats.lookups).toEqual([['99']])
})

it('counts a failed shared lookup only on the playlists that hold those songs', async () => {
  vi.useFakeTimers()
  const stats = playlistServer((n) => (n === -1 ? Response.json({}, { status: 503 }) : undefined))
  const reading = readTwelve()
  await vi.runAllTimersAsync()
  const lists = await reading
  expect(lists.map((l) => l.degradedCatalog)).toEqual([0, ...own.map(() => 1)])
  expect(lists.every((l) => l.tracks.every((t) => (t.id === '99') === !!t.isrc))).toBe(true)
  // Three attempts, then no further lookup for the same songs.
  expect(stats.lookups).toHaveLength(4)
})

it('does not guess pages without totals and keeps opaque cursors intact', async () => {
  const get = responses(
    { data: Array(100).fill({}), next: '?offset=100' },
    { data: [{}], next: '?cursor=xyz' },
    { data: [{}] },
  )
  await appleTracks('dev', 'user', null, vi.fn())
  expect(get.mock.calls.map(([url]) => url.search)).toEqual([
    '?limit=100',
    '?offset=100&limit=100',
    '?cursor=xyz',
  ])
})

it('rejects inconsistent continuations even when a later offset has already loaded', async () => {
  const get = responses(
    { data: Array(100).fill({}), next: '?offset=100', meta: { total: 201 } },
    { data: Array(100).fill({}), next: '?offset=200&cursor=changed' },
    { data: [{}] },
  )
  await expect(appleTracks('dev', 'user', null, vi.fn())).rejects.toThrow('incomplete')
  expect(get).toHaveBeenCalledTimes(3)
})

it('shares a cooldown within a provider, permits the other provider, and cancels queued retries', async () => {
  vi.useFakeTimers()
  const get = responses(Response.json({}, { status: 429, headers: { 'Retry-After': '5' } }), { data: [] })
  const controller = new AbortController()
  const session = createReadSession(controller.signal)
  const first = spotifyPlaylists('token', session)
  await vi.advanceTimersByTimeAsync(1)
  const second = spotifyPlaylists('token', session)
  expect(await applePlaylists('dev', 'user', session)).toEqual([])
  await vi.advanceTimersByTimeAsync(4900)
  expect(get).toHaveBeenCalledTimes(2)
  controller.abort()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  await expect(second).rejects.toMatchObject({ name: 'AbortError' })
  expect(get).toHaveBeenCalledTimes(2)
})

it('rejects missing playlists when inspecting the full directory', async () => {
  responses({ data: [{ id: 'p.good', attributes: { name: 'Playlist' } }, { id: 'p.bad' }] })
  await expect(applePlaylists('dev', 'user', createReadSession(), true)).rejects.toThrow('every playlist')
})

it('distinguishes playlist item flags from wrappers and checks track URIs when type is absent', async () => {
  const id = 'abcdefghijABCDEFGHIJ12'
  const track = { ...saved, id, uri: 'spotify:track:' + id }
  responses({
    total: 4,
    offset: 0,
    next: null,
    items: [
      { item: { ...track, track: true, episode: false } },
      { item: { ...track, type: undefined } },
      { item: { ...track, type: undefined, id: 'other' } },
      { item: { ...track, type: 'episode' } },
    ],
  })
  const result = await spotifyTracks('token', 'playlist', vi.fn())
  expect(result.tracks.map((t) => t.id)).toEqual([id, id])
  expect(result.skipped).toBe(2)
})

it('keeps optional directory counts without fetching playlists or treating unknown sizes as zero', async () => {
  const get = responses(
    {
      total: 3,
      offset: 0,
      items: [
        { id: 'a', name: 'A', items: { total: 0 } },
        { id: 'b', name: 'B', tracks: { total: 5 } },
        { id: 'c', name: 'C', items: { total: -1 } },
      ],
    },
    { data: [{ id: 'p.x', attributes: { name: 'X' }, relationships: { tracks: { meta: { total: 4 } } } }] },
  )
  expect((await spotifyPlaylists('token')).map((l) => l.count)).toEqual([0, 5, undefined])
  expect((await applePlaylists('dev', 'user'))[0]?.count).toBe(4)
  expect(get).toHaveBeenCalledTimes(2)
})

it('rejects a partial Spotify playlist directory', async () => {
  responses({ total: 1, offset: 0, items: [null] })
  await expect(spotifyPlaylists('token')).rejects.toThrow('every playlist')
})
