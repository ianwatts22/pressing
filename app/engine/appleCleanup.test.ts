import { afterEach, expect, it, vi } from 'vitest'
import { auditApple, compilationReview } from './appleCleanup'
import { cleanupReads } from './cleanupRun'
import { demo } from './sample'

const album = { ...demo().source[0]!, library: true, id: '102', albumArtist: 'T-Pain' }
const compilation = {
  ...album,
  id: '101',
  libraryId: 'i.a',
  album: 'Summer',
  compilation: true,
  albumArtist: 'Various Artists',
}
const list = {
  id: 'p.t',
  name: 'transfer',
  tracks: [compilation, album, compilation],
  skipped: 1,
  skippedPositions: [2],
}
afterEach(() => vi.unstubAllGlobals())

it('prioritizes a saved artist copy and preserves repeats and unreadable slots', () => {
  const [row] = compilationReview(
    [album, compilation],
    [list, { ...list, id: 'p.y', tracks: [{ ...compilation, id: 'i.a' }] }],
    'p.t',
    [{ ...album, id: '104', album: 'Another' }],
  )
  expect(row).toMatchObject({ status: 'saved', target: album, transfer: true })
  expect([...row!.refs.get('p.t')!]).toEqual([1, 4])
  expect([...row!.refs.get('p.y')!]).toEqual([1])
  expect(compilationReview([{ ...album, compilation: true }], [], 'p.t')).toEqual([])
})
it('holds conflicting codes, editions, ratings, runtimes and artist albums', () => {
  for (const patch of [
    { isrc: '' },
    { explicit: false },
    { seconds: album.seconds! + 3 },
    { title: album.title + ' (Remix)' },
    { albumArtist: '' },
    { available: false },
  ])
    expect(compilationReview([compilation], [], 'p.t', [{ ...album, ...patch }])[0]!.target).toBeNull()
  expect(
    compilationReview([compilation], [], 'p.t', [album, { ...album, id: '103', album: 'Another' }])[0]!
      .status,
  ).toBe('ambiguous')
})
it.each(['explicit', undefined])('isolates %s ratings in Apple catalog reads', async (contentRating) => {
  const a = {
    name: album.title,
    artistName: album.artist,
    durationInMillis: 227000,
    contentRating,
  }
  const song = {
    type: 'library-songs',
    id: 'i.a',
    attributes: { ...a, albumName: 'Summer', playParams: { id: 'i.a', catalogId: '101' } },
  }
  function catalog(t: typeof album) {
    return {
      type: 'songs',
      id: t.id,
      attributes: { ...a, albumName: t.album, playParams: { id: t.id }, isrc: t.isrc },
      relationships: {
        albums: { data: [{ attributes: { artistName: t.albumArtist, isCompilation: t.compilation } }] },
      },
    }
  }
  const calls = vi.fn(async (url: URL, options: RequestInit) => {
    if (url.pathname.endsWith('/playlists'))
      return Response.json({
        data: [
          {
            id: list.id,
            attributes: { name: list.name },
            relationships: { tracks: { meta: { total: 3 } } },
          },
        ],
      })
    if (url.pathname.endsWith('/storefront')) return Response.json({ data: [{ id: 'us' }] })
    if (url.pathname.includes('/catalog/')) {
      expect(new Headers(options.headers).has('Music-User-Token')).toBe(false)
      return Response.json({
        data: url.searchParams.has('ids') ? [catalog(compilation)] : [catalog(album)],
      })
    }
    return Response.json({
      data: url.pathname.endsWith('/tracks') ? [song, { type: 'music-videos' }] : [song],
    })
  })
  vi.stubGlobal('fetch', calls)
  const inspect = vi.fn()
  const report = await auditApple(
    'dev',
    'user',
    'Transfer',
    new AbortController().signal,
    10,
    undefined,
    inspect,
  )
  expect(inspect).not.toHaveBeenCalled()
  expect(report).toMatchObject({
    library: 1,
    countMismatches: 1,
    transferSize: 2,
    playlistSkips: 1,
    impact: null,
    transferEntries: 1,
    catalogMatches: contentRating ? 1 : 0,
    reviewCatalog: contentRating ? 0 : 1,
    transferredReviewCatalog: contentRating ? 0 : 1,
    details: [
      {
        fromId: '101',
        toId: contentRating ? '102' : null,
        reviewToId: contentRating ? null : '102',
        status: contentRating ? 'catalog' : 'unknownRating',
      },
    ],
  })
  expect(
    calls.mock.calls.every(
      ([url, options]) => url.hostname === 'api.music.apple.com' && (options.method ?? 'GET') === 'GET',
    ),
  ).toBe(true)
})

