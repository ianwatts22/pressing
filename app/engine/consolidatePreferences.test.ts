import { expect, it } from 'vitest'
import { demo } from './sample'
import { planConsolidation } from './consolidate'
import { rankReleases } from './releases'
import { playlistImpact, playlistUsage, reviewOrder, suggestedKeeper } from './consolidatePreferences'

const track = demo().destination[0]!
const album = { ...track, albumArtist: track.artist, id: '100' }
const deluxe = { ...album, id: '101', album: album.album + ' (Deluxe Edition)' }
const single = { ...album, id: '102', album: album.title + ' - Single' }
const mix = { ...album, id: '103', album: 'Hits', compilation: true, albumArtist: 'Various Artists' }
const edits = [single, deluxe, album]
const playlists = [
  { id: 'a', name: 'Chill', tracks: [album, album, album], skipped: 0 },
  { id: 'b', name: 'After hours', tracks: [deluxe], skipped: 0 },
  { id: 'c', name: 'Run', tracks: [single, deluxe], skipped: 0 },
]
const counts = playlistUsage(playlists)

it('prefers artist albums over singles and avoids popular compilations or unavailable releases', () => {
  expect(suggestedKeeper(edits, 'deluxe', counts)).toBe(deluxe)
  expect(suggestedKeeper(edits, 'album', counts)).toBe(album)
  expect(suggestedKeeper([single, album], 'deluxe', counts)).toBe(album)
  expect(suggestedKeeper([single, { ...deluxe, available: false }], 'deluxe', counts)).toBe(single)
  expect(suggestedKeeper([single, mix], 'playlist', new Map([[mix.id, 100]]))).toBe(single)
})

it('can minimize swaps and account for every playlist including those already using the keeper', () => {
  const keep = suggestedKeeper(edits, 'playlist', counts)
  expect(keep).toBe(album)
  const plan = planConsolidation(edits, keep.id, playlists, true, false, true)
  expect(plan.blockers).toEqual([])
  expect(playlistImpact(plan, keep.id, playlists)).toEqual([
    { id: 'a', name: 'Chill', kept: 3, positions: [] },
    { id: 'b', name: 'After hours', kept: 0, positions: [1] },
    { id: 'c', name: 'Run', kept: 0, positions: [1, 2] },
  ])
  expect(plan.changes[1]?.afterIds).toEqual([album.id, album.id])
  expect(playlists[2]?.tracks).toEqual([single, deluxe])
})

it('respects saved versions and separates explicit alternatives from matching editions', () => {
  const explicit = { ...deluxe, explicit: true }
  const clean = { ...album, explicit: false }
  const saved = { ...single, explicit: false }
  const items = rankReleases(
    clean,
    [explicit, clean, saved],
    { library: new Set([saved.id]), playlist: new Set() },
    true,
  )
  const before = structuredClone(items)
  const ranked = reviewOrder(items, 'deluxe', true)
  expect(ranked.map((row) => row.track.id)).toEqual([saved.id, clean.id, explicit.id])
  expect(ranked.at(-1)).toMatchObject({ canChoose: false, explicitAlternative: true })
  expect(reviewOrder(items, 'album', false)).toEqual(ranked.slice(0, 2))
  expect(items).toEqual(before)
})
