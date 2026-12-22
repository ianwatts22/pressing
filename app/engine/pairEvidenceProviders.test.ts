import { afterEach, expect, it, vi } from 'vitest'
import { pairProviders } from './pairProviders'
import { createReadSession, spotifyTracks } from './readers'
import { governSearch } from './searchGate'
import { monitorSync } from './syncDiagnostics'
import { normalizeTrack } from './import'

const song = {
  id: 'A'.repeat(22),
  type: 'track',
  name: 'Orbit',
  duration_ms: 214000,
  artists: [{ name: 'Nora' }, { name: 'Mira' }],
  album: { name: 'Sky', album_type: 'album', artists: [{ name: 'Nora' }], release_date: '2026-03-02' },
  explicit: false,
  external_ids: { isrc: 'ZZTST2600001' },
  disc_number: 1,
  track_number: 2,
}
const spotify = normalizeTrack(song, 1, 'source')
const apple = { ...spotify, id: '1234', artist: 'Nora & Mira', explicit: null }
function start() {
  const signal = new AbortController().signal
  const diagnostics = monitorSync(signal)
  const provider = pairProviders(
    { spotify: 'B'.repeat(22), apple: 'p.sample', spotifyName: 'North', appleName: 'South' },
    { developer: 'fixture', user: 'fixture', token: 'fixture' },
    signal,
  )
  return { signal, provider, diagnostics }
}
afterEach(() => vi.unstubAllGlobals())

it('carries the release slot into Spotify playlist evidence without requesting album details', async () => {
  const { signal, diagnostics } = start()
  const request = vi.fn(async () =>
    Response.json({ items: [{ item: song }], total: 1, offset: 0, next: null }),
  )
  vi.stubGlobal('fetch', request)
  const tracks = await spotifyTracks('fixture', 'B'.repeat(22), () => {}, createReadSession(signal))
  expect(tracks.tracks[0]?.releaseSlot).toBe('2026-03-02/1/2')
  expect(diagnostics.requests).toEqual([{ provider: 'Spotify', endpoint: 'playlist', count: 1 }])
  expect(request).toHaveBeenCalledTimes(1)
})

it('matches a complete code lookup and withholds incomplete or conflicting evidence without extra searches', async () => {
  const conflict = { ...song, id: 'C'.repeat(22), explicit: true, is_playable: false }
  const input = { apple: [apple], spotify: [] }
  for (const [page, reason] of [
    [{ items: [song], total: 1, next: null }, null],
    [{ items: [song], next: 'next-page' }, 'No complete catalog result'],
    [{ items: [song], total: 2 }, 'No complete catalog result'],
    [{ items: [song, null] }, 'No complete catalog result'],
    [{ items: [song, { ...song, explicit: true }] }, 'No complete catalog result'],
    [{ items: [song, conflict] }, 'Rating conflict'],
  ] as const) {
    const { provider, diagnostics } = start()
    const request = vi.fn(async () => Response.json({ tracks: page }))
    vi.stubGlobal('fetch', request)
    const plan = await provider.plan(input)
    expect(plan.additions.spotify).toHaveLength(reason ? 0 : 1)
    expect(plan.holds).toEqual(reason ? [{ side: 'spotify', reason, count: 1 }] : [])
    expect(diagnostics.requests).toEqual([{ provider: 'Spotify', endpoint: 'search', count: 1 }])
    expect(request).toHaveBeenCalledTimes(1)
  }
})

it('only searches the title after a complete code miss, and still requires the recording code', async () => {
  const { provider } = start()
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ tracks: { items: [], total: 0, next: null } }))
    .mockResolvedValueOnce(
      Response.json({ tracks: { items: [{ ...song, external_ids: { isrc: 'ZZTST2600012' } }] } }),
    )
  vi.stubGlobal('fetch', request)
  const plan = await provider.plan({ apple: [apple], spotify: [] })
  expect(plan.additions.spotify).toHaveLength(0)
  expect(request).toHaveBeenCalledTimes(2)
})

