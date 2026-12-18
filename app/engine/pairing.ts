import { coveredPositions } from './coverage'
import { code } from './matcher'
import type { Track } from './types'

export type PlaylistName = {
  id: string
  name: string
  sharedId?: string
  count?: number
  tracks?: Track[]
}
export type Pair = {
  apple: PlaylistName
  spotify: PlaylistName
  exact: boolean
  evidence?: 'recordings' | 'format'
  matched?: number
}

const normalize = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
const baseName = (name: string) => normalize(name).replace(/\s*\(transfer\)$/, '')
const key = (name: string) => baseName(name).replace(/([\p{L}\p{N}])\s*[-–—_·/]+\s*(?=[\p{L}\p{N}])/gu, '$1 ')

function index(lists: PlaylistName[]) {
  const groups = new Map<string, PlaylistName | null>()
  for (const list of lists) {
    const name = key(list.name)
    if (!name) continue
    const entry = groups.get(name)
    groups.set(name, entry === undefined ? list : null)
  }
  return groups
}

type Complete = PlaylistName & { tracks: Track[] }
function complete(list: PlaylistName): list is Complete {
  return !!list.tracks && (list.count === undefined || list.tracks.length === list.count)
}

function recordings(list: Complete) {
  return new Set(
    list.tracks
      .filter((t) => t.available && t.seconds)
      .map(code)
      .filter(Boolean),
  )
}

// Renames need at least three distinct recordings and 70% of the longer list.
// Reserve all plausible IDs so a tie never falls back to the name alone.
function byContent(apple: PlaylistName[], spotify: PlaylistName[]) {
  const destinations = new Map<string, Complete[]>()
  for (const list of spotify.filter(complete)) {
    for (const id of recordings(list)) {
      const entries = destinations.get(id) ?? []
      entries.push(list)
      destinations.set(id, entries)
    }
  }
  const counts = new Map<PlaylistName, number>()
  const pairs: Pair[] = []
  for (const a of apple.filter(complete)) {
    const candidates = new Map<Complete, number>()
    for (const id of recordings(a)) {
      for (const s of destinations.get(id) ?? []) candidates.set(s, (candidates.get(s) ?? 0) + 1)
    }
    for (const [s, hits] of candidates) {
      const min = 0.7 * Math.max(a.tracks.length, s.tracks.length)
      if (hits < 3 || Math.min(a.tracks.length, s.tracks.length) < min) continue
      const matched = coveredPositions(a.tracks, s.tracks)
      if (matched.length < min || new Set(matched.map((i) => code(a.tracks[i - 1]!))).size < 3) continue
      pairs.push({
        apple: a,
        spotify: s,
        exact: normalize(a.name) === normalize(s.name),
        evidence: 'recordings',
        matched: matched.length,
      })
      for (const list of [a, s]) counts.set(list, (counts.get(list) ?? 0) + 1)
    }
  }
  return {
    counts,
    pairs: pairs.filter((p) => counts.get(p.apple) === 1 && counts.get(p.spotify) === 1),
  }
}

function unique(lists: PlaylistName[]) {
  const byId = new Map<string, PlaylistName | null>()
  for (const list of lists) {
    if (!list.id || !baseName(list.name)) continue
    byId.set(list.id, byId.has(list.id) ? null : { ...list })
  }
  return [...byId.values()].filter((list): list is PlaylistName => !!list)
}

const size = (list: PlaylistName) => list.count ?? list.tracks?.length
function difference(pair: Pair) {
  const a = size(pair.apple),
    s = size(pair.spotify)
  return a === undefined || s === undefined ? 2 : Math.abs(a - s) / Math.max(a, s, 1)
}
const priority = (p: Pair) =>
  p.evidence === 'recordings' ? 0 : p.exact ? 1 : p.evidence === 'format' ? 3 : 2

export function suggestPairs(
  apple: PlaylistName[],
  spotify: PlaylistName[],
  selection?: { apple: Set<string>; spotify: Set<string> },
): Pair[] {
  const sources = unique(apple)
  const targets = unique(spotify)
  const { counts, pairs } = byContent(sources, targets)
  // Explicit picks can resolve duplicate names, but never break a recording tie.
  function addNames(left: PlaylistName[], right: PlaylistName[]) {
    const destinations = index(right)
    for (const [name, source] of index(left)) {
      const target = destinations.get(name)
      if (!source || !target || counts.has(source) || counts.has(target)) continue
      if (source.tracks && target.tracks) continue
      const pair: Pair = {
        apple: source,
        spotify: target,
        exact: normalize(source.name) === normalize(target.name),
      }
      if (baseName(source.name) !== baseName(target.name)) pair.evidence = 'format'
      pairs.push(pair)
      counts.set(source, 1)
      counts.set(target, 1)
    }
  }
  if (selection)
    addNames(
      sources.filter((l) => selection.apple.has(l.id)),
      targets.filter((l) => selection.spotify.has(l.id)),
    )
  addNames(sources, targets)
  return pairs.sort(
    (a, b) =>
      priority(a) - priority(b) ||
      (b.matched ?? 0) - (a.matched ?? 0) ||
      difference(a) - difference(b) ||
      a.apple.name.localeCompare(b.apple.name),
  )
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
