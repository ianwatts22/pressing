import { afterEach, expect, it, vi } from 'vitest'
import { applePlaylists, appleTracks, spotifyPlaylists, spotifyTracks } from './readers'

afterEach(() => vi.unstubAllGlobals())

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
  expect(progress.mock.calls).toEqual([[2], [6]])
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
  const { tracks, skipped } = await appleTracks('developer', 'user', 'p.id', progress)
  expect(skipped).toBe(1)
  expect(progress.mock.calls).toEqual([[2], [4]])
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

it('rejects an Apple page missing after a successful first read', async () => {
  const get = responses(
    { data: [entry], next: '/v1/me/library/songs?offset=1' },
    Response.json({ errors: [{ detail: 'private data' }] }, { status: 401 }),
  )
  await expect(appleTracks('developer', 'user', null, vi.fn())).rejects.toThrow(/^Reconnect Apple Music/)
  expect(get).toHaveBeenCalledTimes(2)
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