it('does not charge a playlist slot to every copy of a shared catalog ID', () => {
  const rows = compilationReview([compilation, { ...compilation, libraryId: 'i.b' }], [list], list.id)
  expect(rows.map((r) => r.transfer)).toEqual([true, false])
  expect(rows.every((r) => !r.target)).toBe(true)
})
it('holds unknown ratings and recognizes a primary artist with a feature', () => {
  expect(
    compilationReview([{ ...compilation, explicit: null }], [], list.id, [{ ...album, explicit: null }])[0]!
      .target,
  ).toBeNull()
  const artist = 'T-Pain feat. Guest'
  expect(
    compilationReview([{ ...compilation, artist }], [], list.id, [{ ...album, artist }])[0]!.status,
  ).toBe('catalog')
})
it('uses a unique catalog reference when a saved track has no library ID and never overrides conflicting IDs', () => {
  const bare = { ...compilation, libraryId: undefined }
  expect(compilationReview([bare], [list], list.id)[0]!.transfer).toBe(true)
  expect(compilationReview([{ ...compilation, libraryId: 'i.b' }], [list], list.id)[0]!.transfer).toBe(false)
  expect(compilationReview([bare, { ...bare }], [list], list.id).every((r) => !r.transfer)).toBe(true)
})

it('keeps library results when an optional alternate recording lookup fails', async () => {
  const attrs = { name: album.title, artistName: album.artist, albumName: 'Summer', durationInMillis: 227000 }
  const song = {
    type: 'library-songs',
    id: 'i.a',
    attributes: { ...attrs, playParams: { id: 'i.a', catalogId: '101' } },
  }
  const catalog = {
    type: 'songs',
    id: '101',
    attributes: { ...attrs, playParams: { id: '101' }, isrc: album.isrc },
    relationships: {
      albums: { data: [{ attributes: { artistName: 'Various Artists', isCompilation: true } }] },
    },
  }
  let tried = false
  vi.stubGlobal('fetch', async (url: URL) => {
    if (url.pathname.endsWith('/playlists')) return Response.json({ data: [] })
    if (url.pathname.endsWith('/storefront')) return Response.json({ data: [{ id: 'us' }] })
    if (url.pathname.endsWith('/search')) return Response.json({ results: {} })
    if (url.searchParams.get('filter[isrc]') === 'USXXX2600007') {
      tried = true
      return Response.json({ data: null })
    }
    return Response.json({ data: [url.pathname.includes('/catalog/') ? catalog : song] })
  })
  const report = await auditApple(
    'dev',
    'user',
    null,
    new AbortController().signal,
    10,
    async () => new Map([[album.isrc, ['USXXX2600007']]]),
  )
  expect(tried).toBe(true)
  expect(report).toMatchObject({
    library: 1,
    compilationEntries: 1,
    search: { incomplete: true, checked: 1, remaining: { noArtistReleaseFound: 1 } },
  })
})

