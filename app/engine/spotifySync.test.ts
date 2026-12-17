import { matchNewTracks } from './sync'
import { governSearch } from './searchGate'
import { afterEach, expect, it, vi } from 'vitest'
import { parseTracks } from './import'
import { appendPlaylistSync, byBarcode, spotifySnapshot, spotifyMatches } from './spotifySync'

const playlist = { name: ' Evening ', id: 'p', public: false, collaborative: false, owner: { id: 'me' } }
const empty = { name: 'evening', id: null, ownerId: 'me', tracks: [], skipped: 0 }
const existing = { ...empty, id: 'p' }
const signal = () => new AbortController().signal

function raw(i: number) {
  return {
    id: 't' + i,
    type: 'track',
    name: 'Song ' + i,
    artists: [{ name: 'Artist' }],
    album: { name: 'Album', artists: [{ name: 'Artist' }], album_type: 'album' },
    duration_ms: 184000,
    explicit: true,
    external_ids: { isrc: 'USAAA' + String(i).padStart(7, '0') },
  }
}
function song(i: number) {
  return parseTracks(JSON.stringify([raw(i)]))[0]!
}
const page = (items: unknown[]) => ({ items, total: items.length, next: null, offset: 0 })
const me = { id: 'me' }
const listed = page([playlist])
const row = (i: number) => ({ item: raw(i) })

function mock(...responses: unknown[]) {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k),
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  })
  const calls: { path: string; params: URLSearchParams; method: string; body: unknown }[] = []
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit) => {
    const url = new URL(input)
    expect(url.origin).toBe('https://api.spotify.com')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer fixture' })
    calls.push({
      path: url.pathname,
      params: url.searchParams,
      method: init.method!,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    })
    if (!responses.length) throw Error('Unexpected request')
    const response = responses.shift()
    if (response instanceof Error) throw response
    return response instanceof Response ? response : Response.json(response)
  })
  return { calls, posts: () => calls.filter((c) => c.method === 'POST') }
}

afterEach(() => vi.unstubAllGlobals())

it('checks every playlist page and reads only the owned private playlist, preserving repeated tracks and reporting skips', async () => {
  const { calls } = mock(
    me,
    { offset: 0, total: 2, items: [{ id: 'other', name: 'Evenings' }], next: 'next' },
    { offset: 1, total: 2, items: [playlist], next: null },
    page([row(1), { item: null }, row(1)]),
  )
  const result = await spotifySnapshot('fixture', signal(), 'evening')
  expect(result).toMatchObject({ id: 'p', ownerId: 'me', skipped: 1 })
  expect(result.tracks.map((t) => t.id)).toEqual(['t1', 't1'])
  expect(calls[2]!.params.get('offset')).toBe('1')
  expect(calls[3]!.path).toBe('/v1/playlists/p/items')
})

it.each([
  page([{ ...playlist, public: true }]),
  page([{ ...playlist, public: null }]),
  page([{ ...playlist, collaborative: true }]),
  page([{ ...playlist, owner: { id: 'other' } }]),
  page([playlist, { ...playlist, id: 'other', name: 'evening' }]),
  page([null]),
  { ...listed, total: 2 },
  new Response(null, { status: 403 }),
])('never creates a second playlist when ownership or coverage is uncertain %#', async (response) => {
  const { posts } = mock(me, response)
  await expect(appendPlaylistSync('fixture', empty, [song(1)], signal())).rejects.toThrow()
  expect(posts()).toHaveLength(0)
})

it('budgets every 429 retry and stops at a verified album match', async () => {
  const { calls } = mock(
    new Response(null, { status: 429, headers: { 'Retry-After': '0' } }),
    {
      tracks: { items: [raw(1), null, { ...raw(2), is_playable: false }] },
    },
    { tracks: { items: [] } },
  )
  const attempt = signal()
  const claim = vi.fn(async () => ({ ok: true as const }))
  governSearch(attempt, { claim, block: async () => {} })
  const result = await spotifyMatches('fixture', song(1), attempt)
  expect(claim).toHaveBeenCalledTimes(2)
  expect(result).toEqual([{ ...song(1), isSingle: false }])
  expect(calls.map((c) => c.params.get('q'))).toEqual(['isrc:USAAA0000001', 'isrc:USAAA0000001'])
  expect(calls[0]!.params.get('limit')).toBe('10')
})

