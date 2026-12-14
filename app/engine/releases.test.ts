import { expect, it } from 'vitest'
import { demo } from './sample'
import { rankReleases, releaseKeys } from './releases'

const source = { ...demo().source[0]!, albumArtist: 'T-Pain' }
const original = { ...source, id: '123' }
const single = { ...original, id: '124', album: source.title + ' - Single' }
const hits = { ...original, id: '125', album: 'Hits', albumArtist: 'Various Artists', compilation: true }
const own = { library: new Set([single.id, hits.id]), playlist: new Set([hits.id]) }

it('promotes an artist album after 137 compilation results while retaining membership', () => {
  const ranked = rankReleases(
    source,
    [...Array.from({ length: 137 }, (_, i) => ({ ...hits, id: String(1000 + i) })), original, single, hits],
    own,
  )
  expect(ranked).toHaveLength(140)
  expect(ranked[0]).toMatchObject({ canChoose: true, track: { id: '123', library: false } })
  expect(ranked[1]).toMatchObject({ canChoose: true, track: { id: '124', library: true } })
  expect(ranked[2]).toMatchObject({ canChoose: false, track: { id: '125', library: true, inPlaylist: true } })
})
it('retains a cross-code bonus track for review without equating it with the single', () => {
  const bonus = { ...original, id: '909', title: original.title + ' (Bonus Track)', isrc: 'USABC2400002' }
  const ranked = rankReleases(source, [hits, bonus], own)
  expect(ranked[0]?.track.id).toBe('909')
  expect(ranked.every((r) => !r.canChoose)).toBe(true)
})
it('does not let missing evidence or version conflicts become persistent preferences', async () => {
  for (const delta of [
    { available: false },
    { seconds: null },
    { seconds: 300 },
    { explicit: null },
    { explicit: false },
    { isrc: '' },
    { albumArtist: '' },
    { artist: 'Other' },
    { artist: source.artist + ';Guest' },
    { version: 'Clean' },
    { album: 'Live' },
  ]) {
    const ranked = rankReleases(source, [{ ...original, ...delta }], own)
    expect((await releaseKeys('us', ranked, 'test'))?.choices.size ?? 0).toBe(0)
  }
})
it('ties preferences to a browser, Apple recording, storefront and current release identity', async () => {
  const keys = async (track = original, market = 'us', seed = 'device') =>
    (await releaseKeys(market, rankReleases(source, [track], own), seed))!
  const first = await keys()
  expect(first.key).toMatch(/^[a-f0-9]{64}$/)
  expect((await keys(original, 'ca')).key).not.toBe(first.key)
  expect((await keys(original, 'us', 'other')).key).not.toBe(first.key)
  const changed = await keys({ ...original, album: 'New edition' })
  expect(changed.key).toBe(first.key)
  expect(changed.choices.get(original.id)).not.toBe(first.choices.get(original.id))
  const moved = rankReleases({ ...source, id: 'new-source' }, [original], {
    ...own,
    library: new Set(['123']),
  })
  expect(await releaseKeys('us', moved, 'device')).toEqual(first)
})

it('can forget unavailable choices and isolates unrelated recordings sharing a bad code', async () => {
  const key = async (t: typeof original) => releaseKeys('us', rankReleases(t, [t], own), 'device')
  const first = await key(original)
  const absent = await key({ ...original, available: false })
  expect(absent?.key).toBe(first?.key)
  expect(absent?.choices.size).toBe(0)
  expect((await key({ ...original, title: 'Unrelated' }))?.key).not.toBe(first?.key)
})
it('orders unrated originals ahead of a saved wrong-code edition without remembering either', () => {
  const unrated = { ...original, explicit: null }
  const other = { ...single, isrc: 'USABC2200001', explicit: null }
  const ranked = rankReleases(source, [other, unrated], own)
  expect(ranked[0]?.track.id).toBe(original.id)
  expect(ranked.every((r) => !r.canChoose)).toBe(true)
})
