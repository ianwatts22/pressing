import { choosePlaylistSync } from './sync'
import { SearchPaused } from './searchGate'
import { matchedPositions } from './coverage'
import { identity, code, words, isCompilation, sameFeature } from './matcher'
import type { Track } from './types'

export type Lists = { apple: Track[]; spotify: Track[] }
export type Side = keyof Lists

function sameEntry(a: Track, b: Track) {
  return (
    !!code(a) &&
    code(a) === code(b) &&
    a.available &&
    b.available &&
    !!a.seconds &&
    a.seconds === b.seconds &&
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

const titleKey = (t: Track) => words(t.title.replace(/\s*[(\[]feat\.?\s+.*$/i, ''))
function candidates(source: Track[], other: Track[], covered: number[]) {
  const positions = new Set(covered)
  const seen = new Set(other.map(code))
  const titles = new Set(other.map(titleKey))
  const eligible: Track[] = []
  const holds: Record<string, number> = {}
  let held = 0
  const repeats = new Set(coveredRepeats(source, covered))
  for (const [i, t] of source.entries()) {
    if (positions.has(i + 1) || repeats.has(i + 1)) continue
    const id = code(t)
    if (!id || seen.has(id) || !t.available || !t.seconds || !titleKey(t) || titles.has(titleKey(t))) {
      const why = !id
        ? 'Missing recording code'
        : seen.has(id)
          ? 'Recording code already present or repeated'
          : !t.available || !t.seconds || !titleKey(t)
            ? 'Incomplete track'
            : 'Similar title already present'
      holds[why] = (holds[why] ?? 0) + 1
      held++
      continue
    }
    seen.add(id)
    eligible.push(t)
  }
  return { eligible, held, holds, repeats: repeats.size }
}

export function pairDiff({ apple, spotify }: Lists) {
  const { apple: a, spotify: s } = matchedPositions(apple, spotify)
  return {
    shared: a.length,
    toSpotify: candidates(apple, spotify, a),
    toApple: candidates(spotify, apple, s),
  }
}

const album = (t: Track) => words(t.album.replace(/\s+-\s+(?:single|ep)$/i, ''))
function compatible(t: Track, p: Track) {
  if (
    !code(t) ||
    code(t) !== code(p) ||
    !t.available ||
    !p.available ||
    !t.seconds ||
    !p.seconds ||
    Math.abs(t.seconds - p.seconds) > 3
  )
    return false
  if (words(t.version) !== words(p.version) || !words(t.title) || !words(t.artist)) return false
  if ((words(t.title) !== words(p.title) || words(t.artist) !== words(p.artist)) && !sameFeature(t, p))
    return false
  if (
    t.explicit !== p.explicit &&
    (t.explicit || p.explicit || !album(t) || album(t) !== album(p) || Math.abs(t.seconds - p.seconds) > 1)
  )
    return false
  return true
}
export function verifiedCandidate(t: Track, picks: Track[]) {
  if (t.explicit === null) return choosePlaylistSync(t, picks)
  if (picks.some((p) => code(p) === code(t) && p.explicit !== null && p.explicit !== t.explicit)) return

  const candidates = picks.filter((p) => compatible(t, p))
  const exact = candidates.filter((p) => !!album(t) && album(t) === album(p))
  if (exact.length === 1) return exact[0]
  if (candidates.length === 1 && !isCompilation(candidates[0]!)) return candidates[0]
}
export const pairBatchSize = 40
export type Lookup = (side: Side, t: Track) => Promise<Track[]>
export async function planPair(lists: Lists, lookup: Lookup, limit = pairBatchSize, skip = 0) {
  const { toApple, toSpotify, shared } = pairDiff(lists)
  const additions: Lists = { apple: [], spotify: [] }
  const reasons: Record<string, number> = {}
  const hold = (why: string, count = 1) => {
    reasons[why] = (reasons[why] ?? 0) + count
  }
  for (const side of [toApple, toSpotify])
    for (const [why, count] of Object.entries(side.holds)) hold(why, count)
  let cursor = 0,
    backlog = 0
  let deferred = 0,
    retryAt = 0
  let held = toApple.held + toSpotify.held
  for (const side of ['apple', 'spotify'] as const) {
    const { eligible } = side === 'apple' ? toApple : toSpotify
    const used = new Set(lists[side].map((t) => t.id))
    for (const t of eligible) {
      if (skip-- > 0) {
        cursor++
        held++
        hold('Previously reviewed')
        continue
      }
      if (limit-- <= 0) {
        backlog++
        continue
      }
      if (retryAt && side === 'spotify') {
        deferred++
        continue
      }
      let pick
      try {
        const picks = await lookup(side, t)
        pick = verifiedCandidate(t, picks)
        if (!pick)
          hold(
            !picks.length
              ? 'No complete catalog result'
              : !picks.some((p) => code(p) === code(t))
                ? 'No matching code'
                : !picks.some((p) => compatible(t, p))
                  ? 'Version, credits, rating or length differ'
                  : 'Ambiguous release',
          )
        else if (used.has(pick.id)) hold('Already in playlist')
      } catch (e) {
        if (side !== 'spotify' || !(e instanceof SearchPaused)) throw e
        retryAt = e.until
        deferred++
        continue
      }
      if (!pick || used.has(pick.id)) {
        cursor++
        held++
        continue
      }
      additions[side].push(pick)
      used.add(pick.id)
    }
  }
  return {
    additions,
    reasons,
    held,
    deferred,
    backlog,
    cursor: deferred || backlog ? cursor : 0,
    retryAt,
    shared,
    repeats: toApple.repeats + toSpotify.repeats,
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
  const matches = (current: Lists, wanted: Lists) =>
    (['apple', 'spotify'] as const).every((side) => {
      const tracks = current[side]
      return (
        tracks.length === wanted[side].length &&
        matchesPrefix(tracks, wanted[side]) &&
        before[side].every(
          (t, i) => t.available === tracks[i]!.available && identity(t) === identity(tracks[i]!),
        )
      )
    })
  const verify = async (previous?: Lists) => {
    for (let i = 0; ; i++) {
      const current = await io.read()
      if (matches(current, expected)) return
      if (!previous || i >= 3 || !matches(current, previous)) throw Error('Playlist changed')
      await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** i))
    }
  }
  if (!additions.apple.length && !additions.spotify.length) return before
  await verify()
  for (const side of ['apple', 'spotify'] as const) {
    const items = additions[side]
    if (!items.length) continue
    await io.append(side, items)
    const previous = expected
    expected = { ...expected, [side]: [...expected[side], ...items] }
    await verify(previous)
    await io.confirmed?.(side, expected)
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