it('searches again for a compilation and merges results by Spotify ID', async () => {
  const compilation = { ...raw(1), album: { name: 'Party', album_type: 'compilation' } }
  const { calls } = mock({ tracks: { items: [compilation] } }, { tracks: { items: [compilation, raw(2)] } })
  const result = await spotifyMatches('fixture', song(1), signal())
  expect(result.map((t) => t.id)).toEqual(['t1', 't2'])
  expect(calls[1]!.params.get('q')).toBe('track:song 1 artist:artist')
})

it('bounds long searches without a recording code', async () => {
  const { calls } = mock({ tracks: { items: [] } })
  await spotifyMatches(
    'fixture',
    { ...song(1), title: 'x'.repeat(300), artist: 'y'.repeat(300), isrc: '' },
    signal(),
  )
  expect(calls).toHaveLength(1)
  expect(calls[0]!.params.get('q')!.length).toBeLessThanOrEqual(250)
})

it('creates only private playlist and checks each batch in order before proceeding', async () => {
  const songs = Array.from({ length: 101 }, (_, i) => song(i))
  const rows = songs.map((_, i) => row(i))
  const { posts, calls } = mock(
    me,
    page([]),
    { id: 'p' },
    me,
    listed,
    page([]),
    {},
    me,
    listed,
    page(rows.slice(0, 100)),
    {},
    me,
    listed,
    {
      items: rows.slice(0, 50),
      offset: 0,
      total: 101,
      next: 'https://api.spotify.com/v1/playlists/p/items?offset=50&limit=50',
    },
    {
      items: rows.slice(50, 100),
      offset: 50,
      total: 101,
      next: 'https://api.spotify.com/v1/playlists/p/items?offset=100&limit=50',
    },
    { items: rows.slice(100), offset: 100, total: 101, next: null },
  )
  await expect(appendPlaylistSync('fixture', empty, songs, signal())).resolves.toBe('p')
  expect(posts().map((p) => p.path)).toEqual([
    '/v1/me/playlists',
    '/v1/playlists/p/items',
    '/v1/playlists/p/items',
  ])
  expect(posts().map((p) => p.body)).toEqual([
    { name: 'evening', public: false, collaborative: false },
    { uris: songs.slice(0, 100).map((s) => 'spotify:track:' + s.id) },
    { uris: ['spotify:track:t100'] },
  ])
  expect(calls.every((c) => c.method === 'GET' || c.method === 'POST')).toBe(true)
})

it('blocks stale playlist order, changed owner and unreadable tracks before writing', async () => {
  const { posts } = mock(
    me,
    listed,
    page([row(2), row(1)]),
    { id: 'changed' },
    page([]),
    me,
    listed,
    page([{ item: null }]),
  )
  await expect(
    appendPlaylistSync('fixture', { ...existing, tracks: [song(1), song(2)] }, [song(3)], signal()),
  ).rejects.toThrow(/changed/)
  await expect(appendPlaylistSync('fixture', empty, [song(3)], signal())).rejects.toThrow(/changed/)
  await expect(appendPlaylistSync('fixture', existing, [song(3)], signal())).rejects.toThrow(/changed/)
  expect(posts()).toHaveLength(0)
})

it('blocks duplicate ISRCs, IDs, and empty creation before writes', async () => {
  const { calls } = mock()
  await expect(
    appendPlaylistSync(
      'fixture',
      { ...existing, tracks: [song(1)] },
      [{ ...song(1), id: 'other' }],
      signal(),
    ),
  ).rejects.toThrow(/Duplicate/)
  await expect(appendPlaylistSync('fixture', existing, [song(1), song(1)], signal())).rejects.toThrow(
    /Duplicate/,
  )
  await expect(appendPlaylistSync('fixture', empty, [], signal())).rejects.toThrow(/No confirmed/)
  expect(calls).toHaveLength(0)
})

