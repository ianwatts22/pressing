import { expect, it } from 'vitest'
import { compilationReview } from './appleCleanup'
import { duplicateReview } from './duplicateReview'
import { parseTracks } from './import'
import { planConsolidation } from './consolidate'
import type { Track } from './types'

// Synthetic, labeled by expected review outcome before calculating either score.
const artist: Track = {
  id: '101',
  title: 'Aurora',
  artist: 'Jade',
  album: 'Polar',
  albumArtist: 'Jade',
  isrc: 'ZZABC2600001',
  explicit: true,
  available: true,
  seconds: 225,
  version: '',
  compilation: false,
  library: true,
  inPlaylist: false,
  playlists: [],
  time: '',
}
const hits: Track = {
  ...artist,
  id: '100',
  album: 'Festival 2019',
  albumArtist: 'Various Artists',
  compilation: true,
}

type Case = [string, Partial<Track>, Partial<Track>]
const exact: Case[] = [
  ['Album', {}, {}],
  ['Deluxe', {}, { album: 'Polar (Deluxe Version)' }],
  ['Non-explicit', { explicit: false }, { explicit: false }],
  ['Single', {}, { album: 'Aurora - Single', isSingle: true }],
]
const review: Case[] = [
  ['Unknown on both', { explicit: null }, { explicit: null }],
  ['One unknown album rating', {}, { explicit: null }],
  ['One unknown compilation rating', { explicit: null }, {}],
  ['Unrated to clean', { explicit: null }, { explicit: false }],
  ['Unrated to deluxe', { explicit: null }, { album: 'Polar (Expanded Version)', explicit: null }],
  ['Unrated duration rounding', { explicit: null }, { explicit: null, seconds: 225.65 }],
  [
    'Unrated credit punctuation',
    { artist: 'Jade feat. Earth', explicit: null },
    { title: 'Aurora (feat. Earth)', explicit: null },
  ],
  ['Unrated single', { explicit: null }, { album: 'Aurora - Single', isSingle: true, explicit: null }],
]
const reject: Case[] = [
  ['Known clean vs explicit', {}, { explicit: false }],
  ['Instrumental', { explicit: null }, { title: 'Aurora (Instrumental)' }],
  ['Wrong artist', { explicit: null }, { artist: 'Another', albumArtist: 'Another' }],
  ['Different song', { explicit: null }, { title: 'Auroras' }],
  ['Edited version', { explicit: null }, { version: 'Radio Edit' }],
  ['Remix hiding on album', { explicit: null }, { album: 'Polar Remix' }],
  ['Unplayable source', { explicit: null, available: false }, {}],
  ['Unplayable target', { explicit: null }, { available: false }],
  ['Longer track', { explicit: null }, { seconds: 227 }],
  ['Unverified duration', { explicit: null }, { seconds: null }],
  ['No recording code', { explicit: null }, { isrc: '' }],
  ['Another recording', { explicit: null }, { isrc: 'ZZABC2600002' }],
  ['Repeated reference', { explicit: null }, { id: hits.id }],
  ['Wrong feature', { title: 'Aurora (feat. Earth)', explicit: null }, { artist: 'Jade feat. Air' }],
  ['Missing co-lead', { artist: 'Jade;Earth', explicit: null }, {}],
  ['Live take', { explicit: null }, { title: 'Aurora (Live)' }],
  ['Re-recorded master', { explicit: null }, { album: 'Polar Remastered' }],
  ['Missing album', { explicit: null }, { album: '' }],
]

