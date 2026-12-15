import { afterEach, expect, it, vi } from 'vitest'
import { appleCandidates, createReadSession } from './readers'
import { appleCollection } from './releases'
import { parseTracks } from './import'

const source = parseTracks(
  JSON.stringify([
    {
      id: 'source',
      artist: 'Paper Cup;Guest',
      title: 'Dawn & Dusk',
      album: 'On Ice',
      albumArtist: 'Paper Cup',
      explicit: true,
      isrc: 'US-XYZ-25-00001',
    },
  ]),
)[0]!

function song(id: number, compilation = false, isrc = 'USXYZ2500001') {
  const album = { artistName: compilation ? 'Various Artists' : 'Paper Cup', isCompilation: compilation }
  return {
    id: String(id),
    type: 'songs',
    attributes: {
      name: source.title,
      artistName: 'Paper Cup',
      albumName: compilation ? 'Pop' : source.album,
      contentRating: 'explicit',
      playParams: { id: String(id) },
      isrc,
    },
    relationships: { albums: { data: [{ attributes: album }] } },
  }
}

function setup(...responses: unknown[]) {
  responses.unshift({ data: [{ id: 'ca' }] })
  const get = vi.fn(async (_url: URL, _options: RequestInit) => {
    const next = responses.shift()
    if (next === undefined) throw Error('Unexpected request')
    return next instanceof Response ? next : Response.json(next)
  })
  vi.stubGlobal('fetch', get)
  return get.mock.calls
}
afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps distinct releases even when the artist album is beyond the first hundred', async () => {
  const data = Array.from({ length: 138 }, (_, i) => song(i + 1, i !== 137))
  const calls = setup({ data })
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession())
  expect(result.market).toBe('ca')
  expect(result.incomplete).toBe(false)
  expect(result.tracks).toHaveLength(138)
  expect(result.tracks[137]).toMatchObject({ albumArtist: 'Paper Cup', compilation: false, library: false })
  expect(result.tracks[0]).toMatchObject({ albumArtist: 'Various Artists', compilation: true })
  expect(calls).toHaveLength(2)
  expect(calls[0]![1].headers).toMatchObject({ 'Music-User-Token': 'listener' })
  const [url, request] = calls[1]!
  expect(url.pathname).toBe('/v1/catalog/ca/songs')
  expect(url.searchParams.get('filter[isrc]')).toBe('USXYZ2500001')
  expect(url.searchParams.get('include')).toBe('albums')
  expect(request.method).toBe('GET')
  expect(request.headers).toEqual({ Authorization: 'Bearer developer' })
})

it('falls back to title and artist, retaining different codes and hydrating missing album credits', async () => {
  const original = song(2, false, 'USXYZ2500002')
  const alternate = { ...original, relationships: undefined }
  const calls = setup(
    { data: [song(1, true)] },
    { results: { songs: { data: [song(1, true), alternate], next: '/more' } } },
    { data: [original] },
  )
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession())
  expect(result.incomplete).toBe(false)
  expect(result.tracks.map((t) => t.id)).toEqual(['1', '2'])
  expect(result.tracks[1]).toMatchObject({ isrc: 'USXYZ2500002', albumArtist: 'Paper Cup' })
  expect(calls[2]![0].searchParams.get('term')).toBe('Paper Cup Dawn & Dusk')
  expect(calls[3]![0].searchParams.get('ids')).toBe('2')
  for (const [, options] of calls.slice(1))
    expect(options.headers).toEqual({ Authorization: 'Bearer developer' })
})

it('uses search alone without a valid ISRC and shares the storefront across lookups', async () => {
  const calls = setup({ results: {} }, { results: { songs: { data: [song(5)] } } })
  const session = createReadSession()
  const track = { ...source, isrc: '' }
  expect((await appleCandidates(track, 'developer', 'listener', session)).tracks).toEqual([])
  expect((await appleCandidates(track, 'developer', 'listener', session)).tracks).toHaveLength(1)
  expect(calls.map(([url]) => url.pathname)).toEqual([
    '/v1/me/storefront',
    '/v1/catalog/ca/search',
    '/v1/catalog/ca/search',
  ])
})

