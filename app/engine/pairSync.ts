import { differentMix } from './duplicateReview'
import { reviewMatch, resolveEdition } from './reviewMatch'
import { artistRemix, barcodeCheck, creditAgreement, gtin } from './barcode'
import { SearchPaused } from './searchGate'
import { matchedPositions } from './coverage'
import {
  identity,
  code,
  words,
  isCompilation,
  sameFeature,
  compareCatalogRelease,
  songCredits,
} from './matcher'
import type { Track } from './types'

export type Lists = { apple: Track[]; spotify: Track[] }
export type Side = keyof Lists

import { localReasons, local, retryable, type CatalogReasons, type Hold } from './holdReasons'
export const pairHoldReasons = [
  ...localReasons,
  'Previously reviewed',
  'No complete catalog result',
  'No matching code',
  'Rating conflict',
  'Version differs',
  'Credits differ',
  'Duration differs',
  'Ambiguous release',
  'Already in playlist',
  'Needs recheck',
] as const
export type PairHoldReason = (typeof pairHoldReasons)[number]
export type PairHold = { side: Side; reason: PairHoldReason; count: number }

function sameEntry(a: Track, b: Track) {
  return (
    !!code(a) &&
    code(a) === code(b) &&
    a.available &&
    b.available &&
    !!a.seconds &&
    a.seconds === b.seconds &&
    !differentMix([a, b]) &&
    sameVersion(a, b) &&
    a.explicit === b.explicit &&
    !!words(a.title) &&
    words(a.title) === words(b.title) &&
    !!words(a.artist) &&
    words(a.artist) === words(b.artist) &&
    words(a.version) === words(b.version)
  )
}

export function coveredRepeats(tracks: Track[], positions: number[]) {
  const present = new Set(positions)
  const byCode = new Map<string, Track[]>()
  for (const i of present) {
    const t = tracks[i - 1]!
    if (code(t)) byCode.set(code(t), [...(byCode.get(code(t)) ?? []), t])
  }
  return tracks.flatMap((t, i) =>
    !present.has(i + 1) && byCode.get(code(t))?.some((s) => sameEntry(t, s)) ? [i + 1] : [],
  )
}

export const titleKey = (t: Track) =>
  songCredits(t)
    .title.replace(/ original mix$/, '')
    .replaceAll('œ', 'oe')
export const complete = (t: Track) =>
  t.id &&
  t.available &&
  t.seconds &&
  t.seconds > 0 &&
  Number.isFinite(t.seconds) &&
  titleKey(t) &&
  words(t.artist)
type OnHold = (target: Side, source: Track, position: number, reason: PairHoldReason) => void
function candidates(source: Track[], other: Track[], covered: number[], target: Side, onHold?: OnHold) {
  const positions = new Set(covered)
  const seen = new Set(other.map(code))
  const titles = new Set(other.map(titleKey))
  const destination = new Set(seen)
  const editions = new Map<string, Track[]>()
  for (const t of other) {
    const key = editionKey(t)
    if (!key) continue
    const group = editions.get(key) ?? []
    group.push(t)
    editions.set(key, group)
  }
  const eligible: Track[] = []
  const holds: Record<string, number> = {}
  let held = 0
  const repeats = new Set(coveredRepeats(source, covered))
  for (const [i, t] of source.entries()) {
    if (positions.has(i + 1) || repeats.has(i + 1)) continue
    const id = code(t)
    if (!id || seen.has(id) || !complete(t) || titles.has(titleKey(t))) {
      const edition = editions.get(editionKey(t))
      const why =
        destination.has(id) && id
          ? 'Recording code matches, details differ'
          : edition?.length === 1 &&
              code(t) &&
              code(edition[0]!) &&
              code(t) !== code(edition[0]!) &&
              Math.abs(t.seconds! - edition[0]!.seconds!) <= 1 &&
              t.explicit === edition[0]!.explicit
            ? 'Same release details, recording code differs'
            : !id
              ? 'Missing recording code'
              : seen.has(id)
                ? 'Recording code already present or repeated'
                : !complete(t)
                  ? 'Incomplete track'
                  : 'Similar title already present'
      onHold?.(target, t, i + 1, why)
      holds[why] = (holds[why] ?? 0) + 1
      held++
      continue
    }
    seen.add(id)
    eligible.push(t)
  }
  return { eligible, held, holds, repeats: repeats.size }
}

