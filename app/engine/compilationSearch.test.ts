import { expect, it, vi } from 'vitest'
import { alternateEditions, currentCredit } from './compilationSearch'
import { createReadSession, searchAppleReleases } from './readers'
import type { Track } from './types'

const source: Track = {
  id: '101',
  artist: 'Rivers',
  album: 'Chart Hits',
  albumArtist: 'Various Artists',
  title: 'Tides',
  isrc: 'USXXX2600001',
  seconds: 183,
  explicit: true,
  version: '',
  library: true,
  available: true,
  compilation: true,
  playlists: [],
  time: '',
  inPlaylist: false,
}
const album: Track = {
  ...source,
  id: '201',
  album: 'Pacific',
  albumArtist: 'Rivers',
  compilation: false,
  releaseSlot: '2026-01-01:1:1',
  library: false,
}
const bonus = { ...album, title: 'Tides [Bonus Track]', isrc: 'USXXX2600002' }
it('accepts a new artist credit for the same catalog item only with corroboration', () => {
  const saved = { ...album, library: true, artist: 'Young Rivers' }
  expect(currentCredit(saved, album)).toEqual({ ...saved, artist: 'Rivers' })
  for (const diff of [
    { id: '301' },
    { title: 'Tides (Live)' },
    { album: 'Pacific II' },
    { albumArtist: 'Guest' },
    { isrc: bonus.isrc },
    { seconds: 184 },
    { explicit: false },
    { compilation: true },
    { available: false },
  ])
    expect(currentCredit(saved, { ...album, ...diff })).toBe(saved)
})
it('separates close alternatives from independently linked codes and rejects conflicts', () => {
  const find = (items: Track[], linked = false) =>
    alternateEditions([source], items, new Map(linked ? [[source.isrc, [bonus.isrc]]] : []))(source)
  expect(find([bonus])).toMatchObject({ id: bonus.id, basis: 'code', saved: false })
  expect(find([{ ...bonus, seconds: 183.6 }])).toBeNull()
  expect(find([{ ...bonus, seconds: 183.6 }], true)).toMatchObject({ basis: 'linked' })
  expect(find([{ ...album, seconds: 185 }])).toMatchObject({ basis: 'timing' })
  expect(find([bonus, { ...bonus, id: '204', album: 'Other' }])).toBeNull()
  for (const diff of [
    { seconds: 187 },
    { available: false },
    { title: 'Tides (Remix)' },
    { artist: 'Guest' },
    { explicit: false },
    { compilation: true },
    { releaseSlot: '' },
  ])
    expect(find([{ ...bonus, ...diff }])).toBeNull()
})
it('groups search terms, rechecks album details and never sends library credentials', async () => {
  const session = createReadSession()
  session.storefront = Promise.resolve('ca')
  const entry = {
    type: 'songs',
    id: '201',
    attributes: {
      name: bonus.title,
      artistName: 'Rivers',
      durationInMillis: 183000,
      isrc: bonus.isrc,
      albumName: bonus.album,
      contentRating: 'explicit',
    },
  }
  const read = vi
    .spyOn(session.apple, 'request')
    .mockResolvedValueOnce({ results: { songs: { data: [entry, entry] } } })
    .mockResolvedValueOnce({
      data: [
        {
          ...entry,
          relationships: {
            albums: { data: [{ attributes: { artistName: 'Rivers', upc: '123456789012' } }] },
          },
        },
        { ...entry, id: '999' },
      ],
    })
  const result = await searchAppleReleases(
    [source, source],
    'dev',
    session,
    Date.now() + 10000,
    new AbortController().signal,
  )
  expect(result).toMatchObject({
    checked: 1,
    terms: 1,
    incomplete: false,
    tracks: [{ id: '201', barcode: '123456789012' }],
  })
  expect(read.mock.calls.map(([url]) => url.pathname)).toEqual([
    '/v1/catalog/ca/search',
    '/v1/catalog/ca/songs',
  ])
  for (const [, headers] of read.mock.calls) expect(new Headers(headers).has('Music-User-Token')).toBe(false)
})
it('reports partial results for timeouts, malformed results or missing hydrated IDs', async () => {
  const session = createReadSession()
  session.storefront = Promise.resolve('us')
  const read = vi.spyOn(session.apple, 'request').mockResolvedValueOnce({})
  const search = (deadline: number) =>
    searchAppleReleases([source], 'dev', session, deadline, new AbortController().signal)
  expect((await search(0)).incomplete).toBe(true)
  expect(read).not.toHaveBeenCalled()
  expect((await search(Date.now() + 1000)).incomplete).toBe(true)
  read
    .mockResolvedValueOnce({
      results: {
        songs: {
          data: [
            {
              type: 'songs',
              id: '201',
              attributes: { name: 'Tides', artistName: 'Rivers', durationInMillis: 183000 },
            },
          ],
        },
      },
    })
    .mockResolvedValueOnce({ data: [] })
  expect((await search(Date.now() + 1000)).incomplete).toBe(true)
})

it('hydrates earlier hits when a later search fails', async () => {
  const session = createReadSession()
  session.storefront = Promise.resolve('ca')
  const song = {
    type: 'songs',
    id: '201',
    attributes: { name: 'Tides', artistName: 'Rivers', durationInMillis: 183000 },
  }
  vi.spyOn(session.apple, 'request')
    .mockResolvedValueOnce({ results: { songs: { data: [song] } } })
    .mockRejectedValueOnce(new Error('partial'))
    .mockResolvedValueOnce({ data: [song] })
  expect(
    await searchAppleReleases(
      [source, { ...source, title: 'Other' }],
      'dev',
      session,
      Date.now() + 10000,
      new AbortController().signal,
    ),
  ).toMatchObject({ terms: 2, checked: 1, incomplete: true, tracks: [{ id: '201' }] })
})
