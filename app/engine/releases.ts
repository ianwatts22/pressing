import { sameAlbum } from './audit'
import { albumCredit, code, identity, isCompilation, compareCatalogRelease, words } from './matcher'
import type { Track } from './types'

export type Collection = { library: Set<string>; playlist: Set<string> }

export function rankReleases(source: Track, tracks: Track[], collection: Collection) {
  const destination = tracks.map((track) => ({
    ...track,
    library: collection.library.has(track.id),
    inPlaylist: collection.playlist.has(track.id),
  }))
  const sourceArtist = words(source.artist.split(/;|\s+(?:feat(?:uring)?|ft)\.?\s+/i)[0]!)
  const releases = destination.map((track) => {
    const { compatible, reasons, creditsAgree } = compareCatalogRelease(source, track)
    const album = sameAlbum(source, track)
    const credited = !!albumCredit(track) && [sourceArtist, albumCredit(source)].includes(albumCredit(track))
    const compilation = isCompilation(track) && !album
    const canChoose =
      compatible &&
      creditsAgree &&
      source.available &&
      credited &&
      !!words(track.album) &&
      !compilation &&
      !!source.seconds &&
      !!track.seconds &&
      source.explicit !== null &&
      !isCompilation(source)
    const conflict =
      !track.available ||
      reasons.some((r) =>
        [
          'Explicit and clean versions differ',
          'Artist differs',
          'Featured artists differ',
          'Title or version differs',
          'Length differs by more than 3 seconds',
        ].includes(r),
      )
    const tier = canChoose ? (album ? 0 : 1) : compilation ? 4 : conflict ? 3 : 2
    const label = canChoose
      ? album
        ? 'Same recording and album'
        : 'Same recording · different album'
      : compilation
        ? 'Possible compilation'
        : reasons.filter((r) => r !== 'Album unconfirmed' && r !== 'No shared recording code').join(' · ') ||
          'Check credits, recording code and duration'
    return { track, canChoose, tier, label, credited }
  })
  return releases.sort(
    (a, b) =>
      a.tier - b.tier ||
      Number(b.credited) - Number(a.credited) ||
      Number(b.track.inPlaylist) - Number(a.track.inPlaylist) ||
      Number(b.track.library) - Number(a.track.library) ||
      a.track.id.localeCompare(b.track.id),
  )
}

export type Release = ReturnType<typeof rankReleases>[number]

// Only Apple catalog data goes into these device-specific fingerprints. Membership
// is checked separately on every audit and never forms part of a saved choice.
export async function releaseKeys(market: string, releases: Release[], seed: string) {
  const eligible = releases.filter((r) => r.canChoose)
  const first = eligible[0]?.track
  if (!first || !code(first) || !seed) return null
  const digest = async (parts: unknown[]) => {
    const bytes = new TextEncoder().encode(JSON.stringify(['apple-choice-v1', seed, market, ...parts]))
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join('')
  }
  const key = await digest(['recording', code(first), first.explicit, words(first.version)])
  const choices = new Map(
    await Promise.all(
      eligible.map(async ({ track }) => [track.id, await digest(['release', identity(track)])] as const),
    ),
  )
  return { key, choices }
}
