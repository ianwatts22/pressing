import { editionRank, preferredCopy } from './editions'
import { isCompilation } from './matcher'
import type { PlaylistSnapshot, ConsolidationPlan } from './consolidate'
import type { Track } from './types'
import type { Release } from './releases'

export const priorities = {
  deluxe: 'Deluxe album first',
  album: 'Standard album first',
  playlist: 'Fewest playlist changes',
}
export type Priority = keyof typeof priorities

function order(track: Track, priority: Priority) {
  const rank = editionRank(track)
  return priority === 'album' && rank < 2 ? 1 - rank : rank
}

export function playlistUsage(playlists: PlaylistSnapshot[]) {
  const counts = new Map<string, number>()
  for (const list of playlists) for (const { id } of list.tracks) counts.set(id, (counts.get(id) ?? 0) + 1)
  return counts
}

// The caller separates rating changes from duplicate recordings before ranking.
export function suggestedKeeper(options: Track[], priority: Priority, counts: Map<string, number>) {
  if (priority === 'deluxe' || !options.length) return preferredCopy(options)
  return [...options].sort((a, b) => {
    const uses = (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0)
    return (
      Number(b.available) - Number(a.available) ||
      Number(isCompilation(a)) - Number(isCompilation(b)) ||
      (priority === 'playlist' ? uses : 0) ||
      order(a, priority) - order(b, priority) ||
      uses
    )
  })[0]!
}

// A different edit can be compared but must never replace an exact match.
export function reviewOrder(items: Release[], priority: Priority, compareExplicit: boolean) {
  const exact = items.filter((r) => r.canChoose)
  const remaining = items.filter((r) => !r.canChoose)
  const owned = (t: Track) => Number(t.library || t.inPlaylist)
  exact.sort(
    ({ track: a }, { track: b }) =>
      owned(b) - owned(a) ||
      (priority === 'playlist' ? Number(b.inPlaylist) - Number(a.inPlaylist) : 0) ||
      order(a, priority) - order(b, priority),
  )
  return [...exact, ...remaining.filter((r) => compareExplicit || !r.explicitAlternative)]
}

export function playlistImpact(plan: ConsolidationPlan, keepId: string, playlists: PlaylistSnapshot[]) {
  const changes = new Map(plan.changes.map((change) => [change.id, change]))
  return playlists.flatMap(({ id, name, tracks }) => {
    const kept = tracks.filter((t) => t.id === keepId).length
    const positions = changes.get(id)?.positions ?? []
    return kept || positions.length ? [{ id, name, kept, positions }] : []
  })
}