it.each([
  new TypeError('Network failed'),
  new Response(null, { status: 429 }),
  new Response(null, { status: 500 }),
])('never retries an ambiguous or limited POST %#', async (response) => {
  const { posts } = mock(me, listed, page([]), response)
  await expect(appendPlaylistSync('fixture', existing, [song(2)], signal())).rejects.toThrow(/refresh/i)
  expect(posts()).toHaveLength(1)
})

it('stops on a failed readback instead of replaying the batch', async () => {
  const { posts } = mock(me, listed, page([row(1)]), {}, me, listed, page([row(2), row(1)]))
  await expect(
    appendPlaylistSync('fixture', { ...existing, tracks: [song(1)] }, [song(2)], signal()),
  ).rejects.toThrow(/changed/)
  expect(posts()).toHaveLength(1)
})

it('serializes simultaneous syncs and rejects a second stale plan before appending', async () => {
  const { posts } = mock(me, listed, page([]), {}, me, listed, page([row(1)]), me, listed, page([row(1)]))
  const attempts = await Promise.allSettled([
    appendPlaylistSync('fixture', existing, [song(1)], signal()),
    appendPlaylistSync('fixture', existing, [song(1)], signal()),
  ])
  expect(attempts.map((result) => result.status)).toEqual(['fulfilled', 'rejected'])
  expect(posts()).toHaveLength(1)
})

it('tries title and artist when a recording code only returns a single', async () => {
  const single = { ...raw(1), album: { name: 'Lead Release', album_type: 'single' } }
  const { calls } = mock({ tracks: { items: [single] } }, { tracks: { items: [raw(2)] } })
  await spotifyMatches('fixture', song(1), signal())
  expect(calls).toHaveLength(2)
})

it('stops if playlist creation cannot be verified as owned and private', async () => {
  const { posts } = mock(me, page([]), { id: 'p' }, me, page([{ ...playlist, public: true }]), {
    ...playlist,
    public: true,
  })
  await expect(appendPlaylistSync('fixture', empty, [song(1)], signal())).rejects.toThrow(/private/)
  expect(posts()).toHaveLength(1)
})

it('holds a new attempt after a timed-out create until readback confirms it', async () => {
  const { posts } = mock(me, page([]), new TypeError('timeout'), me, page([]))
  await expect(appendPlaylistSync('fixture', empty, [song(1)], signal())).rejects.toThrow(/Refresh/)
  await expect(appendPlaylistSync('fixture', empty, [song(1)], signal())).rejects.toThrow(/unconfirmed/)
  expect(posts()).toHaveLength(1)
})

it('handles a blank unrelated name without weakening ownership checks on the matching playlist', async () => {
  mock(me, page([{ name: ' ', id: 'unrelated', owner: null }, playlist]), page([]))
  expect((await spotifySnapshot('fixture', signal(), 'evening')).id).toBe('p')
})

it('accepts repeated IDs only after two identical full directory reads', async () => {
  const list = page([playlist, playlist])
  mock(me, list, list, page([]))
  expect((await spotifySnapshot('fixture', signal(), 'evening')).id).toBe('p')
  mock(me, list, listed)
  await expect(spotifySnapshot('fixture', signal(), 'evening')).rejects.toThrow(/changed/)
  mock(me, page([playlist, { ...playlist, public: true }]))
  await expect(spotifySnapshot('fixture', signal(), 'evening')).rejects.toThrow(/Inconsistent/)
})

it('checks private ownership from the exact playlist when the list omits a field', async () => {
  mock(me, page([{ ...playlist, public: null }]), playlist, page([]))
  expect((await spotifySnapshot('fixture', signal(), 'evening')).id).toBe('p')
  mock(me, page([{ ...playlist, public: null }]), { ...playlist, public: true })
  await expect(spotifySnapshot('fixture', signal(), 'evening')).rejects.toThrow(/private/)
})
it('preserves same-code explicit conflict evidence even if not playable', async () => {
  mock({
    tracks: {
      items: [
        { ...raw(1), explicit: false },
        { ...raw(1), id: 'restricted', is_playable: false },
      ],
    },
  })
  const matches = await spotifyMatches('fixture', { ...song(1), explicit: null }, signal())
  expect(matches).toHaveLength(2)
  expect(matches[1]).toMatchObject({ explicit: true, available: false })
})

