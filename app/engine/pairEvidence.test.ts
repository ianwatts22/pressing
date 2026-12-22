import { afterEach, expect, it, vi } from 'vitest'
import { trials } from '../decisions/trials'
import { demo } from './sample'
import {
  applyPair,
  pairCoverage,
  pairDiff,
  planPair,
  summarizePairHolds,
  verifiedCandidate,
  type Lists,
} from './pairSync'
import { SearchPaused } from './searchGate'
import type { Track } from './types'

function track(n: number, fields: Partial<Track> = {}): Track {
  return {
    ...demo().source[1]!,
    title: 'Song ' + n,
    artist: 'Nova',
    album: 'Signal',
    albumArtist: 'Nova',
    seconds: 210,
    isSingle: false,
    id: 'a' + n,
    isrc: 'ZZABC' + String(n).padStart(7, '0'),
    ...fields,
  }
}
afterEach(() => vi.restoreAllMocks())

it('matches the synthetic Dial credit suite in either order, holding conflicting ratings', () => {
  for (const trial of trials) {
    const source = track(0, { ...trial.source, isSingle: undefined })
    const candidates = trial.candidates.map((t) => track(0, { ...t, isSingle: undefined }))
    const expected = trial.topic === 'Rating' ? null : trial.expected
    for (const picks of [candidates, [...candidates].reverse()]) {
      expect.soft(verifiedCandidate(source, picks)?.id ?? null, trial.note).toBe(expected)
    }
  }
})

it('recognizes a named remixer on both platforms with a missing Apple rating', () => {
  const apple = track(1, { title: 'Orbit (Mira Remix)', explicit: null })
  const spotify = track(1, { title: 'Orbit - Mira Remix', artist: 'Nova;Mira', id: 's' })
  for (const [source, destination] of [
    [apple, spotify],
    [spotify, apple],
  ] as const) {
    const bad = { ...destination, id: 'bad', title: 'Orbit (Mira Dub)' }
    expect(verifiedCandidate(source, [bad, destination])).toBe(destination)
    for (const diff of [
      { artist: 'Mira;Nova' },
      { artist: 'Nova;Other' },
      { version: 'Edit' },
      { albumArtist: 'Other' },
      { albumArtist: '' },
      { seconds: 211.1 },
      { album: 'Signal (Live)' },
      { explicit: true },
      { isrc: '' },
      { title: 'Orbit (Mira Remix) [Mixed]' },
    ]) {
      expect
        .soft(verifiedCandidate(source, [{ ...destination, ...diff }]), JSON.stringify(diff))
        .toBeUndefined()
    }
    expect(
      verifiedCandidate(source, [destination, { ...bad, explicit: true, available: false }]),
    ).toBeUndefined()
  }
  expect(apple.explicit).toBeNull()
})

it('requires release evidence for an unrated source and checks original mix aliases before searching', async () => {
  const source = track(1, { title: 'Signal (Original Mix)', explicit: null })
  const counterpart = track(1, { title: 'Signal', id: 's' })
  expect(verifiedCandidate(source, [counterpart])).toBe(counterpart)
  expect(verifiedCandidate({ ...source, albumArtist: '' }, [counterpart])).toBeUndefined()
  expect(verifiedCandidate({ ...source, albumArtist: 'Another owner' }, [counterpart])).toBeUndefined()
  const lookup = vi.fn(async () => [counterpart])
  const plan = await planPair({ apple: [source], spotify: [track(2, { title: 'Signal' })] }, lookup)
  expect(lookup).not.toHaveBeenCalled()
  expect(plan.reasons).toEqual({ 'Similar title already present': 2 })
})

it('never bypasses the lookup limit with invalid cursor arguments', async () => {
  const lookup = vi.fn(async () => [])
  const input = { apple: [track(1)], spotify: [] }
  await expect(planPair(input, lookup, Number.NaN)).rejects.toThrow('Invalid pair batch bounds')
  await expect(planPair(input, lookup, 40, -1)).rejects.toThrow('Invalid pair batch bounds')
  expect(lookup).not.toHaveBeenCalled()
})

it('requires a matching date, disc and track slot to break otherwise ambiguous edition ties', () => {
  const source = track(1, { releaseSlot: '2024-02-02/1/4' })
  const first = track(1, { id: 'first', releaseSlot: '2021-02-02/2/6', explicit: null, seconds: 210.1 })
  const correct = { ...first, id: 'other', releaseSlot: source.releaseSlot }
  expect(verifiedCandidate(source, [first, correct])).toBe(correct)
  expect(verifiedCandidate({ ...source, releaseSlot: undefined }, [first, correct])).toBeUndefined()
  expect(verifiedCandidate(source, [first, { ...correct, explicit: true }])).toBeUndefined()
})

