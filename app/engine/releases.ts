import { albumFamily, editionName, editionRank, normalizeEdition } from './editions'
import { sameAlbum } from './audit'
import { albumCredit, code, identity, isCompilation, compareCatalogRelease, words } from './matcher'
import type { Track } from './types'

export type Collection = {
  library: Set<string>
  playlist: Set<string>
  savedIds?: ReadonlyMap<string, Set<string>>
}

export function appleCollection(library: Track[], playlist: Track[] = []): Collection {
  const savedIds = new Map<string, Set<string>>()
  for (const track of library) {
    const key = code(track)
    if (!key || !/^\d+$/.test(track.id)) continue
    const ids = savedIds.get(key) ?? new Set<string>()
    ids.add(track.id)
    savedIds.set(key, ids)
  }
  return {
    library: new Set(library.map((t) => t.id)),
    playlist: new Set(playlist.map((t) => t.id)),
    savedIds,
  }
}

export function rankReleases(source: Track, tracks: Track[], collection: Collection, preferEditions = false) {
  const destination = tracks.map((track) => ({
    ...track,
    library: collection.library.has(track.id),
    inPlaylist: collection.playlist.has(track.id),
  }))
  const sourceArtist = words(source.artist.split(/;|\s+(?:feat(?:uring)?|ft)\.?\s+/i)[0]!)
  const sourceIsAlbum = ['Album', 'Deluxe'].includes(editionName(source))
  const releases = destination.map((track) => {
    const { compatible, reasons, creditsAgree, recording } = compareCatalogRelease(
      preferEditions ? normalizeEdition(source) : source,
      preferEditions ? normalizeEdition(track) : track,
    )
    const album = sameAlbum(source, track)
    const sameCode = !!code(track) && code(source) === code(track)
    const credited = !!albumCredit(track) && [sourceArtist, albumCredit(source)].includes(albumCredit(track))
    const compilation = isCompilation(track) && !album
    const unrelatedAlbum =
      preferEditions &&
      sourceIsAlbum &&
      ['Album', 'Deluxe'].includes(editionName(track)) &&
      albumFamily(source.album) !== albumFamily(track.album)
    const canChoose =
      !unrelatedAlbum &&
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
    const explicitAlternative =
      preferEditions &&
      source.explicit === false &&
      track.explicit === true &&
      source.available &&
      track.available &&
      creditsAgree &&
      credited &&
      !isCompilation(track) &&
      !!words(track.album) &&
      !!code(track) &&
      !!code(source) &&
      !!source.seconds &&
      !!track.seconds &&
      Math.abs(source.seconds - track.seconds) <= 2 &&
      reasons.every((reason) =>
        [
          'Explicit and clean versions differ',
          'Recording codes differ',
          'No shared recording code',
          'Album unconfirmed',
        ].includes(reason),
      )
    const tier = preferEditions
      ? explicitAlternative
        ? editionRank(track) - 5
        : canChoose
          ? editionRank(track)
          : compilation
            ? 8
            : conflict
              ? 7
              : 6
      : canChoose
        ? album
          ? 0
          : 1
        : compilation
          ? 4
          : conflict
            ? 3
            : 2
    const label = canChoose
      ? album
        ? 'Same recording and album'
        : 'Same recording · different album'
      : compilation
        ? 'Possible compilation'
        : unrelatedAlbum && compatible && creditsAgree
          ? 'Same recording · check different album'
          : reasons
              .filter((r) => r !== 'Album unconfirmed' && r !== 'No shared recording code')
              .join(' · ') || 'Check credits, recording code and duration'
    const description = explicitAlternative
      ? 'Explicit edit · review audio change'
      : preferEditions && canChoose
        ? editionName(track) + ' · ' + label
        : label
    return {
      track,
      canChoose,
      tier,
      label: description,
      credited,
      recording,
      album,
      sameCode,
      explicitAlternative,
    }
  })
  return releases.sort(
    (a, b) =>
      a.tier - b.tier ||
      Number(b.sameCode) - Number(a.sameCode) ||
      Number(b.album) - Number(a.album) ||
      Number(!!b.recording) - Number(!!a.recording) ||
      Number(b.track.available) - Number(a.track.available) ||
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
  const recording = releases.find((r) => r.recording)?.recording
  if (!recording || !seed) return null
  const digest = async (parts: unknown[]) => {
    const bytes = new TextEncoder().encode(JSON.stringify(['apple-choice-v1', seed, market, ...parts]))
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join('')
  }
  const key = await digest(['recording', recording])
  const eligible = releases.filter((r) => r.canChoose && r.recording === recording)
  const choices = new Map(
    await Promise.all(
      eligible.map(async ({ track }) => [track.id, await digest(['release', identity(track)])] as const),
    ),
  )
  return { key, choices }
}