function editionKey(t: Track) {
  return complete(t) && album(t)
    ? JSON.stringify([words(t.artist), words(t.title), words(t.version), album(t)])
    : ''
}

// An exact release slot can corroborate extra Spotify credits when both
// services name the same lead. This never authorizes a catalog addition.
function sameSlotWithExtraCredits(a: Track, b: Track) {
  if (
    !a.releaseSlot ||
    a.releaseSlot !== b.releaseSlot ||
    !album(a) ||
    album(a) !== album(b) ||
    isCompilation(a) ||
    isCompilation(b) ||
    words(a.version) !== words(b.version) ||
    !words(a.albumArtist) ||
    words(a.albumArtist) !== words(b.albumArtist)
  )
    return false
  const lead = words(a.artist)
  const names = b.artist.split(';').map(words)
  if (
    !lead ||
    lead !== names[0] ||
    names.length < 2 ||
    names.some((n) => !n) ||
    new Set(names).size !== names.length ||
    lead !== words(a.albumArtist)
  )
    return false
  if (words(a.title) === words(b.title)) return true
  const apple = songCredits(a, true)
  const spotify = songCredits({ artist: a.artist, title: b.title }, true)
  return (
    !!apple.title &&
    apple.title === spotify.title &&
    !apple.credits &&
    spotify.credits === names.slice(1).sort().join(';') &&
    !/\b(edit|cover|remix|mix|version|radio|vip|live|dub|extended|instrumental|clean|explicit|remaster)\b/.test(
      spotify.credits,
    )
  )
}

// This check only explains existing membership. It cannot select a new release to add.
function corroboratedCredits(a: Track, b: Track, bySlot: boolean) {
  if (
    !complete(a) ||
    !complete(b) ||
    differentMix([a, b]) ||
    !sameVersion(a, b) ||
    Math.abs(a.seconds! - b.seconds!) > 1 ||
    b.explicit !== (a.explicit ?? false)
  )
    return false
  if (bySlot) return sameSlotWithExtraCredits(a, b)
  const credit = creditAgreement(a, b)
  if (!credit) return false
  if (credit === 'additional credited guests') return !!album(a) && album(a) === album(b)
  return credit === 'named remixer' || credit === 'joint credit' || credit === 'guest credit'
}

// An ISRC can be reused on conflicting edits. Existing entries still need
// corroborating credits and version evidence before they count as shared.
export function pairPositions({ apple, spotify }: Lists) {
  const strict = matchedPositions(apple, spotify, (a, b) => {
    if (!complete(a) || !complete(b) || differentMix([a, b]) || (a.explicit === null && b.explicit === true))
      return false
    if (
      sameVersion(a, b) &&
      words(a.artist) === words(b.artist) &&
      words(a.title) === words(b.title) &&
      words(a.version) === words(b.version)
    )
      return true
    return !!verifiedCandidate(a, [b]) || !!verifiedCandidate(b, [a])
  })
  for (const bySlot of [false, true]) {
    const left = unassigned(apple, strict.apple)
    const right = unassigned(spotify, strict.spotify)
    if (!left.rows.length || !right.rows.length) break
    const extra = matchedPositions(left.rows, right.rows, (a, b) => corroboratedCredits(a, b, bySlot))
    for (const n of extra.apple) strict.apple.push(left.positions[n - 1]!)
    for (const n of extra.spotify) strict.spotify.push(right.positions[n - 1]!)
  }
  strict.apple.sort((a, b) => a - b)
  strict.spotify.sort((a, b) => a - b)
  return strict
}
export function pairDiff(lists: Lists, onHold?: OnHold) {
  const { apple, spotify } = lists
  const { apple: a, spotify: s } = pairPositions(lists)
  return {
    shared: a.length,
    toSpotify: candidates(apple, spotify, a, 'spotify', onHold),
    toApple: candidates(spotify, apple, s, 'apple', onHold),
  }
}