it('recovers 8 reviewable pairs over 4 strict matches without accepting any of 18 hard negatives', () => {
  const result = { confirmed: 0, suggested: 0, rejected: 0 }
  for (const [expected, fixtures] of [
    ['exact', exact],
    ['review', review],
    ['reject', reject],
  ] as const) {
    for (const [label, from, to] of fixtures) {
      const source = { ...hits, ...from }
      const target = { ...artist, ...to }
      const [row] = compilationReview([source], [], '', [target])
      const [local] = duplicateReview([source, target])
      expect(row!.target?.id ?? null, label).toBe(expected === 'exact' ? target.id : null)
      expect(row!.reviewTarget?.id ?? null, label).toBe(expected === 'review' ? target.id : null)
      expect(local?.tier ?? 'reject', label).toBe(expected)
      if (row!.target) result.confirmed++
      else if (row!.reviewTarget) result.suggested++
      else result.rejected++
      if (expected === 'review')
        expect(
          planConsolidation([source, target], target.id, [], true, false, true).replaceIds,
          label,
        ).toEqual([])
    }
  }
  expect(result).toEqual({ confirmed: 4, suggested: 8, rejected: 18 })
})
it('does not use missing ratings or midpoint durations to bridge contradictory tracks', () => {
  const source = { ...hits, explicit: null }
  for (const patch of [{ explicit: false }, { album: 'Elsewhere' }]) {
    const other = { ...artist, ...patch, id: '102' }
    expect(duplicateReview([source, artist, other])).toEqual([])
    expect(compilationReview([source, artist, other], [], '')[0]!.reviewTarget).toBeNull()
  }
  expect(
    duplicateReview([{ ...source, seconds: 224 }, artist, { ...source, seconds: 226, id: '103' }]),
  ).toEqual([])
})
it('prioritizes an owned artist release for review and leaves the target blank', () => {
  const source = { ...hits, explicit: null }
  expect(
    compilationReview([source, artist], [], '', [{ ...artist, id: '102', album: 'Polar (Deluxe)' }])[0],
  ).toMatchObject({
    target: null,
    reviewOrigin: 'saved',
    reviewTarget: artist,
    status: 'unknownRating',
  })
})
it('surfaces identical text entries as review only, with no title-only guess for remixes', () => {
  const rows = duplicateReview(parseTracks('Jade - Aurora\nJade - Aurora (Remix)\nJade - Aurora'))
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ tier: 'review', others: [{ id: 'local-row-3' }] })
})
it('only shows identical playlist repeats in the file review, never as library consolidations', () => {
  expect(duplicateReview([artist, artist])).toMatchObject([{ tier: 'review', others: [artist] }])
  expect(duplicateReview([artist, artist], false)).toEqual([])
  expect(duplicateReview([artist, { ...artist, explicit: false }])).toEqual([])
})
it('holds group-wide conflicts before seeking additional catalog matches', () => {
  const unrated = { ...hits, explicit: null }
  for (const second of [
    { ...artist, id: '2', album: 'Third album' },
    { ...artist, id: '2', seconds: 226 },
  ]) {
    const first = { ...artist, seconds: 224 }
    expect(compilationReview([unrated, first, second], [], '')[0]).toMatchObject({
      reviewTarget: null,
      status: 'ambiguous',
    })
  }
  const clean = { ...hits, id: '3', explicit: false }
  for (const row of compilationReview([hits, clean, { ...artist, explicit: null }], [], '')) {
    expect(row).toMatchObject({ reviewTarget: null, status: 'ambiguous' })
  }
})