it.each([
  [{ public: true }, { public: true }, 'as public'],
  [{ collaborative: true }, { collaborative: true }, 'as collaborative'],
  [{ public: true }, { public: false }, 'conflicting'],
  [{ public: null }, { public: true }, 'conflicting'],
])(
  'checks playlist detail and stops on unsafe or conflicting visibility %#',
  async (listing, detail, message) => {
    const { posts, calls } = mock(me, page([{ ...playlist, ...listing }]), {
      ...playlist,
      ...detail,
    })
    await expect(appendPlaylistSync('fixture', existing, [song(1)], signal())).rejects.toThrow(message)
    expect(calls[2]?.path).toBe('/v1/playlists/p')
    expect(posts()).toHaveLength(0)
  },
)

const publicId = 'abcdefghijABCDEFGHIJ12'
const target = { ...playlist, id: publicId, public: true, images: [], description: '' }
it.each([
  { public: false },
  { public: null },
  { collaborative: true },
  { id: 'different' },
  { name: 'Other' },
  { owner: { id: 'another' } },
])('rejects unexpected public playlist details before writing %#', async (change) => {
  const { calls } = mock(me, { ...target, ...change })
  await expect(
    appendPlaylistSync('fixture', { ...existing, publicId, id: publicId }, [song(1)], signal()),
  ).rejects.toThrow()
  expect(calls.every((c) => c.method === 'GET')).toBe(true)
  expect(calls[1]?.path).toBe('/v1/playlists/' + publicId)
})
it('never creates a playlist from a missing public destination', async () => {
  const { calls } = mock()
  await expect(appendPlaylistSync('fixture', { ...empty, publicId }, [song(1)], signal())).rejects.toThrow()
  expect(calls).toEqual([])
})
it('refuses changed descriptions before metadata and song writes', async () => {
  const { calls } = mock(me, target, page([]), { ...target, description: 'edited elsewhere' })
  await expect(
    appendPlaylistSync(
      'fixture',
      { ...existing, publicId, id: publicId, description: '' },
      [song(1)],
      signal(),
      { description: 'New' },
    ),
  ).rejects.toThrow(/changed/)
  expect(calls.every((c) => c.method === 'GET')).toBe(true)
})
it('stops when Spotify throttles metadata updates without replaying a write', async () => {
  const { calls } = mock(me, target, page([]), target, new Response(null, { status: 429 }))
  await expect(
    appendPlaylistSync(
      'fixture',
      { ...existing, publicId, id: publicId, description: '' },
      [song(1)],
      signal(),
      { description: 'New' },
    ),
  ).rejects.toThrow(/confirm/)
  expect(calls.filter((c) => c.method !== 'GET').map((c) => c.method)).toEqual(['PUT'])
})

it('validates both edits before publishing either field', async () => {
  const { calls } = mock(me, target, page([]), { ...target, images: [{ url: 'changed' }] })
  await expect(
    appendPlaylistSync(
      'fixture',
      { ...existing, publicId, id: publicId, description: '', image: '' },
      [song(1)],
      signal(),
      { description: 'New', jpeg: '/9j/' },
    ),
  ).rejects.toThrow(/cover changed/)
  expect(calls.every((c) => c.method === 'GET')).toBe(true)
})

it('rechecks the exact old snapshot after a successful append without resending tracks', async () => {
  const { posts } = mock(me, target, page([]), {}, me, target, page([]), me, target, page([row(1)]))
  await expect(
    appendPlaylistSync('fixture', { ...existing, publicId, id: publicId }, [song(1)], signal()),
  ).resolves.toBe(publicId)
  expect(posts()).toHaveLength(1)
})

it.each(['null', ' NULL ', 'undefined'])(
  'rejects placeholder descriptions before publishing %s',
  async (description) => {
    const { calls } = mock(me, target, page([]))
    await expect(
      appendPlaylistSync('fixture', { ...existing, publicId, id: publicId, description: '' }, [], signal(), {
        description,
      }),
    ).rejects.toThrow(/description/)
    expect(calls.every((c) => c.method === 'GET')).toBe(true)
  },
)

