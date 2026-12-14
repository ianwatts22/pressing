import { code, compareCatalogRelease, isCompilation, plan, words } from './matcher'
import { duplicates } from './audit'
import { normalizeEdition } from './editions'
import type { Track } from './types'

export type PlaylistSnapshot = {
  id: string
  name: string
  tracks: Track[]
  skipped: number
  skippedPositions?: number[]
}
type Change = Pick<PlaylistSnapshot, 'id' | 'name'> & {
  positions: number[]
  beforeIds: (string | null)[]
  afterIds: (string | null)[]
}
type Preview = { changes: Change[]; blockers: string[] }
export type ConsolidationPlan = Preview & { replaceIds: string[] }
const blocked = (reason: string): ConsolidationPlan => ({ changes: [], blockers: [reason], replaceIds: [] })

const stable = (id: string) => !!id.trim() && id === id.trim() && !id.startsWith('local-row-')
const canonical = (value: string) => value.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ')

function recordingEvidence(track: Track) {
  return (
    track.available &&
    !!code(track) &&
    !!words(track.artist) &&
    !!words(track.title) &&
    typeof track.explicit === 'boolean' &&
    track.seconds !== null &&
    Number.isFinite(track.seconds) &&
    track.seconds > 0
  )
}

// Discovery tolerates small discrepancies. A replacement preview needs positive, identical evidence.
function sameRecording(keep: Track, track: Track) {
  return (
    recordingEvidence(track) &&
    code(track) === code(keep) &&
    canonical(track.artist) === canonical(keep.artist) &&
    canonical(track.title) === canonical(keep.title) &&
    canonical(track.version) === canonical(keep.version) &&
    track.explicit === keep.explicit &&
    track.seconds === keep.seconds
  )
}

// Normalize release suffixes only during matching. Preserve the actual album name for
// rendering and for verifying playlist entries against the original saved copy.
export function editionDuplicates(saved: Track[]) {
  const originals = new Map(saved.map((track) => [track.id, track]))
  return duplicates(saved.map(normalizeEdition), 'library')
    .filter((g) => g.kind === 'sameRecording')
    .map((g) => g.tracks.map((t) => originals.get(t.id)!))
}

export function planConsolidation(
  group: Track[],
  keepId: string,
  playlists: PlaylistSnapshot[],
  coverageComplete: boolean,
  repeatedLibraryId = false,
  editionPreview = false,
): ConsolidationPlan {
  if (repeatedLibraryId) return blocked('A saved release has repeated IDs. Verify each copy before choosing.')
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
    source: [editionPreview ? normalizeEdition(keep) : keep],
    destination: editionPreview ? group.map(normalizeEdition) : group,
  })[0]!
  if (row.candidates.some((candidate) => !candidate.compatible))
    return blocked('The releases have conflicting edition labels.')

  const { changes, blockers } = previewPositions(group, keepId, playlists, coverageComplete)
  const replaceIds = blockers.length ? [] : [...byId.keys()].filter((id) => id !== keepId)
  return { changes, blockers, replaceIds }
}

function editKey(track: Track) {
  if (
    !track.library ||
    !stable(track.id) ||
    !recordingEvidence(track) ||
    !words(track.albumArtist) ||
    !words(track.album) ||
    isCompilation(track)
  )
    return null
  return JSON.stringify([track.title, track.artist, track.albumArtist, track.version].map(canonical))
}

// Clean edits can have their own recording code. Never treat them as duplicates.
function ratingPair(clean: Track, explicit: Track) {
  const key = editKey(clean)
  return (
    !!key &&
    key === editKey(explicit) &&
    clean.id !== explicit.id &&
    clean.explicit === false &&
    explicit.explicit === true &&
    Math.abs(clean.seconds! - explicit.seconds!) <= 1 &&
    !compareCatalogRelease(normalizeEdition(clean), normalizeEdition(explicit)).reasons.includes(
      'Title or version differs',
    )
  )
}

