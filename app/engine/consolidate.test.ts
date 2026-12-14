import { expect, it } from 'vitest'
import { planConsolidation } from './consolidate'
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