// Reserve verified occurrences and repeats before inspecting weaker candidates.
function unassigned(tracks: Track[], covered: number[]) {
  const used = new Set([...covered, ...coveredRepeats(tracks, covered)])
  const positions = tracks.flatMap((_, i) => (used.has(i + 1) ? [] : [i + 1]))
  return { positions, rows: positions.map((i) => tracks[i - 1]!) }
}
export function codeOnlyPairs(lists: Lists, covered: ReturnType<typeof pairPositions>) {
  const left = unassigned(lists.apple, covered.apple).rows
  const right = unassigned(lists.spotify, covered.spotify).rows
  return { left, right, codes: matchedPositions(left, right) }
}
export function pairCoverage(lists: Lists) {
  const covered = pairPositions(lists)
  const { left, right, codes } = codeOnlyPairs(lists, covered)
  return {
    apple: lists.apple.length,
    spotify: lists.spotify.length,
    shared: covered.apple.length,
    codeOnly: codes.apple.length,
    appleRepeats: lists.apple.length - left.length - covered.apple.length,
    spotifyRepeats: lists.spotify.length - right.length - covered.spotify.length,
  }
}

const album = (t: Track) => words(t.album.replace(/\s+[-–—]\s+(?:single|ep)$/i, ''))
const sameVersion = (a: Track, b: Track) =>
  !compareCatalogRelease(a, b).reasons.includes('Title or version differs')

type Decision = { pick: Track } | { reason: PairHoldReason }

function missingOwnerConflict(source: Track, target: Track) {
  if (words(source.albumArtist) && words(target.albumArtist)) return false
  const slots = [
    source.barcodeSlot,
    target.barcodeSlot,
    source.releaseSlot?.split('/').slice(1).join('/'),
    target.releaseSlot?.split('/').slice(1).join('/'),
  ].filter(Boolean)
  return Boolean(
    (source.releaseSlot && target.releaseSlot && source.releaseSlot !== target.releaseSlot) ||
    (source.barcode &&
      target.barcode &&
      source.barcode !== target.barcode &&
      (!gtin(source.barcode) || gtin(source.barcode) !== gtin(target.barcode))) ||
    new Set(slots).size > 1 ||
    (source.isSingle !== undefined && target.isSingle !== undefined && source.isSingle !== target.isSingle),
  )
}

// Some catalog responses omit the album artist even when the full track
// credits are present. This path cannot infer a rating, release or performer.
function exactReleaseWithMissingOwner(source: Track, options: Track[]) {
  if (source.explicit === null || !words(source.album) || isCompilation(source)) return
  const same = options.filter(
    (t) => words(t.album) === words(source.album) && compareCatalogRelease(source, t).creditsAgree,
  )
  if (same.length !== 1) return
  const target = same[0]!
  const known = words(source.albumArtist) || words(target.albumArtist)
  if (
    (words(source.albumArtist) && words(target.albumArtist)) ||
    (known && (known !== songCredits(source).artist || known !== songCredits(target).artist)) ||
    (!known &&
      (source.seconds !== target.seconds ||
        words(source.artist) !== words(target.artist) ||
        words(source.title) !== words(target.title))) ||
    source.explicit !== target.explicit ||
    Math.abs(source.seconds! - target.seconds!) > 1
  )
    return
  const match = compareCatalogRelease(source, target)
  if (
    match.safe &&
    match.creditsAgree &&
    ((words(source.artist) === words(target.artist) && words(source.title) === words(target.title)) ||
      sameFeature(source, target))
  )
    return target
}

