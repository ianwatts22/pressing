import { expect, it } from 'vitest'
import { planConsolidation, previewRatingChange, ratingEdits } from './consolidate'
import { demo } from './sample'
import type { Track } from './types'

const keep = { ...demo().destination[0]!, id: 'album', library: true }
const party = { ...keep, id: 'party', album: 'Party Hits', albumArtist: 'Various Artists', compilation: true }
const single = { ...keep, id: 'single', album: 'Single' }
const other = { ...demo().source[2]!, id: 'other' }
const group = [party, keep, single]
const set = (id: string, tracks: Track[], skipped = 0) => ({ id, name: 'Afterhours', tracks, skipped })

it('preserves order and repetitions in every named playlist without modifying its input', () => {
  const playlists = [
    set('a', [other, party, keep, party, single, other]),
    set('b', [single, single]),
    set('c', [keep]),
  ]
  const before = structuredClone(playlists)
  expect(planConsolidation(group, keep.id, playlists, true)).toEqual({
    blockers: [],
    replaceIds: ['party', 'single'],
    changes: [
      {
        id: 'a',
        name: 'Afterhours',
        positions: [2, 4, 5],
        beforeIds: ['other', 'party', 'album', 'party', 'single', 'other'],
        afterIds: ['other', 'album', 'album', 'album', 'album', 'other'],
      },
      {
        id: 'b',
        name: 'Afterhours',
        positions: [1, 2],
        beforeIds: ['single', 'single'],
        afterIds: ['album', 'album'],
      },
    ],
  })
  expect(playlists).toEqual(before)
})

it('withholds replacement IDs and unreliable positions under partial coverage', () => {
  const result = planConsolidation(group, keep.id, [set('a', [party]), set('b', [party], 1)], false)
  expect(result.changes.map((c) => c.id)).toEqual(['a'])
  expect(result.blockers).toHaveLength(2)
  expect(result.replaceIds).toEqual([])
  expect(planConsolidation(group, keep.id, [], false).replaceIds).toEqual([])
})

it('preserves unreadable slots in previews and withholds cleanup approval', () => {
  const result = planConsolidation(
    group,
    keep.id,
    [{ ...set('a', [other, party, party], 2), skippedPositions: [1, 4] }],
    true,
  )
  expect(result.changes[0]?.positions).toEqual([3, 5])
  expect(result.changes[0]?.afterIds).toEqual([null, 'other', 'album', null, 'album'])
  expect(result.blockers.length).toBeGreaterThan(0)
  expect(result.replaceIds).toEqual([])
})

it('rejects ambiguous identities and stale occurrences', () => {
  const list = set('a', [party])
  for (const plan of [
    planConsolidation(group, 'missing', [list], true),
    planConsolidation([keep, keep], keep.id, [list], true),
    planConsolidation(group, keep.id, [list, list], true),
    planConsolidation(group, keep.id, [list, set('b', [{ ...party, artist: 'Other' }])], true),
    planConsolidation(group, keep.id, [list, set('b', [{ ...party, album: 'Live' }])], true),
  ]) {
    expect(plan.blockers.length).toBeGreaterThan(0)
    expect(plan.changes).toEqual([])
    expect(plan.replaceIds).toEqual([])
  }
})

it('blocks weak or conflicting recording evidence even with matching release IDs elsewhere', () => {
  for (const change of [
    { isrc: '' },
    { isrc: 'USABC2600001' },
    { artist: keep.artist + '; Guest' },
    { artist: 'Other' },
    { title: keep.title + ' (feat. Guest)' },
    { seconds: null },
    { seconds: keep.seconds! + 1 },
    { explicit: null },
    { explicit: !keep.explicit },
    { version: 'Edit' },
    { album: 'Live' },
    { available: false },
    { id: 'local-row-1' },
    { library: false },
  ]) {
    const p = planConsolidation([keep, { ...party, ...change }], keep.id, [], true)
    expect(p.replaceIds, JSON.stringify(change)).toEqual([])
    expect(p.blockers).toHaveLength(1)
  }
})

