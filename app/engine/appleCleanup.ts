import {
  optionalCopy,
  unratedMatch,
  confirmsEdition,
  compatible,
  type VerifiedPair,
  type Inventory,
} from './cleanupBatch'
import type { AppleInventory } from './readers'
import { alternateEditions, currentCredit } from './compilationSearch'
import { playlistRecovery, type RecoveryProposal } from './playlistRecovery'
import { cleanupImpact, editionDuplicates, type PlaylistSnapshot } from './consolidate'
import { albumFamily, editionName, preferredCopy } from './editions'
import { albumCredit, code, isCompilation, songCredits, words } from './matcher'
import {
  catalogArt,
  applePlaylists,
  appleTracks,
  appleReleases,
  searchAppleReleases,
  createReadSession,
} from './readers'
import {
  byCode,
  creditedArtist,
  differentMix,
  duplicateReview,
  reviewableRecording,
  references,
  reviewAdvice,
  preferredSuggestion,
} from './duplicateReview'
import type { Track } from './types'

function compilation(t: Track) {
  // A provider flag alone also catches artist albums with guest credits.
  return /^(?:various(?: artists)?|v a)$/.test(albumCredit(t)) && !!words(t.album)
}

function possibleArtistRelease(source: Track, choice: Track) {
  return (
    source.id !== choice.id &&
    creditedArtist(choice) &&
    !isCompilation(choice) &&
    !!words(choice.album) &&
    words(source.album) !== words(choice.album) &&
    reviewableRecording(source, choice)
  )
}

function confirmedCredit(source: Track, choice: Track) {
  return (
    source.explicit !== null &&
    choice.explicit === source.explicit &&
    albumCredit(choice) === songCredits(choice).artist &&
    !differentMix([source, choice])
  )
}

function competingAlbums(candidates: Track[], reviewing: boolean) {
  const releases = candidates.filter((t) => !t.isSingle)
  if (!reviewing) return releases
  // A title track alone is not evidence of a single. Only disregard labeled
  // singles and EPs for review alongside a full album.
  const albums = releases.filter((t) => {
    const suffix = /\s(?:[-–—]\s+|[(\[])(ep|single)[)\]]?\s*$/i.exec(t.album)?.[1]?.toLowerCase()
    return suffix !== 'ep' && (suffix !== 'single' || t.isSingle === false)
  })
  return albums.some((t) => ['Album', 'Deluxe'].includes(editionName(t))) ? albums : releases
}

function uniqueRelease(
  source: Track,
  candidates: Track[],
  repeated: Set<string>,
  usage?: (t: Track) => number,
) {
  const albums = competingAlbums(candidates, !!usage)
  const families = new Set(albums.map((t) => albumFamily(t.album)))
  const ratings = new Set(candidates.map((t) => t.explicit).filter((r) => r !== null))
  const ambiguous =
    families.size > 1 ||
    ratings.size > 1 ||
    [source, ...candidates].some((t) => repeated.has(t.id) || (!!t.libraryId && repeated.has(t.libraryId)))
  const target =
    !candidates.length || ambiguous
      ? null
      : usage
        ? preferredSuggestion(candidates, usage)
        : preferredCopy(candidates)
  return { ambiguous, target }
}