it('reports post-append holds by destination and counts a covered repeat only once', async () => {
  const apple = [track(1), track(1, { id: 'repeat' }), track(2), track(3), track(4), track(5)]
  const spotify = [track(6), track(7), track(8), track(9, { isrc: '' }), track(10), track(11)]
  const input = { apple, spotify }
  const plan = await planPair(input, async (_, source) => {
    switch (source.id) {
      case 'a1':
        return [{ ...source, id: 'other' }]
      case 'a2':
        return [{ ...source, version: 'radio edit' }]
      case 'a3':
        return [{ ...source, artist: 'Another lead' }]
      case 'a4':
        return [{ ...source, seconds: 300 }]
      case 'a5':
        return [{ ...source, explicit: true }]
      case 'a6':
        return [track(100)]
      case 'a7':
        return [source, source]
      case 'a8':
        return [{ ...source, id: 'a1' }]
      case 'a10':
        return []
      default:
        return [source]
    }
  })
  const after = {
    apple: [...apple, ...plan.additions.apple],
    spotify: [...spotify, ...plan.additions.spotify],
  }
  const summary = summarizePairHolds(after, plan)
  expect(summary).toMatchObject({ held: 9, deferred: 0 })
  expect(summary.holds).toEqual(
    expect.arrayContaining([
      { side: 'spotify', reason: 'Version differs', count: 1 },
      { side: 'spotify', reason: 'Credits differ', count: 1 },
      { side: 'spotify', reason: 'Duration differs', count: 1 },
      { side: 'spotify', reason: 'Rating conflict', count: 1 },
      { side: 'apple', reason: 'No matching code', count: 1 },
      { side: 'apple', reason: 'Ambiguous release', count: 1 },
      { side: 'apple', reason: 'Already in playlist', count: 1 },
      { side: 'apple', reason: 'No complete catalog result', count: 1 },
      { side: 'apple', reason: 'Missing recording code', count: 1 },
    ]),
  )
  expect(summary.holds).toEqual(plan.holds)
  expect(plan.held).toBe(summary.held)
  expect(pairDiff(after).toSpotify.repeats).toBe(1)
})

it('continues through both directions once across mixed results and a mid-batch quota pause', async () => {
  let lists: Lists = {
    apple: Array.from({ length: 67 }, (_, i) => track(i + 1)),
    spotify: Array.from({ length: 60 }, (_, i) => track(i + 68)),
  }
  let cursor = 0,
    paused = false
  const seen = new Set<string>()
  const batches: number[] = []
  for (let run = 0; run < 6; run++) {
    const lookup = vi.fn(async (side: string, t: Track) => {
      if (!paused && side === 'spotify' && seen.size === 65) {
        paused = true
        throw new SearchPaused('budget', 60000)
      }
      expect(seen.has(t.id)).toBe(false)
      seen.add(t.id)
      return seen.size % 2 ? [{ ...t, id: 'dest' + t.id }] : []
    })
    const plan = await planPair(lists, lookup, 999, cursor)
    cursor = plan.cursor
    batches.push(lookup.mock.calls.length)
    lists = {
      apple: [...lists.apple, ...plan.additions.apple],
      spotify: [...lists.spotify, ...plan.additions.spotify],
    }
    const summary = summarizePairHolds(lists, plan)
    expect(summary.deferred).toBe(127 - seen.size)
    expect(summary.held).toBe(Math.floor(seen.size / 2))
    expect(summary.holds.reduce((n, h) => n + h.count, 0)).toBe(summary.held)
    if (!summary.deferred) break
  }
  expect(batches).toEqual([40, 26, 40, 22])
  expect(cursor).toBe(0)
  expect(seen.size).toBe(127)
})

it('removes newly blocked title collisions from the cursor before resuming', async () => {
  const apple = [track(1), track(2, { title: 'Song 1' }), track(3)]
  const first = await planPair({ apple, spotify: [] }, async (_, t) => (t.id === 'a1' ? [] : [t]), 2)
  expect(first.cursor).toBe(0)
  expect(first.holds).toEqual([
    { side: 'spotify', reason: 'Same release details, recording code differs', count: 1 },
  ])
  const second = await planPair(
    { apple, spotify: first.additions.spotify },
    async (_, t) => [t],
    2,
    first.cursor,
  )
  expect(second.additions.spotify).toEqual([apple[2]])
})

it('does not resolve a missing rating with an unrelated album in either direction', () => {
  const a = track(1, { album: 'Sunrise', explicit: null })
  const b = { ...a, id: 'different', album: 'Unrelated', explicit: false }
  expect(verifiedCandidate(a, [b])).toBeUndefined()
  expect(verifiedCandidate(b, [a])).toBeUndefined()
})