function decide(source: Track, picks: Track[]): Decision {
  if (!picks.length) return { reason: 'No complete catalog result' }
  const exact = picks.filter((t) => code(source) && code(source) === code(t))
  if (!exact.length) return { reason: 'No matching code' }
  if (exact.some((t) => t.explicit !== null && t.explicit !== (source.explicit ?? false)))
    return { reason: 'Rating conflict' }
  if (new Set(exact.map((t) => t.id)).size !== exact.length) return { reason: 'Ambiguous release' }
  if (!complete(source)) return { reason: 'Incomplete track' }
  const available = exact.filter(complete)
  if (!available.length) return { reason: 'No complete catalog result' }
  const rated = available.filter((t) => t.explicit !== null || source.explicit === false)
  if (!rated.length) return { reason: 'Rating conflict' }
  const standalone = rated.filter((t) => !differentMix([source, t]))
  if (!standalone.length) return { reason: 'Version differs' }
  const timed = standalone.filter(
    (t) =>
      Math.abs(t.seconds! - source.seconds!) <= (source.explicit === null || t.explicit === null ? 1 : 3),
  )
  if (!timed.length) return { reason: 'Duration differs' }

  // Apple omits ratings on many ordinary releases. Compare an unrated candidate only
  // against a non-explicit source on the same album and return the original metadata.
  const releases = timed.filter(
    (t) => (source.explicit !== null && t.explicit !== null) || (album(t) && album(t) === album(source)),
  )
  if (!releases.length) return { reason: 'Rating conflict' }
  const consistent = releases.filter((t) => !missingOwnerConflict(source, t))
  if (!consistent.length) return { reason: 'Ambiguous release' }
  const viable = consistent.filter(
    (t) =>
      (source.explicit !== null && t.explicit !== null) ||
      (album(source) && album(t) && words(source.albumArtist) && words(t.albumArtist)),
  )
  if (!viable.length) return { reason: 'No complete catalog result' }
  const comparisons = viable.map((t) => (t.explicit === null ? { ...t, explicit: false } : t))
  const reviewed = reviewMatch(source, comparisons)
  if (reviewed.ambiguous) return { reason: 'Ambiguous release' }
  const resolution =
    reviewed.pick ?? artistRemix(source, comparisons) ?? resolveEdition(source, comparisons).pick
  if (resolution) {
    const candidate = viable[comparisons.indexOf(resolution)]!
    if (
      reviewed.pick ||
      (source.explicit !== null && candidate.explicit !== null) ||
      words(source.albumArtist) === words(candidate.albumArtist)
    )
      return { pick: candidate }
  }

  const exactRelease = exactReleaseWithMissingOwner(source, viable)
  if (exactRelease) return { pick: exactRelease }
  const versions = viable.filter((t) => sameVersion(source, t))
  if (!versions.length) return { reason: 'Version differs' }
  if (versions.length === 1 && barcodeCheck(source, versions[0]!) === 'verified')
    return { pick: versions[0]! }
  const credits = versions.filter(
    (t) =>
      (words(t.artist) === words(source.artist) && words(t.title) === words(source.title)) ||
      sameFeature(source, t),
  )
  if (!credits.length) return { reason: 'Credits differ' }
  // Keep exact, known-rating matches within the playlist's 3s tolerance. Edition
  // or credit changes need the stronger evidence from the shared review rules.
  const exactAlbum = credits.filter(
    (t) =>
      source.explicit !== null &&
      t.explicit === source.explicit &&
      album(source) &&
      album(source) === album(t) &&
      words(t.albumArtist) === words(source.albumArtist) &&
      !isCompilation(t),
  )
  if (exactAlbum.length === 1 && credits.length === 1) return { pick: exactAlbum[0]! }
  if (
    credits.length === 1 &&
    album(credits[0]!) === album(source) &&
    words(credits[0]!.albumArtist) !== words(source.albumArtist)
  )
    return { reason: 'Credits differ' }
  return { reason: 'Ambiguous release' }
}

export function verifiedCandidate(t: Track, picks: Track[]) {
  const decision = decide(t, picks)
  return 'pick' in decision ? decision.pick : undefined
}

export const pairBatchSize = 40
// `next` lists the songs this side will ask about later, in order.
export type Lookup = (side: Side, t: Track, next: Track[]) => Promise<Track[]>

function intrinsicHolds(diff: ReturnType<typeof pairDiff>): PairHold[] {
  const holds: PairHold[] = []
  for (const side of ['apple', 'spotify'] as const) {
    const data = side === 'apple' ? diff.toApple : diff.toSpotify
    for (const reason of localReasons) {
      const count = data.holds[reason]
      if (count) holds.push({ side, reason, count })
    }
  }
  return holds
}