const saved = { ...artist, explicit: null, releaseSlot: '2012-01-01/1/1' }
const collection = { ...hits, explicit: null, releaseSlot: '2021-02-04/1/7' }
it('picks an artist release without converting two missing ratings into a verified edit', () => {
  const pair = [saved, collection]
  expect(duplicateReview(pair, false)[0]).toMatchObject({
    tier: 'review',
    keep: saved,
    advice: { choice: 'prefer' },
  })
  expect(compilationReview(pair, [], '')[0]).toMatchObject({
    target: null,
    reviewTarget: saved,
    advice: { choice: 'prefer' },
  })
  expect(planConsolidation(pair, saved.id, [], true, false, true).replaceIds).toEqual([])
  expect(pair.map((t) => t.explicit)).toEqual([null, null])
})
it.each([
  ['unknown versus explicit', { explicit: true }],
  ['missing release context', { releaseSlot: undefined }],
  ['continuous mix', { album: 'Dawn Mixed by Captain' }],
  ['unstable reference', { id: 'local-row-3' }],
] as const)('keeps all copies for %s', (_, patch) => {
  const pair = [saved, { ...collection, ...patch }]
  expect(duplicateReview(pair, false)[0]).toMatchObject({ tier: 'review', advice: { choice: 'keepAll' } })
  expect(compilationReview(pair, [], '')[0]).toMatchObject({ target: null, advice: { choice: 'keepAll' } })
})
it('accepts a guest credit reorder with subsecond rounding only for a recommendation', () => {
  const pair = [
    { ...artist, title: 'Aurora (feat. Dawn & Moon)' },
    { ...hits, title: 'Aurora (feat. Moon & Dawn)', seconds: 224.75 },
  ]
  expect(duplicateReview(pair, false)[0]).toMatchObject({ tier: 'review', advice: { choice: 'prefer' } })
  expect(planConsolidation(pair, artist.id, [], true, false, true).replaceIds).toEqual([])
})
it('ties favor playlist coverage after deluxe preference, independent of input order', () => {
  const deluxe = { ...saved, id: '301', album: 'Polar (Deluxe)' }
  const other = { ...deluxe, id: '302' }
  const counts = new Map<Track, number>([
    [saved, 6],
    [other, 3],
  ])
  for (const pair of [
    [saved, deluxe, other],
    [other, deluxe, saved],
  ]) {
    expect(duplicateReview(pair, false, (t) => counts.get(t) ?? 0)[0]).toMatchObject({
      keep: other,
      advice: { choice: 'prefer' },
    })
  }
})
it('prefers the original single over its remix collection when the recording is unchanged', () => {
  const single = { ...saved, album: 'Aurora - Single', isSingle: true }
  const remixes = { ...single, id: '303', album: 'Aurora (Remixes) - EP' }
  expect(duplicateReview([remixes, single], false)[0]).toMatchObject({
    keep: single,
    advice: { choice: 'prefer' },
  })
})
it('avoids an album credited to an unrelated artist while allowing joint credits', () => {
  for (const [artist, choice] of [
    ['Jade', 'keepAll'],
    ['Jade & Dawn', 'prefer'],
  ]) {
    const single = { ...saved, artist: artist!, id: '303', isSingle: true, album: 'Aurora - Single' }
    expect(
      duplicateReview([single, { ...saved, artist: artist!, albumArtist: 'Dawn' }])[0]?.advice?.choice,
    ).toBe(choice)
  }
})
it('preserves distinct DJ mixes even when both releases are mixed', () => {
  const pair = [
    { ...saved, album: 'Polar Mixed by Jade' },
    { ...collection, album: 'Festival Mixed by River' },
  ]
  expect(duplicateReview(pair)[0]?.advice?.choice).toBe('keepAll')
  expect(compilationReview(pair, [], '')[0]?.advice?.choice).toBe('keepAll')
})
it('accounts for ratings on all competing releases when recommending a compilation alternative', () => {
  const group = [collection, { ...saved, explicit: false }, { ...saved, id: '303', album: 'Polar (Deluxe)' }]
  expect(compilationReview(group, [], '')[0]?.advice?.choice).toBe('keepAll')
})
it('prefers a dated single over an undated copy or a remix album', () => {
  const single = { ...saved, isSingle: true, album: 'Aurora - Single' }
  const remixes = { ...saved, id: '304', album: 'Aurora (Remixes)', isSingle: false }
  const undated = {
    ...single,
    id: '300',
    releaseSlot: undefined,
    barcode: '123456789012',
    barcodeSlot: '1/1',
  }
  const group = [collection, remixes, undated, single]
  expect(duplicateReview(group)[0]?.keep).toBe(single)
  expect(compilationReview(group, [], '')[0]?.reviewTarget).toBe(single)
})
it.each([225, 225.5])('keeps a DJ mix separate even with matching ratings at %s seconds', (seconds) => {
  const pair = [artist, { ...hits, seconds, album: 'Festival Mixed by River' }]
  expect(duplicateReview(pair)[0]).toMatchObject({ tier: 'review', advice: { choice: 'keepAll' } })
  expect(compilationReview(pair, [], '')[0]).toMatchObject({ target: null, advice: { choice: 'keepAll' } })
})
it('preserves a conflicting rating on a second compilation', () => {
  const group = [saved, collection, { ...collection, id: '307', explicit: false }]
  expect(compilationReview(group, [], '')[0]?.advice?.choice).toBe('keepAll')
})
it.each([
  ['Dawn & Jade', 'Jade & Dawn'],
  ['Jade', 'Dawn, Jade & River'],
  ['Jade & Dawn', 'Jade'],
])('agrees on joint credits for %s on %s', (artist, albumArtist) => {
  const group = [
    { ...saved, artist, albumArtist },
    { ...collection, artist },
  ]
  expect(duplicateReview(group)[0]?.advice?.choice).toBe('prefer')
  expect(compilationReview(group, [], '')[0]).toMatchObject({
    reviewOrigin: 'saved',
    advice: { choice: 'prefer' },
  })
})