it('separates covered repeats from same-code conflicts and alternate codes without searching or appending', async () => {
  const a = track(1)
  const b = track(2)
  const x = track(3)
  const input = {
    apple: [a, b, x],
    spotify: [
      a,
      { ...a, id: 'repeat', seconds: 210 },
      { ...b, title: 'Song 2 (Dub)' },
      { ...x, isrc: track(4).isrc },
    ],
  }
  const lookup = vi.fn(async () => [])
  const plan = await planPair(input, lookup)
  expect(lookup).not.toHaveBeenCalled()
  expect(plan.additions).toEqual({ apple: [], spotify: [] })
  expect(plan.reasons).toEqual({
    'Recording code matches, details differ': 2,
    'Same release details, recording code differs': 2,
  })
  expect(pairCoverage(input)).toEqual({
    shared: 1,
    codeOnly: 1,
    apple: 3,
    spotify: 4,
    appleRepeats: 0,
    spotifyRepeats: 1,
  })
})
it('guards the existing match count against wrong credits, versions and ratings', () => {
  const a = track(1)
  for (const fields of [
    { title: 'New Song' },
    { artist: 'Another artist' },
    { version: 'Clean edit' },
    { explicit: true },
    { available: false },
  ]) {
    expect(pairDiff({ apple: [a], spotify: [{ ...a, ...fields }] }).shared).toBe(0)
  }
  expect(pairDiff({ apple: [{ ...a, explicit: null }], spotify: [{ ...a, explicit: true }] }).shared).toBe(0)
})

it('does not chain duration tolerances or ignore live versions named on albums', () => {
  const a = track(1)
  const s = track(1, { seconds: 213 })
  expect(pairCoverage({ apple: [a], spotify: [s, { ...s, seconds: 214 }] })).toMatchObject({
    shared: 1,
    spotifyRepeats: 0,
  })
  const live = track(1, { album: 'Signal (Live)' })
  expect(pairDiff({ apple: [a], spotify: [live] }).shared).toBe(0)
  expect(pairCoverage({ apple: [a], spotify: [a, live] }).spotifyRepeats).toBe(0)
})

it('counts existing same-code recordings with equivalent casts and named remixers across credit formats', () => {
  for (const [apple, spotify] of [
    [track(1, { artist: 'Nova & Blue', explicit: null }), track(1, { artist: 'Blue;Nova', album: 'Lights' })],
    [
      track(2, { title: 'Orbit (Mira Remix)', explicit: null }),
      track(2, { title: 'Orbit - Mira Remix', artist: 'Mira;Nova' }),
    ],
    [
      track(3, { title: 'Halo (feat. Jay)', explicit: null }),
      track(3, { title: 'Halo', artist: 'Nova;Jay' }),
    ],
  ] as const) {
    const lists = { apple: [apple], spotify: [spotify] }
    expect(pairCoverage(lists)).toMatchObject({ shared: 1, codeOnly: 0 })
    expect(pairDiff(lists).toApple.held).toBe(0)
  }
})
it('holds a different guest, version, lead, runtime, or explicit recording even on a matching code', () => {
  const a = track(1, { artist: 'Nova & Blue', explicit: null })
  const b = track(1, { artist: 'Blue;Nova', album: 'Lights' })
  for (const patch of [
    { artist: 'Blue;Green' },
    { artist: 'Blue;Nova;Other' },
    { version: 'Live' },
    { album: 'Lights (Live)' },
    { seconds: 212 },
    { explicit: true },
  ]) {
    expect(pairCoverage({ apple: [a], spotify: [{ ...b, ...patch }] })).toMatchObject({
      shared: 0,
      codeOnly: 1,
    })
  }
})
it('never reuses confirmed repeats as tentative matches', () => {
  const a = track(1)
  const b = { ...a, artist: 'Other' }
  expect(pairCoverage({ apple: [a, b], spotify: [a, a] })).toMatchObject({
    shared: 1,
    spotifyRepeats: 1,
    codeOnly: 0,
  })
})
it('assigns confirmed copies before cast-only equivalents and keeps repeat counts independent of source order', () => {
  const strong = track(1, { artist: 'Blue & Nova' })
  const other = track(1, { artist: 'Nova & Blue', album: 'Other', explicit: null })
  const s = track(1, { artist: 'Blue;Nova' })
  for (const apple of [
    [other, strong, strong],
    [strong, strong, other],
  ]) {
    expect(pairCoverage({ apple, spotify: [s] })).toMatchObject({ shared: 1, appleRepeats: 1, codeOnly: 0 })
  }
})
it('does not merge a DJ mix with the original, even on identical recording codes', () => {
  const a = track(1, { artist: 'Blue & Nova', explicit: null })
  for (const artist of ['Blue;Nova', 'Nova;Blue', 'Blue & Nova']) {
    for (const album of ['Lights (Mixed)', 'Signal (Gapless)']) {
      const b = track(1, { artist, album })
      expect(pairCoverage({ apple: [a], spotify: [b] })).toMatchObject({ shared: 0, codeOnly: 1 })
    }
  }
})
it('corroborates extra Spotify contributors only for existing recordings with a confirmed album slot', async () => {
  const a = track(1, { releaseSlot: '2018-02-01/1/2', explicit: null })
  const b = track(1, {
    id: 's',
    artist: 'Nova;Lee',
    releaseSlot: a.releaseSlot,
    explicit: false,
    seconds: 210.4,
  })
  for (const title of [b.title, b.title + ' (feat. Lee)']) {
    const s = { ...b, title }
    expect(pairCoverage({ apple: [a], spotify: [s] }).shared).toBe(1)
    expect(verifiedCandidate(a, [s])).toBeUndefined()
    const plan = await planPair({ apple: [a], spotify: [] }, async () => [s])
    expect(plan.additions.spotify).toHaveLength(0)
  }
  for (const patch of [
    { artist: 'Lee;Nova' },
    { artist: 'Nova;Nova' },
    { releaseSlot: undefined },
    { releaseSlot: '2018-02-01/1/3' },
    { albumArtist: 'Lee' },
    { compilation: true },
    { title: b.title + ' (feat. Another)' },
    { title: b.title + ' (Live)' },
    { seconds: 212 },
    { version: 'Dub' },
    { explicit: true },
  ]) {
    expect(pairCoverage({ apple: [a], spotify: [{ ...b, ...patch }] }).shared, JSON.stringify(patch)).toBe(0)
  }
})
it('never adds a matching-code DJ compilation excerpt in place of the standalone track', async () => {
  const a = track(1)
  const b = { ...a, id: 's', album: 'Signal (Mixed)' }
  const plan = await planPair({ apple: [a], spotify: [] }, async () => [b])
  expect(plan.additions.spotify).toHaveLength(0)
  expect(plan.reasons).toEqual({ 'Version differs': 1 })
})
it('reserves full casts and repeats before assigning release-slot credit matches', () => {
  const a = track(1, { releaseSlot: '2018-02-01/1/2', explicit: null })
  const c = { ...a, artist: 'Lee & Nova', album: 'Other' }
  const s = { ...a, artist: 'Nova;Lee', explicit: false }
  for (const apple of [
    [a, c, c],
    [c, c, a],
  ])
    expect(pairCoverage({ apple, spotify: [s] })).toMatchObject({ shared: 1, appleRepeats: 1, codeOnly: 0 })
})

