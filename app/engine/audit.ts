import { albumCredit, code, isCompilation, plan, shareWords, words } from './matcher'
import type { Candidate, Track } from './types'

export type AuditStatus = 'matched' | 'compilation' | 'version' | 'libraryOnly' | 'missing' | 'uncertain'
export type AuditRow = {
  source: Track
  status: AuditStatus
  target?: Track
  alternative?: Track
  reason: string
}
export type Duplicate = {
  scope: 'library' | 'playlist'
  kind: 'sameId' | 'sameRecording'
  tracks: Track[]
}
export type AuditReport = {
  counts: Record<AuditStatus, number>
  rows: AuditRow[]
  duplicates: Duplicate[]
}

// The audit checks the contents of each snapshot. A proposed add or a remembered
// preference is not evidence of what the listener has in a particular collection.
function compare(source: Track[], destination: Track[]) {
  return plan({ name: 'Audit', scope: ['audit', 'Spotify', 'Apple Music', ''], source, destination })
}

function groups(tracks: Track[], key: (track: Track) => string) {
  const result = new Map<string, Track[]>()
  for (const track of tracks) {
    const id = key(track)
    if (!id) continue
    const group = result.get(id)
    if (group) group.push(track)
    else result.set(id, [track])
  }
  return result
}

export function duplicates(tracks: Track[], scope: Duplicate['scope']) {
  const results: Duplicate[] = []
  const ids = groups(tracks, (t) => (t.id.startsWith('local-row-') ? '' : t.id))
  const releases = []
  for (const copies of ids.values()) {
    if (copies.length > 1) results.push({ scope, kind: 'sameId', tracks: copies })
    releases.push(copies[0]!)
  }
  // Count repeated IDs separately. Conflicting versions can share a faulty ISRC.
  for (const editions of groups(releases, code).values()) {
    if (editions.length < 2) continue
    const durations = editions.flatMap((t) => (t.seconds ? [t.seconds] : []))
    if (Math.max(...durations) - Math.min(...durations) > 3) continue
    const rows = compare(editions, editions)
    if (rows.every((row) => row.candidates.every((c) => c.compatible)))
      results.push({ scope, kind: 'sameRecording', tracks: editions })
  }
  return results
}

function matchingDetails(source: Track, track: Track) {
  return (
    source.available &&
    track.available &&
    !!albumCredit(source) &&
    words(source.albumArtist) === words(track.albumArtist) &&
    words(source.artist) === words(track.artist) &&
    words(source.title) === words(track.title) &&
    !!source.seconds &&
    !!track.seconds &&
    Math.abs(source.seconds - track.seconds) <= 1
  )
}

export function sameAlbum(source: Track, track: Track) {
  const album = words(source.album)
  if (!album || album !== words(track.album)) return false
  // Providers can disagree on the compilation tag even on the artist's own album.
  if (isCompilation(source) !== isCompilation(track)) {
    return (
      source.explicit !== null &&
      source.explicit === track.explicit &&
      matchingDetails(source, track) &&
      !isCompilation({ ...source, compilation: false }) &&
      !isCompilation({ ...track, compilation: false })
    )
  }
  const a = albumCredit(source)
  const b = albumCredit(track)
  return !a || !b || a === b
}

function original(source: Track, candidates: Candidate[]) {
  return candidates.find((c) => c.compatible && sameAlbum(source, c.track))
}

// A missing rating can hide a second conflict. Rank only within unresolved
// candidates and never infer a clean edit from an absent rating.
function ratingOnly(source: Track, { track, reasons }: Candidate) {
  return (
    source.explicit === false &&
    track.explicit === null &&
    reasons.length === 1 &&
    reasons[0] === 'Content rating unknown' &&
    sameAlbum(source, track) &&
    matchingDetails(source, track)
  )
}

function reviewReason(source: Track, candidate: Candidate) {
  const { track, reasons } = candidate
  if (ratingOnly(source, candidate))
    return 'Recording code and release agree. Verify the missing content rating.'
  const checks = reasons.filter(
    (r) =>
      r !== 'Content rating unknown' &&
      !(r === 'No shared recording code' && reasons.includes('Recording codes differ')),
  )
  if (reasons.includes('Content rating unknown')) {
    if (!checks.length && !sameAlbum(source, track)) checks.push('Check the album edition')
    if (!checks.length && words(source.artist) !== words(track.artist)) checks.push('Check artist credits')
    checks.push('Content rating unknown')
  }
  return checks.join(' · ') || 'Check this release'
}