it('reports every compilation gap and passes only strict choices through to batch inspection', async () => {
  function song(
    id: number,
    recording: number,
    albumName: string,
    albumArtist: string,
    contentRating = 'explicit',
  ) {
    return {
      type: 'songs',
      id: String(id),
      attributes: {
        name: 'Aurora ' + recording,
        artistName: recording === 2 ? 'Jade & Dawn' : 'Jade',
        albumName,
        contentRating,
        durationInMillis: 225000,
        isrc: 'ZZABC260000' + recording,
        playParams: { id: String(id) },
      },
      relationships: {
        albums: {
          data: [
            { attributes: { artistName: albumArtist, isCompilation: albumArtist === 'Various Artists' } },
          ],
        },
      },
    }
  }
  const originals = [1, 2, 3, 4, 5, 6].map((n) => song(100 + n, n, 'Festival', 'Various Artists'))
  const library = originals.map((t) => ({
    type: 'library-songs',
    id: 'i.' + t.id,
    attributes: { ...t.attributes, playParams: { id: 'i.' + t.id, catalogId: t.id } },
  }))
  const matches = [
    song(201, 1, 'Polar', 'Jade'),
    song(202, 2, 'Polar', 'Jade'),
    song(203, 3, 'Polar (Deluxe Edition)', 'Jade'),
    song(213, 3, 'Aurora 3 - Single', 'Jade'),
    song(204, 4, 'Polar', 'Jade', 'clean'),
    song(205, 5, 'Polar', 'River'),
    song(206, 6, 'Polar', 'Jade'),
    song(216, 6, 'Coast', 'Jade'),
  ]
  vi.stubGlobal('fetch', async (url: URL) => {
    if (url.pathname.endsWith('/playlists')) return Response.json({ data: [] })
    if (url.pathname.endsWith('/storefront')) return Response.json({ data: [{ id: 'us' }] })
    if (url.pathname.endsWith('/search')) return Response.json({ results: {} })
    if (url.searchParams.has('filter[isrc]')) return Response.json({ data: matches })
    if (url.searchParams.has('ids')) return Response.json({ data: originals })
    return Response.json({ data: library })
  })
  const inspect = vi.fn()
  const report = await auditApple('dev', 'user', null, new AbortController().signal, 0, undefined, inspect)
  expect(report).toMatchObject({
    compilationEntries: 6,
    catalogMatches: 1,
    suggestedReleases: 2,
    details: [],
  })
  expect(report.search.remaining).toEqual({ differentRating: 1, albumCreditUnverified: 1, ambiguous: 1 })
  expect(inspect).toHaveBeenCalledTimes(1)
  expect(inspect.mock.calls[0]![1]).toMatchObject([{ kind: 'catalog', target: { id: '201' } }])
})

it('lists playlists in directory order however the responses arrive, and rereads each for a cleanup', async () => {
  const attrs = { name: album.title, artistName: album.artist, albumName: 'Summer', durationInMillis: 227000 }
  const song = {
    type: 'library-songs',
    id: 'i.a',
    attributes: { ...attrs, playParams: { id: 'i.a', catalogId: '101' } },
  }
  const catalog = {
    type: 'songs',
    id: '101',
    attributes: { ...attrs, playParams: { id: '101' }, isrc: album.isrc },
    relationships: {
      albums: { data: [{ attributes: { artistName: 'Various Artists', isCompilation: true } }] },
    },
  }
  const ids = Array.from({ length: 9 }, (_, i) => 'p.' + i)
  const read: string[] = []
  let active = 0
  let peak = 0
  vi.stubGlobal('fetch', async (url: URL) => {
    const id = /playlists\/(p\.\d)\/tracks$/.exec(url.pathname)?.[1]
    if (id) {
      read.push(id)
      peak = Math.max(peak, ++active)
      await new Promise((resolve) => setTimeout(resolve, 9 - Number(id.slice(2))))
      active--
      return Response.json({ data: [song] })
    }
    if (url.pathname.endsWith('/playlists'))
      return Response.json({
        data: ids.map((key) => ({ id: key, type: 'library-playlists', attributes: { name: 'List ' + key } })),
      })
    if (url.pathname.endsWith('/storefront')) return Response.json({ data: [{ id: 'us' }] })
    if (url.pathname.endsWith('/search')) return Response.json({ results: {} })
    return Response.json({ data: [url.pathname.includes('/catalog/') ? catalog : song] })
  })
  const signal = new AbortController().signal
  const report = await auditApple('dev', 'user', null, signal, 10)
  expect(report.details[0]!.playlists.map((p) => p.name)).toEqual(ids.map((key) => 'List ' + key))
  const moved = await auditApple('dev', 'user', 'List p.4', signal, 10)
  expect(moved.details[0]!.playlists[0]!.name).toBe('List p.4')

  read.length = 0
  const items = [{ source: compilation, target: album }]
  const reads = cleanupReads('dev', 'user', signal, { name: '', affected: [], items })
  for (let n = 1; n <= 2; n++) {
    const inventory = await reads.inventory()
    expect([...inventory.rows.keys()]).toEqual(['', ...ids])
    expect([...inventory.rows.values()].every((rows) => rows.length === 1 && rows[0]!.track)).toBe(true)
    expect([...read].sort()).toEqual(Array(n).fill(ids).flat().sort())
  }
  expect(peak).toBe(4)
})