it('requires exact recording, release, credit and edition evidence if one album owner is omitted', () => {
  const source = track(1, { artist: 'Nova;Vale', releaseSlot: '2025-05-05/1/1', barcode: '0123456789012' })
  const destination = {
    ...source,
    artist: 'Nova',
    title: 'Song 1 (feat. Vale)',
    id: 'target',
    albumArtist: '',
  }
  const compilation = { ...destination, id: 'wrong', album: 'Greatest Hits', compilation: true }
  for (const [a, b] of [
    [source, destination],
    [destination, source],
  ] as const) {
    expect(verifiedCandidate(a, [compilation, b])).toBe(b)
    for (const change of [
      { artist: 'Nova;Sky', title: 'Song 1' },
      { title: 'Song 1 (Live)' },
      { isrc: '' },
      { explicit: null },
      { seconds: 212 },
      { releaseSlot: '2005-03-05/1/1' },
      { barcode: '1111111111111' },
      { album: 'Greatest Hits' },
      { compilation: true },
      { isSingle: true },
      { version: '2021 remaster' },
      { album: 'Signal Deluxe' },
    ])
      expect.soft(verifiedCandidate(a, [{ ...b, ...change }]), JSON.stringify(change)).toBeUndefined()
    expect(verifiedCandidate(a, [b, { ...b, id: 'ambiguous' }])).toBeUndefined()
  }
  expect(verifiedCandidate({ ...source, albumArtist: 'Other' }, [destination])).toBeUndefined()
})

it('blocks inconsistent disc positions and changed release evidence before writing', async () => {
  const source = track(1, { barcodeSlot: '1/4', explicit: true })
  const dest = {
    ...source,
    id: 'other',
    albumArtist: '',
    barcodeSlot: undefined,
    releaseSlot: '2026-01-02/2/7',
  }
  expect(verifiedCandidate(source, [dest])).toBeFalsy()
  const append = vi.fn()
  await expect(
    applyPair(
      { apple: [source], spotify: [] },
      { apple: [], spotify: [dest] },
      { read: async () => ({ apple: [{ ...source, barcodeSlot: '2/5' }], spotify: [] }), append },
    ),
  ).rejects.toThrow('Playlist changed')
  expect(append).not.toHaveBeenCalled()
})