export function ratingEdits(saved: Track[]) {
  const buckets = new Map<string, Track[]>()
  const counts = new Map<string, number>()
  for (const { id } of saved) counts.set(id, (counts.get(id) ?? 0) + 1)
  for (const track of saved) {
    if (counts.get(track.id) !== 1) continue
    const key = editKey(track)
    if (!key) continue
    const group = buckets.get(key)
    if (group) group.push(track)
    else buckets.set(key, [track])
  }
  const results: Track[][] = []
  for (const group of buckets.values()) {
    const explicit = group.filter((t) => t.explicit)
    const pairs = new Map<string, Track[]>()
    for (const clean of group.filter((t) => t.explicit === false)) {
      const options = explicit.filter((e) => ratingPair(clean, e))
      if (!options.length) continue
      const key = JSON.stringify(options.map((t) => t.id))
      const tracks = pairs.get(key) ?? options
      tracks.push(clean)
      pairs.set(key, tracks)
    }
    results.push(...pairs.values())
  }
  return results
}

export function previewRatingChange(
  group: Track[],
  keepId: string,
  playlists: PlaylistSnapshot[],
  coverageComplete: boolean,
  repeatedLibraryId = false,
): ConsolidationPlan {
  const keep = group.find((t) => t.id === keepId)
  const clean = group.filter((t) => t.explicit !== true)
  if (repeatedLibraryId || new Set(group.map((t) => t.id)).size !== group.length)
    return blocked('A saved release has repeated IDs. Verify each copy before choosing.')
  if (!keep || !clean.length || clean.some((t) => !ratingPair(t, keep)))
    return blocked('Check the artist, credits, edit and duration before comparing these releases.')
  const preview = previewPositions([keep, ...clean], keepId, playlists, coverageComplete)
  return { ...preview, replaceIds: [] }
}

function previewPositions(
  group: Track[],
  keepId: string,
  playlists: PlaylistSnapshot[],
  coverageComplete: boolean,
): Preview {
  const byId = new Map(group.map((track) => [track.id, track]))
  const aliases = new Map<string, Track>()
  for (const saved of group) {
    if (!saved.libraryId) continue
    if (aliases.has(saved.libraryId)) return blocked('Conflicting library IDs.')
    aliases.set(saved.libraryId, saved)
  }
  const blockers: string[] = []
  const changes: Change[] = []
  if (!coverageComplete) blockers.push('Some playlists have not been checked.')
  const seen = new Set<string>()
  for (const { id, name, tracks, skipped, skippedPositions } of playlists) {
    if (!stable(id) || seen.has(id)) return blocked('Verify the identity of each playlist.')
    seen.add(id)
    const holes = new Set(skippedPositions)
    const size = tracks.length + skipped
    if (skipped !== 0 || holes.size) blockers.push('Some entries could not be verified in ' + name)
    if (holes.size !== skipped || [...holes].some((n) => !Number.isInteger(n) || n < 1 || n > size)) continue
    if (tracks.some((track) => !stable(track.id))) return blocked('Check the track IDs in ' + name)
    const positions: number[] = []
    const beforeIds: (string | null)[] = []
    let readable = 0
    for (let slot = 1; slot <= size; slot++) {
      if (holes.has(slot)) {
        beforeIds.push(null)
        continue
      }
      const track = tracks[readable++]!
      beforeIds.push(track.id)
      const alias = aliases.get(track.libraryId ?? track.id)
      if (alias && alias.id !== track.id) return blocked('Unverified library reference in ' + name)
      const saved = byId.get(track.id)
      if (saved && track.libraryId && saved.libraryId && track.libraryId !== saved.libraryId)
        return blocked('Conflicting library references in ' + name)
      if (!saved) continue
      if (!sameRecording(saved, track) || canonical(saved.album) !== canonical(track.album))
        return blocked('Conflicting track metadata in ' + name)
      if (track.id !== keepId) positions.push(slot)
    }
    if (!positions.length) continue
    const afterIds = beforeIds.slice()
    for (const position of positions) afterIds[position - 1] = keepId
    changes.push({ id, name, positions, beforeIds, afterIds })
  }
  return { changes, blockers }
}