export function summarizePairHolds(
  after: Lists,
  plan: { holds?: { side: Side; reason: string; count: number }[]; deferred: number; backlog?: number },
) {
  const diff = pairDiff(after)
  const holds = intrinsicHolds(diff)
  let remaining = plan.deferred + (plan.backlog ?? 0)
  let deferred = 0
  for (const side of ['apple', 'spotify'] as const) {
    let eligible = (side === 'apple' ? diff.toApple : diff.toSpotify).eligible.length
    for (const hold of plan.holds ?? []) {
      if (hold.side !== side || localReasons.some((r) => r === hold.reason)) continue
      const count = Math.min(eligible, hold.count)
      const reason = pairHoldReasons.find((text) => text === hold.reason) ?? 'Needs recheck'
      if (count) holds.push({ side, reason, count })
      eligible -= count
    }
    const pending = Math.min(remaining, eligible)
    remaining -= pending
    deferred += pending
    if (eligible > pending) holds.push({ side, reason: 'Needs recheck', count: eligible - pending })
  }
  return { held: holds.reduce((n, h) => n + h.count, 0), holds, deferred }
}

// A previous result may only skip a search. It never authorizes an addition.
// Reuse is scoped to identical matching inputs and a single matcher revision.
export function priorReasons(side: Side, size: number, holds: Hold[], catalog?: CatalogReasons) {
  const counts = new Map<string, number>()
  for (const h of holds) {
    if (h.side !== side || local(h.reason)) continue
    if (!pairHoldReasons.some((r) => r === h.reason) || h.reason === 'Previously reviewed') return
    counts.set(h.reason, (counts.get(h.reason) ?? 0) + h.count)
  }
  if (!size || size > 512 || [...counts.values()].reduce((n, c) => n + c, 0) !== size) return
  const ordered = catalog?.[side]
  if (!ordered || ordered.length !== size) return
  for (const reason of ordered) {
    const n = counts.get(reason)
    if (!n) return
    counts.set(reason, n - 1)
  }
  return ordered as PairHoldReason[]
}
export type RetryContext = { holds: Hold[]; catalog?: CatalogReasons }
export async function planPair(
  lists: Lists,
  lookup: Lookup,
  limit = pairBatchSize,
  skip = 0,
  retry?: RetryContext,
) {
  if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(skip) || skip < 0)
    throw new RangeError('Invalid pair batch bounds')
  if (skip) retry = undefined
  const diff = pairDiff(lists)
  const additions: Lists = { apple: [], spotify: [] }
  const results = new Map<Track, PairHoldReason | 'deferred' | 'backlog'>()
  let retryAt = 0
  limit = Math.min(pairBatchSize, limit)
  for (const side of ['apple', 'spotify'] as const) {
    const { eligible } = side === 'apple' ? diff.toApple : diff.toSpotify
    const used = new Set(lists[side].map((t) => t.id))
    const titles = new Set(lists[side].map(titleKey))
    const prior = retry && priorReasons(side, eligible.length, retry.holds, retry.catalog)
    const queue: Track[] = []
    for (const [i, t] of eligible.entries()) {
      const known = prior?.[i]
      if (known && !retryable(known)) {
        results.set(t, known)
        continue
      }
      if (skip-- > 0) {
        results.set(t, 'Previously reviewed')
        continue
      }
      if (limit-- <= 0) {
        results.set(t, 'backlog')
        continue
      }
      queue.push(t)
    }
    for (const [i, t] of queue.entries()) {
      if (retryAt && side === 'spotify') {
        results.set(t, 'deferred')
        continue
      }
      let decision: Decision
      try {
        decision = decide(t, await lookup(side, t, queue.slice(i + 1)))
      } catch (e) {
        if (side !== 'spotify' || !(e instanceof SearchPaused)) throw e
        retryAt = e.until
        results.set(t, 'deferred')
        continue
      }
      if ('reason' in decision) results.set(t, decision.reason)
      else if (used.has(decision.pick.id)) results.set(t, 'Already in playlist')
      else if (titles.has(titleKey(decision.pick))) results.set(t, 'Similar title already present')
      else {
        additions[side].push(decision.pick)
        used.add(decision.pick.id)
        titles.add(titleKey(decision.pick))
      }
    }
  }
  // Adding a track can cover a repeat or turn a different recording into a
  // title collision. Advance only over reviewed rows that are still eligible.
  const next =
    additions.apple.length || additions.spotify.length
      ? pairDiff({
          apple: [...lists.apple, ...additions.apple],
          spotify: [...lists.spotify, ...additions.spotify],
        })
      : diff
  const catalog: CatalogReasons = { apple: [], spotify: [] }
  const holds = intrinsicHolds(next)
  let deferred = 0,
    backlog = 0,
    cursor = 0
  for (const side of ['apple', 'spotify'] as const) {
    const { eligible } = side === 'apple' ? next.toApple : next.toSpotify
    const counts = new Map<PairHoldReason, number>()
    for (const t of eligible) {
      const outcome = results.get(t) ?? 'Needs recheck'
      if (outcome === 'deferred') deferred++
      else if (outcome === 'backlog') backlog++
      else {
        counts.set(outcome, (counts.get(outcome) ?? 0) + 1)
        catalog[side].push(outcome)
        if (!deferred && !backlog) cursor++
      }
    }
    for (const [reason, count] of counts) holds.push({ side, reason, count })
  }
  const reasons: Record<string, number> = {}
  for (const { reason, count } of holds) reasons[reason] = (reasons[reason] ?? 0) + count
  return {
    additions,
    reasons,
    holds,
    held: holds.reduce((n, h) => n + h.count, 0),
    deferred,
    backlog,
    catalog:
      !deferred &&
      !backlog &&
      catalog.apple.length + catalog.spotify.length <= 512 &&
      [...catalog.apple, ...catalog.spotify].every((r) => r !== 'Previously reviewed' && !local(r))
        ? catalog
        : undefined,
    cursor: deferred || backlog ? cursor : 0,
    retryAt,
    shared: diff.shared,
    repeats: diff.toApple.repeats + diff.toSpotify.repeats,
  }
}

