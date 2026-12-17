import { normalizeTrack } from './import'
import { code, compareCatalogRelease, isCompilation, plan } from './matcher'
import type { SoundCloudResult } from './soundcloud'
import type { Batch, Track } from './types'

export function cloudTracks(result: SoundCloudResult, count?: number) {
  if (result.error) throw Error(result.error)
  if (!result.rows || result.partial || (count !== undefined && result.rows.length !== count))
    throw Error('Incomplete SoundCloud playlist. Read all tracks before syncing.')
  return result.rows.map((row, index) => {
    if (!/^soundcloud:tracks:\d+$/.test(row.urn)) throw Error('Invalid SoundCloud track.')
    const missing = !row.artist && !/^.+?\s+[-–—]\s+.+$/.test(row.title)
    const track = normalizeTrack(
      { ...row, metadata_artist: missing ? 'Unknown artist' : row.artist },
      index + 1,
      'source',
    )
    return { ...track, artist: missing ? '' : track.artist, uploader: row.uploader }
  })
}

export type CloudMatch = {
  song: Track
  state: 'add' | 'present' | 'repeat' | 'review' | 'unmatched'
  reason: string
  pick?: Track
  options?: Track[]
}

// SoundCloud often lacks an album and rating. Neither field proves a recording match.
function sameVersion(song: Track, target: Track) {
  const comparison = compareCatalogRelease(song, target)
  return (
    comparison.creditsAgree &&
    !!song.seconds &&
    !!target.seconds &&
    Math.abs(song.seconds - target.seconds) <= 1 &&
    comparison.reasons.every((reason) =>
      [
        'Content rating unknown',
        'Album unconfirmed',
        'Missing album',
        'Compilation release',
        'No shared recording code',
      ].includes(reason),
    )
  )
}

export function planCloudSync(batch: Batch, decisions: Record<string, string> = {}): CloudMatch[] {
  const seen = new Set<string>()
  const additions = new Set<string>()
  const recordings = new Set<string>()
  return plan(batch).map(({ song, candidates }): CloudMatch => {
    if (!song.available) return { song, state: 'unmatched', reason: 'Unavailable or preview only' }
    if (!song.artist) return { song, state: 'unmatched', reason: 'Missing artist credit' }
    if (seen.has(song.id)) return { song, state: 'repeat', reason: 'Repeated in source' }
    seen.add(song.id)
    const options = candidates.map((c) => c.track).filter((t) => sameVersion(song, t))
    const exact = options.filter((t) => code(song) && code(t) === code(song))
    const present = exact.find((t) => t.inPlaylist)
    if (present) return { song, state: 'present', reason: 'Already in playlist', pick: present }
    if (!options.length)
      return {
        song,
        state: 'unmatched',
        reason: candidates.length ? 'Different version or length' : 'No catalog match',
      }
    const decision = options.find((t) => t.id === decisions[song.id])
    const inList = options.some((t) => t.inPlaylist)
    const clean = exact.filter((t) => !isCompilation(t))
    const owned = clean.filter((t) => t.library)
    const preferred = owned.length ? owned : clean
    const ratings = new Set(exact.map((t) => t.explicit))
    const automatic = !inList && preferred.length === 1 && ratings.size === 1 ? preferred[0] : undefined
    const pick = decision ?? automatic
    if (!pick)
      return {
        song,
        state: 'review',
        options,
        reason: inList
          ? 'Possible existing copy'
          : !exact.length
            ? 'No shared recording code'
            : !clean.length
              ? 'Compilation only'
              : 'Multiple editions',
      }
    if (pick.inPlaylist) return { song, state: 'present', reason: 'Confirmed in playlist', pick }
    if (additions.has(pick.id) || (code(pick) && recordings.has(code(pick))))
      return { song, state: 'repeat', reason: 'Already in this batch' }
    additions.add(pick.id)
    recordings.add(code(pick))
    return {
      song,
      state: 'add',
      pick,
      reason: decision ? 'Your selection' : pick.library ? 'From library' : 'Recording code and length match',
    }
  })
}
