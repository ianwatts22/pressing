import { cleanupImpact, editionDuplicates, type PlaylistSnapshot } from './consolidate'
import { preferredCopy, normalizeEdition, albumFamily } from './editions'
import { albumCredit, code, eligibleForSuggestion, isCompilation, songCredits, words } from './matcher'
import { applePlaylists, appleTracks, appleReleases, createReadSession } from './readers'
import type { Track } from './types'

function compilation(t: Track) {
  // A provider flag alone also catches artist albums with guest credits.
  return /^(?:various(?: artists)?|v a)$/.test(albumCredit(t)) && !!words(t.album)
}

function alternative(from: Track, to: Track) {
  return (
    from.id !== to.id &&
    !!code(from) &&
    code(from) === code(to) &&
    from.available &&
    from.explicit !== null &&
    !!from.seconds &&
    !!to.seconds &&
    Math.abs(from.seconds - to.seconds) <= 1 &&
    !!albumCredit(to) &&
    albumCredit(to) === songCredits(to).artist &&
    words(from.album) !== words(to.album) &&
    eligibleForSuggestion(normalizeEdition(from), normalizeEdition(to))
  )
}

function byCode(tracks: Track[]) {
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

function references(saved: Track[]) {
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

function playlistPositions(saved: Track[], lists: PlaylistSnapshot[]) {
  const { unique, repeated } = references(saved)
  const places = new Map<Track, Map<string, Set<number>>>()
  for (const { id, tracks, skippedPositions } of lists) {
    const holes = new Set(skippedPositions)
    let position = 0
    for (const track of tracks) {
      do {
        position++
      } while (holes.has(position))
      const ref = track.libraryId ?? track.id
      if (repeated.has(ref)) continue
      const source = unique.get(ref) ?? (repeated.has(track.id) ? undefined : unique.get(track.id))
      if (!source) continue
      if (track.libraryId && source.libraryId && track.libraryId !== source.libraryId) continue
      if (track.id !== source.id && track.id !== source.libraryId && source.id !== track.libraryId) continue
      const usage = places.get(source) ?? new Map<string, Set<number>>()
      const slots = usage.get(id) ?? new Set<number>()
      slots.add(position)
      usage.set(id, slots)
      places.set(source, usage)
    }
  }
  return places
}

export function compilationReview(
  saved: Track[],
  lists: PlaylistSnapshot[],
  transferId: string,
  catalog: Track[] = [],
  places = playlistPositions(saved, lists),
) {
  const library = byCode(saved)
  const options = byCode(catalog)
  const { unique, repeated } = references(saved)
  return saved
    .filter(compilation)
    .map((source) => {
      const key = code(source)
      const savedOptions = (library.get(key) ?? []).filter((t) => alternative(source, t))
      const candidates = savedOptions.length
        ? savedOptions
        : (options.get(key) ?? []).filter((t) => alternative(source, t) && !unique.has(t.id))
      const families = new Set(candidates.filter((t) => !t.isSingle).map((t) => albumFamily(t.album)))
      const ambiguous =
        families.size > 1 ||
        [source, ...candidates].some(
          (t) => repeated.has(t.id) || (!!t.libraryId && repeated.has(t.libraryId)),
        )
      const target = candidates.length && !ambiguous ? preferredCopy(candidates) : null
      const refs = places.get(source) ?? new Map<string, Set<number>>()
      return {
        source,
        target,
        transfer: refs.has(transferId),
        refs,
        status: !key
          ? 'missingCode'
          : ambiguous
            ? 'ambiguous'
            : source.explicit === null
              ? 'unknownRating'
              : !target
                ? 'unresolved'
                : savedOptions.length
                  ? 'saved'
                  : 'catalog',
      }
    })
    .sort((a, b) => Number(b.transfer) - Number(a.transfer))
}

export async function auditApple(
  developer: string,
  user: string,
  transferName: string,
  signal: AbortSignal,
  detailLimit = 0,
) {
  const session = createReadSession(signal)
  const names = await applePlaylists(developer, user, session, true)
  const matches = names.filter((t) => t.name.trim().toLowerCase() === transferName.trim().toLowerCase())
  if (matches.length !== 1) throw Error('Choose a unique transfer playlist.')
  const transfer = matches[0]!
  const library = await appleTracks(developer, user, null, () => {}, session)
  const saved = library.tracks
  const lists: PlaylistSnapshot[] = []
  let countMismatches = 0
  const pending = [transfer, ...names.filter((n) => n.id !== transfer.id)]
  async function read() {
    for (let list = pending.shift(); list; list = pending.shift()) {
      const result = await appleTracks(developer, user, list.id, () => {}, session)
      if (list.count !== undefined && list.count !== result.tracks.length + result.skipped) countMismatches++
      lists.push({ id: list.id, name: list.name, ...result })
    }
  }
  await Promise.all([read(), read()])
  const complete =
    !countMismatches && !library.skipped && !library.degradedCatalog && lists.length === names.length
  const { repeated } = references(saved)
  const groups = editionDuplicates(saved)
  const choices = groups.map((group) => ({
    group,
    keepId: preferredCopy(group).id,
    repeated: group.some((t) => repeated.has(t.id)),
  }))
  const impact = cleanupImpact(choices, lists, complete)
  // Even when playlist coverage is partial, show independently verified recording pairs for review.
  const recordingCheck = cleanupImpact(choices, [], true)
  const transferList = lists.find((p) => p.id === transfer.id)!
  const usage = playlistPositions(saved, lists)
  function positions(refs?: Map<string, Set<number>>) {
    if (!refs) return []
    return lists.filter((p) => refs.has(p.id)).map((p) => ({ name: p.name, positions: [...refs.get(p.id)!] }))
  }
  const initial = compilationReview(saved, lists, transfer.id, [], usage)
  const keys = [
    ...new Set(
      initial
        .filter((t) => t.status === 'unresolved' && t.source.explicit !== null)
        .map((t) => code(t.source)),
    ),
  ]
  const releases = await appleReleases(keys.slice(0, 500), developer, session)
  const rows = compilationReview(saved, lists, transfer.id, releases, usage)
  const affected = new Set(rows.flatMap((r) => [...r.refs.keys()]))
  return {
    library: saved.length,
    skipped: library.skipped,
    degraded: library.degradedCatalog ?? 0,
    playlists: lists.length,
    transferSize: transferList.tracks.length + transferList.skipped,
    countMismatches,
    playlistSkips: lists.reduce((n, p) => n + p.skipped, 0),
    duplicateGroups: groups.length,
    repeatedIds: repeated.size,
    impact: impact
      ? { copies: impact.copies, slots: impact.slots, playlists: impact.playlists, held: impact.held.size }
      : null,
    recordingGroups: recordingCheck ? choices.length - recordingCheck.held.size : 0,
    duplicateExamples: recordingCheck
      ? choices
          .filter((_, i) => !recordingCheck.held.has(i))
          .slice(0, detailLimit)
          .map(({ group, keepId }) => {
            const keep = group.find((t) => t.id === keepId)!
            return {
              artist: keep.artist,
              title: keep.title,
              keep: keep.album,
              keepId,
              other: group
                .filter((t) => t.id !== keepId)
                .map((t) => ({ album: t.album, id: t.id, playlists: positions(usage.get(t)) })),
            }
          })
      : [],
    compilationEntries: rows.length,
    transferEntries: rows.filter((r) => r.transfer).length,
    flagOnly: saved.filter((t) => isCompilation(t) && !compilation(t)).length,
    affectedPlaylists: affected.size,
    uncheckedCodes: Math.max(0, keys.length - 500),
    transferredSaved: rows.filter((r) => r.transfer && r.status === 'saved').length,
    transferredCatalog: rows.filter((r) => r.transfer && r.status === 'catalog').length,
    alreadySaved: rows.filter((r) => r.status === 'saved').length,
    catalogMatches: rows.filter((r) => r.status === 'catalog').length,
    unknownRatings: rows.filter((r) => r.status === 'unknownRating').length,
    ambiguous: rows.filter((r) => r.status === 'ambiguous').length,
    unresolved: rows.filter((r) => !r.target).length,
    details: rows.slice(0, detailLimit).map(({ source, target, status, transfer, refs }) => ({
      artist: source.artist,
      title: source.title,
      from: source.album,
      fromId: source.id,
      transfer,
      status,
      to: target?.album ?? null,
      toId: target?.id ?? null,
      playlists: positions(refs),
    })),
  }
}