function releaseGap(source: Track, options: Track[]) {
  if (!code(source)) return 'missingCode'
  if (!source.available || !source.seconds || source.seconds <= 0 || !Number.isFinite(source.seconds))
    return 'incompleteSource'
  const artistCopies = options.filter(
    (t) => t.available && t.id !== source.id && !isCompilation(t) && words(t.album) !== words(source.album),
  )
  if (!artistCopies.length) return 'noArtistReleaseFound'
  const credited = artistCopies.filter((t) => words(t.album) && creditedArtist(t))
  if (!credited.length) return 'albumCreditUnverified'
  if (
    source.explicit !== null &&
    credited.every((t) => t.explicit !== null && t.explicit !== source.explicit)
  )
    return 'differentRating'
  return 'recordingUnverified'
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
      const owned = library.get(key) ?? []
      const found = (options.get(key) ?? []).filter((t) => !unique.has(t.id))
      const reviewSaved = owned.filter((t) => possibleArtistRelease(source, t))
      const savedOptions = reviewSaved.filter((t) => confirmedCredit(source, t))
      const reviewFound = savedOptions.length ? [] : found.filter((t) => possibleArtistRelease(source, t))
      const candidates = savedOptions.length
        ? savedOptions
        : reviewFound.filter((t) => confirmedCredit(source, t))
      const { target, ambiguous } = uniqueRelease(source, candidates, repeated)
      const useSaved = ambiguous ? savedOptions.length > 0 : reviewSaved.length > 0
      const reviewOptions = target ? [] : useSaved ? reviewSaved : reviewFound
      const proposal = uniqueRelease(source, reviewOptions, repeated, (t) => places.get(t)?.size ?? 0)
      // An unrated copy must not connect known edits or incompatible runtimes.
      const releases = [...owned, ...found]
      const evidence = releases.filter(
        (t) =>
          t.available &&
          t.seconds &&
          songCredits(t).artist === songCredits(source).artist &&
          songCredits(t).title === songCredits(source).title,
      )
      const durations = evidence.map((t) => t.seconds!)
      const ratings = new Set(evidence.map((t) => t.explicit).filter((r) => r !== null))
      const conflict = ratings.size > 1 || Math.max(...durations) - Math.min(...durations) > 1
      const reviewBlocked = proposal.ambiguous || (reviewOptions.length > 0 && conflict)
      const reviewTarget = reviewBlocked ? null : proposal.target
      const inconsistentRatings = new Set(evidence.map((t) => t.explicit)).size > 1
      const refs = places.get(source) ?? new Map<string, Set<number>>()
      return {
        source,
        target,
        reviewTarget,
        gap:
          target || reviewTarget
            ? null
            : ambiguous || reviewBlocked
              ? 'ambiguous'
              : releaseGap(source, releases),
        advice: reviewTarget
          ? inconsistentRatings
            ? {
                choice: 'keepAll' as const,
                reason: 'Some copies have a content rating and others don’t. Preserve all versions.',
              }
            : reviewAdvice(reviewTarget, [source, ...reviewOptions.filter((t) => t !== reviewTarget)])
          : undefined,
        reviewOrigin: reviewTarget ? (useSaved ? 'saved' : 'catalog') : null,
        transfer: refs.has(transferId),
        refs,
        status: !key
          ? 'missingCode'
          : ambiguous || (!target && reviewBlocked)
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

export function libraryGroups(saved: Track[]) {
  const { repeated } = references(saved)
  const groups = editionDuplicates(saved).filter((group) => !differentMix(group))
  const choices = groups.map((group) => ({
    group,
    keepId: preferredCopy(group).id,
    repeated: group.some((t) => repeated.has(t.id)),
  }))
  const recordingCheck = cleanupImpact(choices, [], true)
  return { repeated, groups, choices, recordingCheck }
}

export async function auditApple(
  developer: string,
  user: string,
  transferName: string | null,
  signal: AbortSignal,
  detailLimit = 0,
  related?: (tracks: Track[]) => Promise<Map<string, string[]>>,
  inspect?: (inventory: Inventory, proposals: VerifiedPair[], reasons: Map<string, string>) => Promise<void>,
) {
  const deadline = Date.now() + 410000
  const inventory: AppleInventory | undefined = inspect ? { rows: new Map(), writable: new Set() } : undefined
  const session = createReadSession(signal, inventory)
  const names = await applePlaylists(developer, user, session, true)
  const matches = names.filter(
    (t) => t.name.trim().toLowerCase() === (transferName ?? 'liked (transfer)').trim().toLowerCase(),
  )
  if (transferName !== null && matches.length !== 1) throw Error('Choose a unique transfer playlist.')
  const transfer = matches.length === 1 ? matches[0] : undefined
  const library = await appleTracks(developer, user, null, () => {}, session)
  const saved = library.tracks
  const lists: PlaylistSnapshot[] = []
  let countMismatches = 0
  const pending = transfer ? [transfer, ...names.filter((n) => n.id !== transfer.id)] : [...names]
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
  const { repeated, groups, choices, recordingCheck } = libraryGroups(saved)
  const impact = cleanupImpact(choices, lists, complete)
  const transferList = lists.find((p) => p.id === transfer?.id)
  const usage = playlistPositions(saved, lists)
  function positions(refs?: Map<string, Set<number>>) {
    if (!refs) return []
    return lists.filter((p) => refs.has(p.id)).map((p) => ({ name: p.name, positions: [...refs.get(p.id)!] }))
  }
  const review = duplicateReview(saved, false, (t) => usage.get(t)?.size ?? 0).filter(
    (row) => row.tier === 'review',
  )
  const initial = compilationReview(saved, lists, transfer?.id ?? '', [], usage)
  const keys = [
    ...new Set(
      [
        ...initial.filter((t) => t.status === 'unresolved'),
        ...initial.filter((t) => t.status === 'unknownRating' && !t.reviewTarget),
      ].map((t) => code(t.source)),
    ),
  ]
  const releases = await appleReleases(keys.slice(0, 500), developer, session)
  const baseline = compilationReview(saved, lists, transfer?.id ?? '', releases, usage)
  const resolved = (r: (typeof baseline)[number]) => !!r.target || r.advice?.choice === 'prefer'
  const gaps = baseline.filter((r) => !resolved(r)).map((r) => r.source)
  const lookup = gaps.filter((t) => code(t) && t.available && t.seconds)
  let links = new Map<string, string[]>()
  const aliases: Track[] = []
  let partialAliases = false
  if (related && lookup.length) {
    try {
      links = await related(lookup)
      const aliasCodes = [...new Set([...links.values()].flat())].filter(
        (k) => !keys.slice(0, 500).includes(k),
      )
      partialAliases = aliasCodes.length > 100 || new Set(lookup.map(code)).size > 500
      for (let i = 0; i < Math.min(100, aliasCodes.length); i += 20) {
        aliases.push(...(await appleReleases(aliasCodes.slice(i, i + 20), developer, session)))
      }
    } catch {
      signal.throwIfAborted()
      partialAliases = true
    }
  }
  const extra = await searchAppleReleases(lookup, developer, session, deadline, signal)
  const catalog = [...new Map([...releases, ...aliases, ...extra.tracks].map((t) => [t.id, t])).values()]
  const current = await Promise.all(saved.map(async (t) => currentCredit(t, await session.catalog.get(t.id))))
  const updatedUsage = new Map(usage)
  for (const [i, t] of current.entries()) {
    const refs = usage.get(saved[i]!)
    if (refs && t !== saved[i]) updatedUsage.set(t, refs)
  }
  const expanded = compilationReview(current, lists, transfer?.id ?? '', catalog, updatedUsage)
  const bySource = new Map(expanded.map((r) => [r.source, r]))
  const rows = baseline.map((r) => {
    const next = bySource.get(r.source)
    return !resolved(r) && next && resolved(next) ? next : r
  })
  const alternate = alternateEditions(current, catalog, links)
  const leads = new Map(
    rows
      .filter((r) => !resolved(r) && !r.reviewTarget && r.status !== 'ambiguous')
      .map((r) => [r.source, alternate(r.source)]),
  )
  const proposals: RecoveryProposal[] = []
  for (const { keep, others, advice } of review)
    if (advice?.choice === 'prefer') {
      for (const source of others) proposals.push({ source, target: keep, kind: 'suggested' })
    }
  const suggestedSlots = proposals.reduce(
    (n, { source }) => n + positions(usage.get(source)).reduce((m, p) => m + p.positions.length, 0),
    0,
  )
  for (const [i, { group, keepId }] of choices.entries()) {
    if (!recordingCheck || recordingCheck.held.has(i)) continue
    const target = group.find((t) => t.id === keepId)!
    for (const source of group) if (source !== target) proposals.push({ source, target, kind: 'strict' })
  }
  // Other compilation leads can point to a saved track without passing the full group check.
  const catalogHolds: Record<string, number> = {}
  const strict = proposals.filter((p) => p.kind === 'strict')
  const existing = new Set(proposals.map((p) => p.source.id))
  const protectedIds = new Set(
    review
      .filter((r) => r.advice?.choice !== 'prefer')
      .flatMap((r) => [r.keep, ...r.others].map((t) => t.id)),
  )
  for (const row of rows) {
    if (!resolved(row) || existing.has(row.source.id) || protectedIds.has(row.source.id)) continue
    const target = row.target ?? row.reviewTarget!
    const proposal: RecoveryProposal = {
      source: row.source,
      target,
      kind: target.library ? (row.target ? 'strict' : 'suggested') : 'catalog',
    }
    proposals.push(proposal)
    if (proposal.kind === 'catalog' && row.target) strict.push(proposal)
  }
  if (
    inspect &&
    inventory &&
    !countMismatches &&
    !library.degradedCatalog &&
    !lists.some((l) => l.degradedCatalog)
  ) {
    const reasons = new Map<string, string>()
    for (const p of strict)
      if (p.kind === 'strict') reasons.set(code(p.source), 'Catalog edition could not be verified')
    const verified: VerifiedPair[] = []
    for (const p of strict) {
      if (protectedIds.has(p.source.id) || protectedIds.has(p.target.id)) {
        if (p.kind === 'strict') reasons.set(code(p.source), 'Conflicting versions or credits')
        continue
      }
      const source = await session.catalog.get(p.source.id)
      const target = p.target.library ? await session.catalog.get(p.target.id) : p.target
      if (!source || !target) continue
      const reason = isCompilation(target)
        ? 'Catalog marks the preferred release as a compilation'
        : !compatible(source, target)
          ? 'Catalog credits, rating or timing differ'
          : !confirmsEdition(p.source, source) || !confirmsEdition(p.target, target)
            ? 'Library and catalog editions disagree'
            : undefined
      if (reason) {
        const mismatch = (a: Track, b: Track) => {
          if (!a.available || !b.available) return 'unavailable'
          if (
            [a, b].some(
              (t) =>
                !t.seconds ||
                !Number.isFinite(t.seconds) ||
                t.seconds < 0 ||
                !words(t.artist) ||
                !words(t.title) ||
                !words(t.album) ||
                !code(t) ||
                t.explicit === null,
            )
          )
            return 'incomplete'
          if (a.id !== b.id) return 'id'
          if (code(a) !== code(b)) return 'recording'
          if (a.explicit !== b.explicit) return 'rating'
          if (a.seconds && b.seconds && Math.abs(a.seconds - b.seconds) > 1) return 'duration'
          if (!compatible(a, b)) return 'creditsOrMix'
          if (words(a.album) !== words(b.album))
            return albumFamily(a.album) === albumFamily(b.album) ? 'family' : 'album'
        }
        const issue = mismatch(p.source, source) ?? mismatch(p.target, target) ?? reason
        catalogHolds[issue] = (catalogHolds[issue] ?? 0) + 1
        if (p.kind === 'strict') reasons.set(code(p.source), reason)
        continue
      }
      verified.push({ ...p, fromArt: catalogArt(source), toArt: catalogArt(target) })
    }
    for (const { keep, others, advice } of review) {
      if (others.length !== 1 || advice?.choice !== 'prefer') continue
      const old = others[0]!
      if (
        reasons.has(code(old)) ||
        protectedIds.has(old.id) ||
        protectedIds.has(keep.id) ||
        !optionalCopy(old, keep)
      )
        continue
      const a = await session.catalog.get(old.id)
      const b = await session.catalog.get(keep.id)
      if (
        !a ||
        !b ||
        !confirmsEdition(old, a, true) ||
        !confirmsEdition(keep, b, true) ||
        !unratedMatch(a, b) ||
        reviewAdvice(b, [a]).choice !== 'prefer'
      )
        continue
      verified.push({
        source: old,
        target: keep,
        kind: 'strict',
        unrated: true,
        fromArt: catalogArt(a),
        toArt: catalogArt(b),
      })
    }
    await inspect({ ...inventory, names }, verified, reasons)
  }
  const coverage = complete && !lists.some((p) => p.skipped || p.degradedCatalog)
  const recovery = playlistRecovery(current, lists, proposals, coverage)
  const remaining: Record<string, number> = {}
  for (const row of rows) {
    if (resolved(row)) continue
    const gap = leads.get(row.source)
      ? 'alternateLead'
      : (bySource.get(row.source)?.gap ?? row.gap ?? 'reviewRequired')
    remaining[gap] = (remaining[gap] ?? 0) + 1
  }
  const search = {
    checked: extra.checked,
    terms: extra.terms,
    incomplete: extra.incomplete || partialAliases || keys.length > 500,
    remaining,
    catalogHolds,
    aliases: aliases.length,
    linkedCodes: links.size,
    additional: rows.filter(resolved).length - baseline.filter(resolved).length,
    leads: [...leads.values()].filter(Boolean).length,
  }

  const affected = new Set(rows.flatMap((r) => [...r.refs.keys()]))
  return {
    library: saved.length,
    search,
    suggestedSlots,
    recovery: detailLimit ? recovery : null,
    skipped: library.skipped,
    degraded: library.degradedCatalog ?? 0,
    playlists: lists.length,
    transferSize: transferList ? transferList.tracks.length + transferList.skipped : 0,
    countMismatches,
    playlistSkips: lists.reduce((n, p) => n + p.skipped, 0),
    playlistDegraded: lists.reduce((n, p) => n + (p.degradedCatalog ?? 0), 0),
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
              recordingCode: code(keep),
              keepId,
              other: group
                .filter((t) => t.id !== keepId)
                .map((t) => ({ album: t.album, id: t.id, playlists: positions(usage.get(t)) })),
            }
          })
      : [],
    reviewGroups: review.length,
    suggestedGroups: review.filter((r) => r.advice?.choice === 'prefer').length,
    reviewExamples: review.slice(0, detailLimit).map(({ keep, others, reason, advice }) => ({
      advice,
      artist: keep.artist,
      title: keep.title,
      keep: keep.album,
      keepId: keep.id,
      reason,
      other: others.map((t) => ({ album: t.album, id: t.id, playlists: positions(usage.get(t)) })),
    })),
    suggestedReleases: rows.filter((r) => r.advice?.choice === 'prefer').length,
    reviewSaved: rows.filter((r) => r.reviewOrigin === 'saved').length,
    reviewCatalog: rows.filter((r) => r.reviewOrigin === 'catalog').length,
    transferredReviewSaved: rows.filter((r) => r.transfer && r.reviewOrigin === 'saved').length,
    transferredReviewCatalog: rows.filter((r) => r.transfer && r.reviewOrigin === 'catalog').length,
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
    details: rows
      .slice(0, detailLimit)
      .map(({ source, target, reviewTarget, reviewOrigin, status, transfer, refs, advice }) => ({
        advice,
        artist: source.artist,
        title: source.title,
        alternate: leads.get(source) ?? null,
        from: source.album,
        fromId: source.id,
        transfer,
        status,
        reviewTo: reviewTarget?.album ?? null,
        reviewToId: reviewTarget?.id ?? null,
        reviewReason: reviewTarget ? (advice?.reason ?? 'Check the version.') : null,
        reviewOrigin,
        to: target?.album ?? null,
        toId: target?.id ?? null,
        playlists: positions(refs),
      })),
  }
}
