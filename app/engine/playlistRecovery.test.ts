import { expect, it } from 'vitest'
import type { PlaylistSnapshot } from './consolidate'
import {
  boundedRecovery,
  playlistImpact,
  playlistRecovery,
  previewReplay,
  type RecoveryProposal,
} from './playlistRecovery'
import type { Track } from './types'

const source: Track = {
  id: '101',
  libraryId: 'i.source',
  artist: 'River',
  title: 'Tide',
  album: 'Beach Party',
  albumArtist: 'Various Artists',
  compilation: true,
  isrc: 'ZZABC2600001',
  explicit: true,
  available: true,
  seconds: 225,
  version: '',
  library: true,
  inPlaylist: false,
  playlists: [],
  time: '',
}
const target = {
  ...source,
  id: '102',
  libraryId: 'i.target',
  albumArtist: 'River',
  album: 'Blue',
  compilation: false,
}
const other = { ...target, id: '103', libraryId: 'i.other', title: 'Other' }
const suggestion: RecoveryProposal = { source, target, kind: 'strict' }
const saved = [source, target, other]
const list: PlaylistSnapshot = {
  id: 'p.one',
  name: 'Dawn',
  tracks: [source, other, target, source],
  skipped: 0,
}
const plan = (lists = [list], proposals = [suggestion]) => playlistRecovery(saved, lists, proposals, true)

it('preserves order, existing targets and intentional repeats across same-name playlists', () => {
  const second = { ...list, id: 'p.two', tracks: [target, source] }
  const result = plan([list, second], [suggestion, { ...suggestion, kind: 'suggested' }])
  expect(result).toMatchObject({ blocked: false, slots: 3, blockedSlots: 0 })
  expect(result.playlists.map((p) => p.changes.map((c) => c.position))).toEqual([[1, 4], [2]])
  expect(previewReplay(result, list)).toEqual(['102', '103', '102', '102'])
  expect(previewReplay(result, second)).toEqual(['102', '102'])
  expect(result.playlists[0]?.before.flat()).toEqual(['101', '103', '102', '101'])
  expect(result.playlists[0]?.aliases.flat()).toEqual(['i.source', 'i.other', 'i.target', 'i.source'])
  expect(list.tracks[0]).toBe(source)
})

it('counts known positions around unreadable holes without allowing replay', () => {
  const result = plan([{ ...list, skipped: 2, skippedPositions: [1, 4] }])
  expect(result).toMatchObject({ blocked: true, slots: 2, blockedSlots: 2, coverageComplete: false })
  expect(result.playlists[0]?.changes.map((c) => c.position)).toEqual([2, 6])
  expect(result.playlists[0]?.before.flat()).toEqual([null, '101', '103', null, '102', '101'])
  expect(previewReplay(result, list)).toBeNull()
})

it('fails closed on holes with no known offsets, duplicate playlist IDs and incomplete coverage', () => {
  const unknown = { ...list, skipped: 1 }
  expect(plan([unknown])).toMatchObject({ blocked: true, slots: 0, coverageComplete: false })
  expect(plan([list, list])).toMatchObject({ blocked: true, slots: 2 })
  const result = playlistRecovery(saved, [list], [suggestion], false)
  expect(result.slots).toBe(2)
  expect(previewReplay(result, list)).toBeNull()
  expect(plan([list, { ...unknown, id: 'p.two', tracks: [other] }]).blocked).toBe(true)
})

it('identifies stale library references even if the catalog ID has changed', () => {
  for (const changed of [
    { ...source, id: '105' },
    { ...source, libraryId: 'i.two' },
    { ...source, seconds: 226 },
  ]) {
    const stale = { ...list, tracks: [changed] }
    expect(plan([stale])).toMatchObject({ slots: 1, blocked: true, blockedSlots: 1 })
    expect(previewReplay(plan(), stale)).toBeNull()
  }
})

it('cannot replay a stale snapshot after even unrelated IDs or metadata of an affected slot change', () => {
  const result = plan()
  for (const tracks of [
    [source, target, other, source],
    [source, other, target],
    [{ ...source, title: 'Another' }, other, target, source],
  ]) {
    expect(previewReplay(result, { ...list, tracks })).toBeNull()
  }
})

it('rejects duplicate saved references, chained replacements and contradictory proposals', () => {
  expect(playlistRecovery([...saved, { ...source, id: '104' }], [list], [suggestion], true).blocked).toBe(
    true,
  )
  expect(plan([list], [suggestion, { ...suggestion, target: other }])).toMatchObject({
    slots: 0,
    blocked: true,
  })
  expect(plan([list], [suggestion, { ...suggestion, source: target, target: source }])).toMatchObject({
    slots: 0,
    blocked: true,
  })
})

it('blocks a recording-code change and never treats an unsaved option as a saved target', () => {
  const catalog = { ...target, id: '908', libraryId: undefined, library: false, isrc: 'ZZABC2600003' }
  expect(plan([list], [{ ...suggestion, target: catalog }])).toMatchObject({ slots: 0, blocked: true })
  expect(plan([list], [{ ...suggestion, target: catalog, kind: 'catalog' }])).toMatchObject({
    slots: 2,
    blocked: true,
  })
})

it('round trips large snapshots with chunked positions', () => {
  const large = { ...list, tracks: [...Array<Track>(8200).fill(other), source] }
  const result = JSON.parse(JSON.stringify(plan([large])))
  expect(result.playlists[0].before.map((c: string[]) => c.length)).toEqual([4096, 4096, 9])
  expect(previewReplay(result, large)?.[8200]).toBe(target.id)
})
it('holds a plan when the preferred copy already on the playlist has a contradictory edit', () => {
  const changed = { ...list, tracks: [source, { ...target, explicit: false }] }
  const result = plan([changed])
  expect(result).toMatchObject({ blocked: true, blockedSlots: 1 })
  expect(previewReplay(result, changed)).toBeNull()
})

it('only sends affected playlist counts and names to the account screen', () => {
  expect(playlistImpact(plan())).toEqual({
    slots: 2,
    blocked: false,
    playlists: [{ id: list.id, name: list.name, count: 2 }],
  })
})

it('checks preferred copies for drift before replay and rejects old plans', () => {
  const result = plan()
  const changed = { ...list, tracks: [source, other, { ...target, explicit: false }, source] }
  expect(previewReplay(result, changed)).toBeNull()
  expect(previewReplay(result, list)).not.toBeNull()
  expect(
    previewReplay({ ...result, playlists: result.playlists.map((p) => ({ ...p, keepers: [] })) }, list),
  ).toBeNull()
})
it('omits an oversized operator snapshot without losing the counts', () => {
  const result = plan()
  expect(boundedRecovery(result, 20)).toMatchObject({
    slots: 2,
    blocked: true,
    coverageComplete: false,
    playlists: [],
  })
  expect(boundedRecovery(result)).toBe(result)
})