it('cannot spend a title fallback after exhausting the budget', async () => {
  const attempt = signal()
  const { calls } = mock({ tracks: { items: [] } })
  let permits = 1
  governSearch(attempt, {
    claim: async () => (permits-- ? { ok: true } : { ok: false, reason: 'budget', waitMs: 2000 }),
    block: async () => {},
  })
  await expect(spotifyMatches('fixture', song(1), attempt)).rejects.toMatchObject({ reason: 'budget' })
  expect(calls).toHaveLength(1)
})
it('never issues a GET when coordination fails', async () => {
  const attempt = signal()
  const { calls } = mock()
  governSearch(attempt, {
    claim: async () => {
      throw new TypeError('offline')
    },
    block: async () => {},
  })
  await expect(spotifyMatches('fixture', song(1), attempt)).rejects.toThrow()
  expect(calls).toHaveLength(0)
})

it('shares a Spotify profile throttle with the search gate without using a search', async () => {
  const { calls } = mock(new Response(null, { status: 429, headers: { 'Retry-After': '95' } }))
  const attempt = signal()
  const block = vi.fn(async (_ms: number) => {})
  const claim = vi.fn(async () => ({ ok: true as const }))
  governSearch(attempt, { block, claim })
  await expect(spotifySnapshot('fixture', attempt, 'evening')).rejects.toThrow()
  expect(calls.map((c) => c.path)).toEqual(['/v1/me'])
  expect(block).toHaveBeenCalledWith(95000)
  expect(claim).not.toHaveBeenCalled()
})

it('uses one request for repeated recording codes but rechecks the edition on every row and run', async () => {
  const result = { tracks: { items: [{ ...raw(1), explicit: false }] } }
  const { calls } = mock(result, result)
  const songs = [
    { ...song(1), id: 'single', explicit: null, album: 'Other' },
    { ...song(1), id: 'album', explicit: null },
  ]
  const run = () => matchNewTracks(songs, existing, 'fixture', signal())
  expect((await run()).map((c) => c.status)).toEqual(['review', 'add'])
  expect(calls).toHaveLength(1)
  await run()
  expect(calls).toHaveLength(2)
})
it('reuses empty searches only within the same run and keeps distinct fallback queries', async () => {
  const miss = { tracks: { items: [] } }
  const { calls } = mock(miss, miss, miss)
  const rows = await matchNewTracks(
    [song(1), song(1), { ...song(1), title: 'Other' }],
    existing,
    'fixture',
    signal(),
  )
  expect(rows.map((c) => c.status)).toEqual(['review', 'review', 'review'])
  expect(calls.map((c) => c.params.get('q'))).toEqual([
    'isrc:USAAA0000001',
    'track:song 1 artist:artist',
    'track:other artist:artist',
  ])
})

it('shares a rejected write cooldown without attempting another append', async () => {
  const { posts } = mock(
    me,
    listed,
    page([]),
    new Response(null, { status: 429, headers: { 'Retry-After': '72' } }),
  )
  const attempt = signal()
  const block = vi.fn(async (_ms: number) => {})
  governSearch(attempt, { claim: async () => ({ ok: true }), block })
  await expect(appendPlaylistSync('fixture', existing, [song(2)], attempt)).rejects.toThrow(/limited writes/)
  expect(posts()).toHaveLength(1)
  expect(block).toHaveBeenCalledWith(72000)
})

it.each(['0', '90'])(
  'keeps the Spotify failure when sharing a %s second pause is unnecessary or fails',
  async (value) => {
    const { posts } = mock(
      me,
      listed,
      page([]),
      new Response(null, { status: 429, headers: { 'Retry-After': value } }),
    )
    const attempt = signal()
    const block = vi.fn(async () => {
      throw Error('offline')
    })
    governSearch(attempt, { claim: async () => ({ ok: true }), block })
    await expect(appendPlaylistSync('fixture', existing, [song(2)], attempt)).rejects.toThrow(
      /limited writes/,
    )
    expect(posts()).toHaveLength(1)
    expect(block).toHaveBeenCalledTimes(value === '0' ? 0 : 1)
  },
)