it('reports truncated or invalid code results without trusting mismatched IDs', async () => {
  setup({ data: [song(1), song(2, false, 'USXYZ2500002'), {}], next: '/more' })
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession())
  expect(result.incomplete).toBe(true)
  expect(result.tracks.map((t) => t.id)).toEqual(['1'])
})

it('marks missing album credits and rejects malformed searches', async () => {
  setup({ results: { songs: { data: [{ ...song(1), relationships: undefined }] } } }, { data: [] })
  const track = { ...source, isrc: '' }
  expect((await appleCandidates(track, 'developer', 'listener', createReadSession())).incomplete).toBe(true)
  setup({})
  await expect(appleCandidates(track, 'developer', 'listener', createReadSession())).rejects.toThrow(
    'incomplete',
  )
})

it('lets a failed storefront or a missing album resolve on retry in the same report', async () => {
  const session = createReadSession()
  vi.stubGlobal('fetch', async () => Response.json({ data: [] }))
  await expect(appleCandidates(source, 'developer', 'listener', session)).rejects.toThrow()
  const track = { ...source, isrc: '' }
  const found = { results: { songs: { data: [{ ...song(1), relationships: undefined }] } } }
  setup(found, { data: [] }, found, { data: [song(1)] })
  expect((await appleCandidates(track, 'developer', 'listener', session)).incomplete).toBe(true)
  expect((await appleCandidates(track, 'developer', 'listener', session)).incomplete).toBe(false)
})
it('retains code results for inspection if supplemental search fails', async () => {
  setup({ data: [song(1, true)] }, new Response(null, { status: 400 }))
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession())
  expect(result.incomplete).toBe(true)
  expect(result.tracks).toHaveLength(1)
})
it('blocks inconsistent search and album lookup metadata', async () => {
  setup(
    { data: [{ ...song(1), relationships: undefined }] },
    { results: {} },
    { data: [song(1, false, 'USXYZ2500002')] },
  )
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession())
  expect(result.incomplete).toBe(true)
  expect(result.tracks[0]?.isrc).toBe('USXYZ2500002')
})
it('checks every validated page of recording-code matches', async () => {
  const calls = setup(
    {
      data: [song(1, true)],
      next: '/v1/catalog/ca/songs?filter%5Bisrc%5D=USXYZ2500001&offset=1',
      meta: { total: 2 },
    },
    { data: [song(2)], meta: { total: 2 } },
  )
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession())
  expect(result.incomplete).toBe(false)
  expect(result.tracks.map((t) => t.id)).toEqual(['1', '2'])
  expect(calls).toHaveLength(3)
})

it('looks up alternate codes only after Apple confirms the original code, preserving each release once', async () => {
  const extra = 'USXYZ2500002'
  const calls = setup(
    { data: [song(1, true)] },
    { results: { songs: { data: [song(2, false, extra)] } } },
    { data: [song(2, false, extra)] },
  )
  const result = await appleCandidates(
    source,
    'developer',
    'listener',
    createReadSession(),
    true,
    async () => [extra],
  )
  expect(result.tracks.map((t) => t.id)).toEqual(['1', '2'])
  expect(result.incomplete).toBe(false)
  expect(calls[3]![0].searchParams.get('filter[isrc]')).toBe(extra)
  expect(calls[3]![1].headers).toEqual({ Authorization: 'Bearer developer' })
})

it('blocks preferences when two code lookups claim the same Apple ID', async () => {
  const extra = 'USXYZ2500002'
  setup({ data: [song(1)] }, { results: {} }, { data: [song(1, false, extra)] })
  const result = await appleCandidates(
    source,
    'developer',
    'listener',
    createReadSession(),
    true,
    async () => [extra],
  )
  expect(result.incomplete).toBe(true)
  expect(result.tracks).toHaveLength(1)
})
it('skips external evidence if only the text search returns a match', async () => {
  const related = vi.fn(async () => [])
  setup({ data: [] }, { results: { songs: { data: [song(1)] } } })
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession(), true, related)
  expect(related).not.toHaveBeenCalled()
  expect(result.tracks).toHaveLength(1)
})

