import type { Entry } from '../convex/catalogData'
import { decideRelease, type DecisionTrack } from './index'
import { words } from '../engine/matcher'
import { isDeepStrictEqual } from 'node:util'

// Only call from the private worker with a fresh, unambiguous MusicBrainz lookup.
// Construct each field from core catalog data. No user or streaming service fields.
export async function suggestAlbum(entry: Entry, key: string, transport?: typeof fetch) {
  const { recording: r } = entry
  const releases = entry.releases.filter(
    (a) =>
      a.status === 'Official' &&
      !a.secondaryTypes.length &&
      ['Album', 'EP', 'Single'].includes(a.type ?? '') &&
      r.tracks.some((t) => t.releaseId === a.mbid),
  )
  const unique = [...new Map(releases.map((a) => [words(a.title), a])).values()]
  if (!unique.length || unique.length > 6 || r.video || r.possiblyTruncated || !r.durationMs)
    return { status: 'no_shortlist' }
  const base = {
    origin: 'licensed' as const,
    licenseId: 'musicbrainz-core-cc0',
    title: r.title,
    artist: r.artist,
    seconds: r.durationMs / 1000,
  }
  const source = { ...base, id: r.mbid, album: 'Unknown release' }
  const candidates = unique.map((a) => ({ ...base, id: a.mbid, album: a.title, albumArtist: a.artist }))
  const eligible: DecisionTrack[] = [source, ...candidates]
  const result = await decideRelease(
    { source, candidates },
    {
      provider: 'google',
      apiKey: key,
      fetch: transport,
      allowsLicense: (track, provider) =>
        provider === 'google' && eligible.some((item) => isDeepStrictEqual(item, track)),
    },
  )
  if (result.kind === 'review') return { status: result.reason }
  const release = unique.find((a) => a.mbid === result.candidateId)
  return { status: 'suggestion', album: release!.title }
}