it.each([
  ['Aurora - Single', undefined],
  ['Sunrise - EP', false],
] as const)('suggests a deluxe album over %s without authorizing a catalog write', (album, isSingle) => {
  const shorter = { ...artist, id: '202', album, isSingle, library: false }
  const regular = { ...artist, library: false }
  const deluxe = { ...regular, id: '203', album: 'Polar (Deluxe Version)' }
  for (const options of [
    [shorter, regular, deluxe],
    [deluxe, regular, shorter],
  ]) {
    expect(compilationReview([hits], [], '', options)[0]).toMatchObject({
      target: null,
      reviewOrigin: 'catalog',
      reviewTarget: deluxe,
      advice: { choice: 'prefer' },
    })
  }
})

it.each([
  ['Dawn & Jade', 'Jade & Dawn'],
  ['Jade', 'Dawn, Jade & River'],
  ['Jade & Dawn', 'Jade'],
])('reviews a verified joint credit for %s on %s without promoting the match', (artistName, albumArtist) => {
  const source = { ...hits, artist: artistName! }
  const target = { ...artist, artist: artistName!, albumArtist: albumArtist!, library: false }
  expect(compilationReview([source], [], '', [target])[0]).toMatchObject({
    target: null,
    reviewTarget: target,
    advice: { choice: 'prefer' },
  })
})

it.each([{ album: 'Aurora' }, { album: 'Aurora - Single', isSingle: false }, { album: 'Other' }])(
  'keeps competing artist albums ambiguous for %j',
  (patch) => {
    const other = { ...artist, id: '202', ...patch }
    expect(compilationReview([hits], [], '', [artist, other])[0]).toMatchObject({
      status: 'ambiguous',
      target: null,
      reviewTarget: null,
    })
  },
)

it.each([
  { artist: 'Jade & River' },
  { albumArtist: 'Moon' },
  { album: 'Festival 2019' },
  { album: 'Polar (Remastered)' },
  { title: 'Aurora (Live)' },
  { title: 'Aurora (feat. River)' },
  { seconds: 228 },
  { explicit: false },
  { available: false },
  { isrc: 'ZZABC2600002' },
])('rejects a joint credit with conflicting evidence %j', (patch) => {
  const source = { ...hits, artist: 'Jade & Dawn' }
  const target = { ...artist, artist: source.artist, ...patch }
  expect(compilationReview([source], [], '', [target])[0]).toMatchObject({ target: null, reviewTarget: null })
})
