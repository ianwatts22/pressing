import { cleanupImpact, editionDuplicates, type PlaylistSnapshot } from './consolidate'
import { preferredCopy, normalizeEdition, albumFamily } from './editions'
import { albumCredit, code, eligibleForSuggestion, isCompilation, words } from './matcher'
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
    !!from.seconds &&
    !!to.seconds &&
    Math.abs(from.seconds - to.seconds) <= 1 &&
    !!albumCredit(to) &&
    albumCredit(to) === words(to.artist.split(';')[0]!) &&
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

export function compilationReview(
  saved: Track[],
  lists: PlaylistSnapshot[],
  transferId: string,
  catalog: Track[] = [],
) {
  const library = byCode(saved)
  const options = byCode(catalog)
  const ids = new Set<string>()
  const repeated = new Set<string>()
  for (const t of saved) {
    if (ids.has(t.id)) repeated.add(t.id)
    ids.add(t.id)
  }
  const places = new Map<string, Map<string, number[]>>()
  for (const { id, tracks, skippedPositions } of lists) {
    const holes = new Set(skippedPositions)
    let position = 1
    for (const track of tracks) {
      while (holes.has(position)) position++
      for (const ref of new Set([track.id, track.libraryId])) {
        if (!ref) continue
        const usage = places.get(ref) ?? new Map<string, number[]>()
        const slots = usage.get(id) ?? []
        slots.push(position)
        usage.set(id, slots)
        places.set(ref, usage)
      }
      position++
    }
  }
  return saved
    .filter(compilation)
    .map((source) => {
      const key = code(source)
      const savedOptions = (library.get(key) ?? []).filter((t) => alternative(source, t))
      const candidates = savedOptions.length
        ? savedOptions
        : (options.get(key) ?? []).filter((t) => alternative(source, t) && !ids.has(t.id))
      const families = new Set(candidates.filter((t) => !t.isSingle).map((t) => albumFamily(t.album)))
      const ambiguous =
        families.size > 1 || repeated.has(source.id) || candidates.some((t) => repeated.has(t.id))
      const target = candidates.length && !ambiguous ? preferredCopy(candidates) : null
      const refs = new Map<string, Set<number>>()
      for (const ref of [source.id, source.libraryId]) {
        if (!ref) continue
        for (const [id, slots] of places.get(ref) ?? []) {
          const positions = refs.get(id) ?? new Set<number>()
          for (const slot of slots) positions.add(slot)
          refs.set(id, positions)
        }
      }
      return {
        source,
        target,
        transfer: refs.has(transferId),
        refs,
        status: !key
          ? 'missingCode'
          : ambiguous
            ? 'ambiguous'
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
  const pending = [transfer, ...names.filter((n) => n.id !== transfer.id)]
  async function read() {
    for (let list = pending.shift(); list; list = pending.shift()) {
      const result = await appleTracks(developer, user, list.id, () => {}, session)
      lists.push({ id: list.id, name: list.name, ...result })
    }
  }
  await Promise.all([read(), read()])
  const complete = !library.skipped && !library.degradedCatalog && lists.length === names.length
  const ids = new Set<string>()
  const repeated = new Set<string>()
  for (const t of saved) {
    if (ids.has(t.id)) repeated.add(t.id)
    ids.add(t.id)
  }
  const groups = editionDuplicates(saved)
  const choices = groups.map((group) => ({
    group,
    keepId: preferredCopy(group).id,
    repeated: group.some((t) => repeated.has(t.id)),
  }))
  const impact = cleanupImpact(choices, lists, complete)
  const initial = compilationReview(saved, lists, transfer.id)
  const keys = [...new Set(initial.filter((t) => t.status === 'unresolved').map((t) => code(t.source)))]
  const releases = await appleReleases(keys.slice(0, 500), developer, session)
  const rows = compilationReview(saved, lists, transfer.id, releases)
  const affected = new Set(rows.flatMap((r) => [...r.refs.keys()]))
  return {
    library: saved.length,
    skipped: library.skipped,
    degraded: library.degradedCatalog ?? 0,
    playlists: lists.length,
    playlistSkips: lists.reduce((n, p) => n + p.skipped, 0),
    duplicateGroups: groups.length,
    repeatedIds: repeated.size,
    impact: impact
      ? { copies: impact.copies, slots: impact.slots, playlists: impact.playlists, held: impact.held.size }
      : null,
    duplicateExamples: impact
      ? choices
          .filter((_, i) => !impact.held.has(i))
          .slice(0, detailLimit)
          .map(({ group, keepId }) => {
            const keep = group.find((t) => t.id === keepId)!
            return {
              artist: keep.artist,
              title: keep.title,
              keep: keep.album,
              keepId,
              other: group.filter((t) => t.id !== keepId).map((t) => ({ album: t.album, id: t.id })),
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
      playlists: lists
        .filter((p) => refs.has(p.id))
        .map((p) => ({ name: p.name, positions: [...refs.get(p.id)!].sort((a, b) => a - b) })),
    })),
  }
}