it('blocks unverified catalog aliases and overlapping ID groups', () => {
  const saved = { ...party, libraryId: 'i.apple' }
  const list = set('apple', [{ ...party, id: 'i.apple', isrc: '' }])
  expect(planConsolidation([keep, saved], keep.id, [list], true).replaceIds).toEqual([])
  expect(planConsolidation([keep, saved], keep.id, [], true, true).replaceIds).toEqual([])
})

const album = { ...keep, albumArtist: keep.artist }
const deluxe = { ...album, id: 'deluxe', album: keep.album + ' (Deluxe Edition)' }
const clean = {
  ...album,
  id: 'clean',
  isrc: 'USABC2600001',
  album: keep.title + ' - Single',
  seconds: keep.seconds! - 0.2,
  explicit: false,
}

it('compares distinct edits across codes without replacing either recording', () => {
  const edits = ratingEdits([clean, album, deluxe, other])
  expect(edits).toEqual([[album, deluxe, clean]])
  const lists = [set('a', [clean, album, other, clean, deluxe]), set('b', [other, clean])]
  const before = structuredClone(lists)
  const result = previewRatingChange(edits[0]!, deluxe.id, lists, true)
  expect(result.blockers).toEqual([])
  expect(result.replaceIds).toEqual([])
  expect(result.changes.map((c) => c.positions)).toEqual([[1, 4], [2]])
  expect(result.changes[0]?.afterIds).toEqual(['deluxe', 'album', 'other', 'deluxe', 'deluxe'])
  expect(lists).toEqual(before)
  expect(planConsolidation(edits[0]!, deluxe.id, lists, true).replaceIds).toEqual([])
})

it('keeps opposite ratings out of cleanup even with identical recording codes', () => {
  const alternate = { ...clean, isrc: album.isrc, seconds: album.seconds }
  const tracks = [album, alternate]
  const lists = [set('a', tracks)]
  expect(ratingEdits(tracks)).toEqual([tracks])
  expect(previewRatingChange(tracks, album.id, lists, true).replaceIds).toEqual([])
  expect(planConsolidation(tracks, album.id, lists, true).replaceIds).toEqual([])
  expect(ratingEdits([album, deluxe])).toEqual([])
  expect(ratingEdits([album, alternate, alternate])).toEqual([])
})

it('requires distinct IDs, matching credits and a close duration for different edits', () => {
  for (const change of [
    { id: album.id },
    { id: 'local-row-9' },
    { library: false },
    { isrc: '' },
    { available: false },
    { artist: 'Other' },
    { artist: album.artist + '; Guest' },
    { albumArtist: 'Guest' },
    { albumArtist: '' },
    { title: album.title + ' (Radio Edit)' },
    { version: 'Remix' },
    { album: 'Live' },
    { compilation: true },
    { seconds: album.seconds! + 1.01 },
    { seconds: 0 },
    { seconds: null },
    { explicit: null },
  ]) {
    const tracks = [album, { ...clean, ...change }]
    expect(ratingEdits(tracks), JSON.stringify(change)).toEqual([])
    expect(previewRatingChange(tracks, album.id, [], true).blockers).toHaveLength(1)
  }
})

it('blocks stale or incomplete rating previews and preserves unreadable slots', () => {
  const tracks = [album, clean]
  const missing = { ...set('a', [clean], 1), skippedPositions: [1] }
  const blocked = previewRatingChange(tracks, album.id, [missing], false)
  expect(blocked.blockers).toHaveLength(2)
  expect(blocked.changes[0]?.afterIds).toEqual([null, album.id])
  for (const plan of [
    previewRatingChange(tracks, album.id, [set('a', [{ ...clean, explicit: null }])], true),
    previewRatingChange(tracks, album.id, [set('a', [clean])], true, true),
    previewRatingChange(tracks, clean.id, [set('a', [clean])], true),
  ]) {
    expect(plan.changes).toEqual([])
    expect(plan.blockers).toHaveLength(1)
    expect(plan.replaceIds).toEqual([])
  }
})

it('keeps independent edit pairs with the same title and different lengths', () => {
  const live = [
    { ...album, id: 'live', album: 'Live', seconds: 333 },
    { ...clean, id: 'cleanlive', album: 'Live', seconds: 333 },
  ]
  expect(ratingEdits([album, clean, ...live])).toEqual([[album, clean], live])
})