it('compares hydration with alternate code claims even if search omitted the code', async () => {
  const extra = 'USXYZ2500002'
  const sparse = { ...song(2, false, ''), relationships: undefined }
  setup(
    { data: [song(1)] },
    { results: { songs: { data: [sparse] } } },
    { data: [song(2, false, extra)] },
    { data: [song(2)] },
  )
  const result = await appleCandidates(
    source,
    'developer',
    'listener',
    createReadSession(),
    true,
    async () => [extra],
  )
  expect(result.incomplete).toBe(true)
})

it('distinguishes missing album names in search from contradictory ones', async () => {
  const sparse = song(1)
  sparse.attributes.albumName = ''
  setup({ data: [song(1)] }, { results: { songs: { data: [sparse] } } })
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession(), true)
  expect(result.incomplete).toBe(false)
  expect(result.tracks[0]?.album).toBe(source.album)
})

it('hydrates an album title missed by the code lookup before choosing an edition', async () => {
  const sparse = song(2)
  sparse.attributes.albumName = ''
  const full = song(2)
  full.attributes.albumName = 'On Ice (Deluxe)'
  setup({ data: [song(1), sparse] }, { results: { songs: { data: [full] } } }, { data: [full] })
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession(), true)
  expect(result.incomplete).toBe(false)
  expect(result.tracks[1]?.album).toBe('On Ice (Deluxe)')
})

it('holds sparse editions if Apple cannot confirm an album title', async () => {
  const sparse = song(2)
  sparse.attributes.albumName = ''
  setup({ data: [song(1), sparse] }, { results: {} }, { data: [sparse] })
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession(), true)
  expect(result.incomplete).toBe(true)
})

it('distinguishes symbol-only credits from missing values', async () => {
  const disputed = song(1)
  disputed.attributes.artistName = '!!!'
  setup({ data: [song(1)] }, { results: { songs: { data: [disputed] } } })
  const result = await appleCandidates(source, 'developer', 'listener', createReadSession(), true)
  expect(result.incomplete).toBe(true)
})

it('rechecks only omitted saved catalog IDs and refuses stale recording codes', async () => {
  const collection = appleCollection(['1', '2', '2', 'i.local'].map((id) => ({ ...source, id })))
  const ids = collection.savedIds!.get('USXYZ2500001')
  expect([...ids!]).toEqual(['1', '2'])
  for (const changed of [false, true]) {
    const calls = setup(
      { data: [song(1)] },
      { data: [song(2, false, changed ? 'USXYZ2500002' : source.isrc)] },
    )
    const result = await appleCandidates(
      source,
      'developer',
      'listener',
      createReadSession(),
      false,
      undefined,
      ids,
    )
    expect(calls.at(-1)![0].searchParams.get('ids')).toBe('2')
    expect(result.incomplete).toBe(changed)
    expect(result.tracks.map((t) => t.id)).toEqual(changed ? ['1'] : ['1', '2'])
  }
})

it('hydrates an incomplete saved search result once before treating its missing code as a conflict', async () => {
  const sparse = { ...song(3, false, ''), relationships: undefined }
  const calls = setup({ data: [] }, { results: { songs: { data: [sparse] } } }, { data: [song(3)] })
  const result = await appleCandidates(
    source,
    'developer',
    'listener',
    createReadSession(),
    true,
    undefined,
    new Set(['3']),
  )
  expect(calls.at(-1)![0].searchParams.get('ids')).toBe('3')
  expect(result.incomplete).toBe(false)
  expect(result.tracks[0]?.isrc).toBe('USXYZ2500001')
})