// A named remix can have its own ISRC and title. Strip only a marked suffix
// for a review hint, never for confirming a recording.
const versionSuffix =
  /(?:\s+[-–—]\s+|\s*[([])[^()\[\]]*\b(?:remix|mix|dub|edit|live|acoustic|remaster(?:ed)?|instrumental)\b[^()\[\]]*[)\]]?$/i

function versionKey(track: Track) {
  const title = words(track.title.replace(versionSuffix, ''))
  const artist = words(track.artist)
  return title && artist ? JSON.stringify([artist, title]) : ''
}

function classify(
  source: Track,
  library: Candidate[],
  playlist: Candidate[] | undefined,
  versions: Map<string, Track[]>,
): AuditRow {
  const candidates = playlist ?? library
  const collection = playlist ? 'playlist' : 'library'
  const exact = original(source, candidates)
  if (exact)
    return {
      source,
      status: 'matched',
      target: exact.track,
      reason:
        isCompilation(source) !== isCompilation(exact.track)
          ? 'Recording, album, credits and runtime match. Services disagree on the compilation tag.'
          : 'Recording and album match',
    }

  if (!candidates.length) {
    const variant = versions
      .get(versionKey(source))
      ?.find((track) => words(track.title) !== words(source.title))
    if (variant)
      return {
        source,
        status: 'version',
        target: variant,
        alternative: original(source, library)?.track,
        reason: 'Similar title with a different version label',
      }
  }

  if (playlist && !playlist.length) {
    const copy = original(source, library) ?? library.find((c) => c.compatible)
    if (copy)
      return {
        source,
        status: 'libraryOnly',
        target: copy.track,
        reason: 'Recording in the library. No candidate found in this playlist.',
      }
    if (library.length)
      return {
        source,
        status: 'uncertain',
        target: library[0]!.track,
        reason: 'No candidate in this playlist. Check this different library copy.',
      }
  }

  const closest =
    candidates.find((c) => c.compatible) ?? candidates.find((c) => ratingOnly(source, c)) ?? candidates[0]
  if (!closest)
    return { source, status: 'missing', reason: 'No candidate found in the Apple Music tracks checked' }

  const target = closest.track
  const alternative = playlist ? original(source, library)?.track : undefined
  const row = { source, target, alternative }
  const reasons = closest.reasons
  if (closest.compatible) {
    if (reasons.includes('Compilation release') && source.album && target.album && !isCompilation(source)) {
      if (words(source.album) === words(target.album) && !isCompilation({ ...target, compilation: false }))
        return {
          ...row,
          status: 'uncertain',
          reason: 'Album titles match. Check the credits and conflicting compilation tag.',
        }
      return {
        ...row,
        status: 'compilation',
        reason:
          albumCredit(target) === 'various artists'
            ? `The ${collection} has the same recording on an album credited to Various Artists`
            : `The ${collection} has the same recording on a possible compilation`,
      }
    }
    return { ...row, status: 'uncertain', reason: 'Same recording code. Check the album edition.' }
  }

  const version = reasons.find(
    (r) => r === 'Explicit and clean versions differ' || r === 'Title or version differs',
  )
  if (version && !reasons.includes('Artist differs') && !reasons.includes('Featured artists differ'))
    return { ...row, status: 'version', reason: version }
  return { ...row, status: 'uncertain', reason: reviewReason(source, closest) }
}

export const audit = shareWords(function audit(
  source: Track[],
  library: Track[],
  playlist?: Track[],
): AuditReport {
  const counts = { matched: 0, compilation: 0, version: 0, libraryOnly: 0, missing: 0, uncertain: 0 }
  const inPlaylist = playlist && compare(source, playlist)
  const versions = groups(playlist ?? library, versionKey)
  const rows = compare(source, library).map(({ song, candidates }, i) => {
    const row = classify(song, candidates, inPlaylist?.[i]?.candidates, versions)
    counts[row.status]++
    return row
  })
  return {
    counts,
    rows,
    duplicates: [...duplicates(library, 'library'), ...(playlist ? duplicates(playlist, 'playlist') : [])],
  }
})
