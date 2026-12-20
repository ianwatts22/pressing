import { planConsolidation } from './consolidate'
import { albumFamily, editionName, normalizeEdition, preferredCopy } from './editions'
import { code, compareCatalogRelease, isCompilation, words } from './matcher'
import type { Track } from './types'

export type DuplicateReview = {
  keep: Track
  others: Track[]
  tier: 'exact' | 'review'
  reason: string
}

export function references(saved: Track[]) {
  const unique = new Map<string, Track>()
  const repeated = new Set<string>()
  for (const t of saved) {
    for (const ref of new Set([t.id, t.libraryId])) {
      if (!ref) continue
      if (unique.has(ref)) repeated.add(ref)
      unique.set(ref, t)
    }
  }
  return { unique, repeated }
}

export function byCode(tracks: Track[]) {
  const index = new Map<string, Track[]>()
  for (const t of tracks) {
    const key = code(t)
    if (!key) continue
    const existing = index.get(key)
    if (existing) existing.push(t)
    else index.set(key, [t])
  }
  return index
}

// A missing rating can be reviewed, never inferred or passed on as a write candidate.
export function reviewableRecording(a: Track, b: Track) {
  if (!a.available || !b.available || !code(a) || code(a) !== code(b)) return false
  if (!a.seconds || !b.seconds || a.seconds <= 0 || b.seconds <= 0 || Math.abs(a.seconds - b.seconds) > 1)
    return false
  const match = compareCatalogRelease(normalizeEdition(a), normalizeEdition(b))
  return (
    match.creditsAgree &&
    match.reasons.every(
      (reason) =>
        reason === 'Content rating unknown' ||
        reason === 'Compilation release' ||
        reason === 'Album unconfirmed',
    )
  )
}

const plain = (text: string) => text.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ')

function repeatedEntries(tracks: Track[], repeated: Set<string>): DuplicateReview[] {
  const rows: DuplicateReview[] = []
  const entries = new Map<string, Track[]>()
  for (const t of tracks) {
    if (!t.available || (t.isrc && !repeated.has(t.id)) || !words(t.artist) || !words(t.title)) continue
    const key = JSON.stringify([
      t.isrc ? [t.id, t.isrc] : null,
      plain(t.artist),
      plain(t.title),
      plain(t.album),
      plain(t.albumArtist),
      plain(t.version),
      t.seconds,
      t.explicit,
    ])
    const group = entries.get(key)
    if (group) group.push(t)
    else entries.set(key, [t])
  }
  for (const group of entries.values()) {
    if (group.length < 2) continue
    rows.push({
      keep: group[0]!,
      others: group.slice(1),
      tier: 'review',
      reason: group[0]!.isrc
        ? 'Repeated track ID. Check whether the repeat was intentional.'
        : 'Repeated entry. No recording code to verify the version.',
    })
  }
  return rows
}

export function duplicateReview(tracks: Track[], includeRepeatedEntries = true): DuplicateReview[] {
  const { repeated } = references(tracks)
  const rows = includeRepeatedEntries ? repeatedEntries(tracks, repeated) : []
  for (const group of byCode(tracks).values()) {
    if (
      group.length < 2 ||
      group.some((t) => repeated.has(t.id) || (!!t.libraryId && repeated.has(t.libraryId)))
    )
      continue
    const keep = preferredCopy(group)
    if (isCompilation(keep) || !words(keep.album)) continue
    const others = group.filter((t) => t !== keep)
    if (!others.every((t) => reviewableRecording(keep, t))) continue
    // An unrated track must never bridge two known edits. Likewise for durations.
    const ratings = new Set(group.map((t) => t.explicit).filter((r) => r !== null))
    const lengths = group.map((t) => t.seconds!)
    const albums = new Set(
      group.filter((t) => ['Album', 'Deluxe'].includes(editionName(t))).map((t) => albumFamily(t.album)),
    )
    if (ratings.size > 1 || Math.max(...lengths) - Math.min(...lengths) > 1 || albums.size > 1) continue
    const missing = group.some((t) => t.explicit === null)
    const exact =
      !missing &&
      planConsolidation(
        group.map((t) => ({ ...t, library: true })),
        keep.id,
        [],
        true,
        false,
        true,
      ).replaceIds.length > 0
    rows.push({
      keep,
      others,
      tier: exact ? 'exact' : 'review',
      reason: exact
        ? 'Same recording code, credits, length and rating.'
        : missing
          ? 'Same recording code. Check the missing content rating.'
          : 'Same recording code. Check the credits, length and release.',
    })
  }
  return rows.sort((a, b) => Number(a.tier === 'review') - Number(b.tier === 'review'))
}
