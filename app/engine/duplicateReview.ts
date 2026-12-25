import { planConsolidation } from './consolidate'
import { albumFamily, editionName, normalizeEdition, preferredCopy } from './editions'
import {
  albumCredit,
  code,
  compareCatalogRelease,
  isCompilation,
  shareWords,
  songCredits,
  words,
} from './matcher'
import type { Track } from './types'

export type DuplicateReview = {
  keep: Track
  others: Track[]
  tier: 'exact' | 'review'
  reason: string
  advice?: Advice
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
  if (
    !a.seconds ||
    !b.seconds ||
    !Number.isFinite(a.seconds) ||
    !Number.isFinite(b.seconds) ||
    a.seconds <= 0 ||
    b.seconds <= 0 ||
    Math.abs(a.seconds - b.seconds) > 1
  )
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

// Suggestions are evidence for a listener, never authorization for a replacement.
export type Advice = { choice: 'prefer' | 'keepAll'; reason: string }

export function preferredSuggestion(tracks: Track[], usage?: (t: Track) => number) {
  const originals = tracks.filter((t) => !isCompilation(t) && !/\b(remixes|reworks)\b/.test(words(t.album)))
  const candidates = originals.length ? originals : [...tracks]
  const ep = (t: Track) => Number(/ ep$/.test(words(t.album)))
  return preferredCopy(
    candidates.sort(
      (a, b) =>
        ep(b) - ep(a) ||
        (usage?.(b) ?? 0) - (usage?.(a) ?? 0) ||
        Number(!!b.releaseSlot) - Number(!!a.releaseSlot) ||
        (a.releaseSlot ?? '').localeCompare(b.releaseSlot ?? '') ||
        a.id.localeCompare(b.id),
    ),
  )
}

export function creditedArtist(track: Track) {
  const artist = albumCredit(track)
  if (!artist) return false
  if (artist === songCredits(track).artist) return true
  // Apple can reorder joint credits or list additional performers on the album.
  const names = (text: string) =>
    text
      .split(/;|,\s+|\s+&\s+/)
      .map(words)
      .filter(Boolean)
  const album = names(track.albumArtist)
  const song = names(track.artist)
  return (
    album.length > 0 &&
    song.length > 0 &&
    (song.every((name) => album.includes(name)) || album.every((name) => song.includes(name)))
  )
}

export function differentMix(group: Track[]) {
  const mixed = (t: Track) =>
    /\b(?:mixed by|continuous mix|dj mix|mixed|gapless)\b/.test(
      words(t.album + ' ' + t.version + ' ' + t.title),
    )
  const first = group[0]!
  return (
    group.some(mixed) && group.some((t) => words(t.album) !== words(first.album) || mixed(t) !== mixed(first))
  )
}

export function reviewAdvice(keep: Track, others: Track[]): Advice {
  const leave = (reason: string): Advice => ({ choice: 'keepAll', reason })
  const group = [keep, ...others]
  if (
    !others.length ||
    isCompilation(keep) ||
    group.some((t) => !t.id.trim() || t.id.startsWith('local-row-') || !words(t.album)) ||
    new Set(group.map((t) => t.id)).size !== group.length ||
    !others.every((t) => reviewableRecording(keep, t))
  )
    return leave('Not enough evidence to pick one recording.')
  const ratings = new Set(group.map((t) => t.explicit))
  if (ratings.size > 1)
    return leave('Some copies have a content rating and others don’t. Preserve all versions.')
  const times = group.map((t) => t.seconds!)
  if (Math.max(...times) - Math.min(...times) > 1)
    return leave('The runtimes differ by more than one second.')
  const families = new Set(
    group.filter((t) => ['Album', 'Deluxe'].includes(editionName(t))).map((t) => albumFamily(t.album)),
  )
  if (families.size > 1) return leave('More than one artist album fits.')
  if (differentMix(group)) return leave('A DJ mix can have different transitions. Preserve both versions.')
  if (
    group.some((t) =>
      /\b(?:re recorded|rerecorded|taylors version|remaster(?:ed)?|re recording)\b/.test(words(t.album)),
    ) &&
    !others.every((t) => words(keep.album) === words(t.album))
  )
    return leave('These releases may use different masters.')
  if (keep.explicit === null && group.some((t) => !t.releaseSlot && !(t.barcode && t.barcodeSlot)))
    return leave('Both the content rating and some release details are missing.')
  if (!creditedArtist(keep)) return leave('The album artist could not be verified.')
  const why = keep.explicit === null ? 'Ratings are unlisted.' : 'Ratings match.'
  const time = Math.max(...times) === Math.min(...times) ? 'identical runtimes' : 'runtimes within one second'
  return {
    choice: 'prefer',
    reason: 'Matching recording code, credits and version, with ' + time + '. ' + why,
  }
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

export const duplicateReview = shareWords(function duplicateReview(
  tracks: Track[],
  includeRepeatedEntries = true,
  usage?: (t: Track) => number,
): DuplicateReview[] {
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
      !differentMix(group) &&
      planConsolidation(
        group.map((t) => ({ ...t, library: true })),
        keep.id,
        [],
        true,
        false,
        true,
      ).replaceIds.length > 0
    const pick = exact ? keep : preferredSuggestion(group, usage)
    const rest = group.filter((t) => t !== pick)
    rows.push({
      keep: pick,
      others: rest,
      advice: exact ? undefined : reviewAdvice(pick, rest),
      tier: exact ? 'exact' : 'review',
      reason: exact
        ? 'Same recording code, credits, length and rating.'
        : missing
          ? 'Same recording code. Check the missing content rating.'
          : 'Same recording code. Check the credits, length and release.',
    })
  }
  return rows.sort((a, b) => Number(a.tier === 'review') - Number(b.tier === 'review'))
})