it('reports write incidents without repeating any write or recording private payloads', async () => {
  for (const [status, reason] of [
    [200, null],
    [401, 'denied'],
    [403, 'denied'],
    [400, 'invalid'],
    [500, 'server'],
    [0, 'network'],
  ] as const) {
    const { provider, diagnostics } = start()
    const request = vi.fn(async () => {
      if (!status) throw Error('fixture secret')
      return Response.json({ private: 'fixture secret' }, { status })
    })
    vi.stubGlobal('fetch', request)
    const action = provider.append('apple', [apple])
    if (status === 200) await action
    else await expect(action).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(1)
    expect(diagnostics.requests).toEqual([{ provider: 'Apple Music', endpoint: 'append', count: 1 }])
    expect(diagnostics.incidents).toHaveLength(reason ? 1 : 0)
    if (reason)
      expect(diagnostics.incidents[0]).toMatchObject({ status: status || null, reason, retry: false })
    expect(JSON.stringify(diagnostics)).not.toContain('fixture')
  }
})

it('shares Spotify append cooldowns with search and distinguishes provider quota', async () => {
  for (const quota of [false, true]) {
    const { signal, provider, diagnostics } = start()
    const block = vi.fn(async () => {})
    governSearch(signal, { claim: async () => ({ ok: true }), block })
    const request = vi.fn(async () =>
      Response.json(
        { error: { reason: quota ? 'QUOTA_EXCEEDED' : 'TOO_MANY_REQUESTS' } },
        { status: 429, headers: { 'Retry-After': '12' } },
      ),
    )
    vi.stubGlobal('fetch', request)
    await expect(provider.append('spotify', [spotify])).rejects.toMatchObject({ status: 429 })
    expect(request).toHaveBeenCalledTimes(1)
    expect(block).toHaveBeenCalledWith(quota ? 60000 : 12000)
    expect(diagnostics.incidents[0]).toMatchObject({
      provider: 'Spotify',
      endpoint: 'append',
      status: 429,
      reason: quota ? 'quota' : 'rate_limit',
      retryAfterMs: 12000,
      retry: false,
    })
  }
})

it('validates a cached title hit under each source code even when the earlier lookup used a different code', async () => {
  const other = { ...apple, id: '1235', isrc: 'ZZTST2600002', explicit: false }
  const rated = { ...apple, explicit: false }
  for (const input of [
    [other, rated],
    [rated, other],
  ]) {
    const { provider } = start()
    const request = vi.fn(async (input: string | URL) => {
      const query = new URL(input).searchParams.get('q')!
      const items = query.startsWith('isrc:') ? [] : [{ ...song, explicit: undefined }]
      return Response.json({ tracks: { items, total: items.length, next: null } })
    })
    vi.stubGlobal('fetch', request)
    const plan = await provider.plan({ apple: input, spotify: [] })
    expect(plan.additions.spotify).toEqual([])
    expect(plan.held).toBe(2)
    expect(request).toHaveBeenCalledTimes(3)
  }
})

it('allows a corroborated record without album credits through both catalog readers', async () => {
  const source = { ...spotify, artist: 'Nora', explicit: true, albumArtist: 'Nora' }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        tracks: {
          items: [
            { ...song, artists: [{ name: 'Nora' }], album: { ...song.album, artists: [] }, explicit: true },
          ],
        },
      }),
    ),
  )
  expect(
    (await start().provider.plan({ apple: [{ ...source, id: '1234' }], spotify: [] })).additions.spotify,
  ).toHaveLength(1)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL | string) =>
      String(url).includes('/search')
        ? Response.json({ results: {} })
        : String(url).includes('storefront')
          ? Response.json({ data: [{ id: 'us' }] })
          : Response.json({
              data: [
                {
                  type: 'songs',
                  id: '1234',
                  attributes: {
                    name: 'Orbit',
                    artistName: 'Nora',
                    albumName: 'Sky',
                    durationInMillis: 214000,
                    isrc: 'ZZTST2600001',
                    contentRating: 'explicit',
                    playParams: { id: '1234' },
                  },
                },
              ],
            }),
    ),
  )
  expect((await start().provider.plan({ spotify: [source], apple: [] })).additions.apple).toHaveLength(1)
})