export function matchesPrefix(tracks: Track[], prefix: Track[]) {
  return (
    tracks.length >= prefix.length &&
    prefix.every((t, i) => t.id === tracks[i]!.id && code(t) === code(tracks[i]!))
  )
}

export class WriteDeclined extends Error {
  constructor(readonly status: number) {
    super('Provider declined write')
  }
}

export function matchingIdentity(t: Track) {
  return JSON.stringify([identity(t), t.available, t.isSingle, t.releaseSlot, t.barcode, t.barcodeSlot])
}

export async function applyPair(
  before: Lists,
  additions: Lists,
  io: {
    read: () => Promise<Lists>
    append: (side: Side, items: Track[]) => Promise<void>
    confirmed?: (side: Side, lists: Lists) => Promise<void>
  },
) {
  let expected = before
  let observed = before
  const matches = (current: Lists, wanted: Lists) =>
    (['apple', 'spotify'] as const).every((side) => {
      const tracks = current[side]
      return (
        tracks.length === wanted[side].length &&
        matchesPrefix(tracks, wanted[side]) &&
        observed[side].every((t, i) => matchingIdentity(t) === matchingIdentity(tracks[i]!))
      )
    })
  const verify = async (previous?: Lists) => {
    for (let i = 0; ; i++) {
      const current = await io.read()
      if (matches(current, expected)) return { apple: [...current.apple], spotify: [...current.spotify] }
      if (!previous || i >= 3 || !matches(current, previous)) throw Error('Playlist changed')
      await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** i))
    }
  }
  if (!additions.apple.length && !additions.spotify.length) return before
  observed = await verify()
  for (const side of ['apple', 'spotify'] as const) {
    const items = additions[side]
    if (!items.length) continue
    await io.append(side, items)
    const previous = expected
    expected = { ...expected, [side]: [...expected[side], ...items] }
    observed = await verify(previous)
    expected = observed
    await io.confirmed?.(side, observed)
  }
  return expected
}

export async function anchorFor(lists: Lists) {
  const ids = (ts: Track[]) => ts.map((t) => t.id)
  const input = new TextEncoder().encode(JSON.stringify([ids(lists.apple), ids(lists.spotify)]))
  const bytes = await crypto.subtle.digest('SHA-256', input)
  return {
    apple: lists.apple.length,
    spotify: lists.spotify.length,
    digest: Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join(''),
  }
}