it('uses one title fallback for a recording lookup miss but never accepts another code', async () => {
  const { calls } = mock({ tracks: { items: [] } }, { tracks: { items: [raw(2), raw(1)] } })
  const cache = new Map()
  for (let i = 0; i < 2; i++) {
    const results = await spotifyMatches('fixture', song(1), signal(), false, cache, true)
    expect(results.map((t) => t.id)).toEqual(['t1'])
  }
  expect(calls.map((c) => c.params.get('q'))).toEqual(['isrc:USAAA0000001', 'track:song 1 artist:artist'])
})

it('holds duplicate barcode slots when partial release dates cannot distinguish editions', async () => {
  const barcode = '036000291452'
  const source = { ...song(1), barcode, barcodeSlot: '1/2' }
  const ids = ['a'.repeat(22), 'b'.repeat(22)]
  mock(
    { albums: page(ids.map((id) => ({ id }))) },
    ...ids.flatMap((id, i) => {
      const item = {
        ...raw(1),
        id: id.toUpperCase(),
        album: { ...raw(1).album, id, release_date: i ? '2020' : '2024' },
        disc_number: 1,
        track_number: 2,
      }
      return [{ id, external_ids: { upc: barcode }, tracks: page([item]) }, item]
    }),
  )
  expect(await byBarcode('fixture', source, signal(), new Map())).toEqual({ status: 'ambiguous editions' })
})

it('holds a rating conflict on both the first search and a cached barcode review', async () => {
  const source = song(1)
  const rows = [
    { ...raw(1), id: 'a'.repeat(22) },
    { ...raw(1), id: 'b'.repeat(22), explicit: false, is_playable: false },
  ]
  const { calls } = mock({ tracks: page(rows) })
  const options = { reviewSearches: new Map(), alternateCodes: async () => [] }
  for (let i = 0; i < 2; i++) {
    const changes = await matchNewTracks([source], existing, 'fixture', signal(), undefined, undefined, options)
    expect(changes).toMatchObject([{ status: 'review', reason: 'Rating conflict' }])
  }
  expect(calls).toHaveLength(1)
})

it('checks the original EP when only a compilation has the named remix and filters unrelated codes', async () => {
  const src = { ...song(1), title: 'Song (Sky Remix)', album: 'Song - EP', artist: 'Lead & Rose' }
  const { calls } = mock({ tracks: page([raw(1)]) }, { tracks: page([raw(2)]) })
  const options = { codes: [], found: 0, aligned: 0 }
  const tracks = await spotifyMatches('fixture', src, signal(), false, new Map(), true, options)
  expect(calls.map((c) => c.params.get('q'))).toEqual([
    'isrc:' + src.isrc,
    'track:song sky remix artist:lead album:song',
  ])
  expect(tracks.map((t) => t.id)).toEqual(['t1'])
})

it('holds an existing edition with a plain feature suffix or ligature in barcode review', async () => {
  const source = { ...song(1), title: 'Mon cœur' }
  const other = { ...song(2), title: 'Mon coeur ft. Rose', artist: 'Artist;Rose' }
  const changes = await matchNewTracks(
    [source],
    { ...existing, tracks: [other] },
    'fixture',
    signal(),
    undefined,
    undefined,
    {
      reviewSearches: new Map(),
      alternateCodes: async () => [],
    },
  )
  expect(changes).toMatchObject([{ status: 'review', reason: 'Possible existing edition' }])
})

it('skips an oversized supplemental EP search after the recording lookup succeeds', async () => {
  const src = { ...song(1), title: 'X'.repeat(140) + ' Remix', album: 'A'.repeat(68) + ' - EP', artist: 'R'.repeat(68) }
  const { calls } = mock({ tracks: page([raw(1)]) })
  const options = { codes: [], found: 0, aligned: 0 }
  await spotifyMatches('fixture', src, signal(), false, new Map(), true, options)
  expect(calls).toHaveLength(1)
})
