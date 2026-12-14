import { code, plan, words } from './matcher'
import type { Track } from './types'

type Playlist = { id: string; name: string; tracks: Track[]; skipped: number }
type Change = Pick<Playlist, 'id' | 'name'> & {
  positions: number[]
  beforeIds: string[]
  afterIds: string[]
}
export type ConsolidationPlan = { changes: Change[]; blockers: string[]; replaceIds: string[] }

const stable = (id: string) => !!id.trim() && id === id.trim() && !id.startsWith('local-row-')
const canonical = (value: string) => value.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ')

// Discovery tolerates small discrepancies. A replacement preview needs positive, identical evidence.
function sameRecording(keep: Track, track: Track) {
  return (
    track.available &&
    !!code(track) &&
    code(track) === code(keep) &&
    !!words(track.artist) &&
    canonical(track.artist) === canonical(keep.artist) &&
    !!words(track.title) &&
    canonical(track.title) === canonical(keep.title) &&
    canonical(track.version) === canonical(keep.version) &&
    typeof track.explicit === 'boolean' &&
    track.explicit === keep.explicit &&
    track.seconds !== null &&
    Number.isFinite(track.seconds) &&
    track.seconds > 0 &&
    track.seconds === keep.seconds
  )
}

export function planConsolidation(
  group: Track[],
  keepId: string,
  playlists: Playlist[],
  coverageComplete: boolean,
): ConsolidationPlan {
  const blocked = (reason: string): ConsolidationPlan => ({ changes: [], blockers: [reason], replaceIds: [] })
  const byId = new Map(group.map((track) => [track.id, track]))
  const keep = byId.get(keepId)
  if (
    !keep ||
    byId.size < 2 ||
    group.length !== byId.size ||
    group.some((track) => !track.library || !stable(track.id))
  )
    return blocked('Choose a saved release from a group of distinct library tracks.')

  if (group.some((track) => !sameRecording(keep, track)))
    return blocked('Verify recording codes, availability, credits, versions, ratings and duration first.')

  // The matcher also catches edition markers that appear only in the album title.
  const row = plan({
    name: 'Consolidation',
    scope: ['preview', 'Apple Music', 'Apple Music', ''],
    source: [keep],
    destination: group,
  })[0]!
  if (row.candidates.some((candidate) => !candidate.compatible))
    return blocked('The releases have conflicting edition labels.')

  const blockers: string[] = []
  const changes: Change[] = []
  if (!coverageComplete) blockers.push('Some playlists have not been checked.')
  const seen = new Set<string>()
  for (const { id, name, tracks, skipped } of playlists) {
    if (!stable(id) || seen.has(id)) return blocked('Verify the identity of each playlist.')
    seen.add(id)
    if (skipped !== 0 || tracks.some((track) => !stable(track.id))) {
      blockers.push('Some positions are unavailable in ' + name)
      continue
    }
    const positions: number[] = []
    for (const [index, track] of tracks.entries()) {
      const saved = byId.get(track.id)
      if (!saved) continue
      if (!sameRecording(keep, track) || canonical(saved.album) !== canonical(track.album))
        return blocked('Conflicting track metadata in ' + name)
      if (track.id !== keepId) positions.push(index + 1)
    }
    if (!positions.length) continue
    const beforeIds = tracks.map((track) => track.id)
    const afterIds = beforeIds.slice()
    for (const position of positions) afterIds[position - 1] = keepId
    changes.push({ id, name, positions, beforeIds, afterIds })
  }
  const replaceIds = blockers.length ? [] : [...byId.keys()].filter((id) => id !== keepId)
  return { changes, blockers, replaceIds }
}
