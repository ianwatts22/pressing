import { coveredPositions } from './coverage'
import type { Track } from './types'

export type PlaylistName = { id: string; name: string }
export type Pair = {
  apple: PlaylistName
  spotify: PlaylistName
  exact: boolean
}

const normalize = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
const baseName = (name: string) => normalize(name).replace(/\s*\(transfer\)$/, '')

function index(lists: PlaylistName[]) {
  const groups = new Map<string, PlaylistName | null>()
  for (const list of lists) {
    const key = baseName(list.name)
    if (!key || !list.id) continue
    const entry = groups.get(key)
    // Never pick one of multiple similarly named playlists for the user.
    groups.set(key, entry === undefined || entry?.id === list.id ? list : null)
  }
  return groups
}

export function suggestPairs(apple: PlaylistName[], spotify: PlaylistName[]): Pair[] {
  const destinations = index(spotify)
  const pairs: Pair[] = []
  for (const [key, source] of index(apple)) {
    const target = destinations.get(key)
    if (!source || !target) continue
    pairs.push({
      apple: source,
      spotify: target,
      exact: normalize(source.name) === normalize(target.name),
    })
  }
  return pairs.sort((a, b) => Number(b.exact) - Number(a.exact) || a.apple.name.localeCompare(b.apple.name))
}

type Snapshot = { tracks: Track[]; skipped: number }
export function comparePair(apple: Snapshot, spotify: Snapshot) {
  return {
    apple: apple.tracks.length + apple.skipped,
    spotify: spotify.tracks.length + spotify.skipped,
    skipped: apple.skipped + spotify.skipped,
    matched: coveredPositions(apple.tracks, spotify.tracks).length,
  }
}
