import { expect, it, vi } from 'vitest'
import { demo } from './sample'
import { applyPair, coveredRepeats, pairDiff, planPair, verifiedCandidate, type Lists } from './pairSync'
import { recordingGaps } from './syncHealth'
const [a, b, c] = demo().source as [import('./types').Track, import('./types').Track, import('./types').Track]
const lists: Lists = { apple: [a, b], spotify: [c, a] }
it('recognizes one existing recording on two releases without treating another mix as covered', () => {
  const single = { ...a, id: 'single', album: 'Single' }
  expect(
    coveredRepeats(
      [
        a,
        single,
        { ...single, seconds: a.seconds! + 2 },
        { ...single, explicit: false },
        { ...single, title: 'Radio Edit' },
      ],
      [1],
    ),
  ).toEqual([2])
  expect(
    recordingGaps({
      running: false,
      enabled: true,
      pending: false,
      outcome: 'verified',
      coverage: { apple: 109, spotify: 106, matched: 106, repeats: [103], at: 1, planned: 0 },
    })?.missing,
  ).toBe(2)
})
it('appends only verified differences, preserves order, verifies both sides and converges', async () => {
  const lookup = vi.fn(async (_side: string, t: typeof a) => [t])
  const { additions } = await planPair(lists, lookup)
  expect(additions).toEqual({ apple: [c], spotify: [b] })
  const current = structuredClone(lists)
  const result = await applyPair(lists, additions, {
    read: async () => current,
    append: async (side, items) => {
      current[side].push(...items)
    },
  })
  expect(result).toEqual({ apple: [a, b, c], spotify: [c, a, b] })
  expect((await planPair(result, lookup)).additions).toEqual({ apple: [], spotify: [] })
  expect(lookup).toHaveBeenCalledTimes(2)
})
it('blocks duplicate codes, missing codes, same titles with different codes and conflicting editions', () => {
  const diff = pairDiff({ apple: [a, a, b, { ...c, isrc: '' }], spotify: [{ ...b, isrc: c.isrc }] })
  expect(diff.toSpotify.eligible).toEqual([a])
  expect(diff.toApple.eligible).toEqual([])
  for (const change of [
    { seconds: 1 },
    { explicit: false },
    { available: false },
    { title: 'other' },
    { version: 'live' },
    { artist: 'other' },
  ])
    expect(verifiedCandidate(a, [{ ...a, ...change }])).toBeUndefined()
  expect(verifiedCandidate(a, [a, a])).toBeUndefined()
})
it('aborts on drift or an unconfirmed first append before touching the second playlist', async () => {
  const append = vi.fn(async () => {})
  for (const read of [async () => ({ ...lists, apple: [a] }), async () => lists]) {
    await expect(applyPair(lists, { apple: [c], spotify: [b] }, { read, append })).rejects.toThrow()
  }
  expect(append).toHaveBeenCalledTimes(1)
})
it('checks the full rating set and album credits before accepting a non-explicit release', () => {
  const source = { ...b, explicit: null, albumArtist: b.artist }
  const safe = { ...b, albumArtist: b.artist }
  expect(verifiedCandidate(source, [safe])).toBe(safe)
  expect(verifiedCandidate(source, [safe, { ...safe, explicit: true }])).toBeUndefined()
  expect(verifiedCandidate(source, [{ ...safe, albumArtist: 'Someone else' }])).toBeUndefined()
})
it('continues after held tracks at the lookup boundary', async () => {
  const input = { apple: [a, b, c], spotify: [] }
  const first = await planPair(input, async () => [], 2)
  expect(first.backlog).toBe(1)
  expect(first.cursor).toBe(2)
  const second = await planPair(input, async (_, t) => [t], 2, first.cursor)
  expect(second.additions.spotify).toEqual([c])
  expect(second.cursor).toBe(0)
})
it('rechecks rating and credits before appending even if recording IDs still match', async () => {
  const append = vi.fn(async () => {})
  await expect(
    applyPair(
      lists,
      { apple: [c], spotify: [] },
      { read: async () => ({ ...lists, spotify: [{ ...c, explicit: true }, a] }), append },
    ),
  ).rejects.toThrow('Playlist changed')
  expect(append).not.toHaveBeenCalled()
})
it('retries only the read when a successful write is slow to appear', async () => {
  let reads = 0
  const append = vi.fn(async () => {})
  const after = { ...lists, apple: [a, b, c] }
  await expect(
    applyPair(
      lists,
      { apple: [c], spotify: [] },
      { read: async () => (++reads < 3 ? lists : after), append },
    ),
  ).resolves.toEqual(after)
  expect(append).toHaveBeenCalledTimes(1)
})
