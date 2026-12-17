import { artistRemix, corroboratedRemix, creditSummary } from './barcode'
import { reviewMatch, resolveEdition, otherRelease, confidence, type ReleaseAdvice } from './reviewMatch'
import { SearchPaused } from './searchGate'
import { coverIdentity, coverJPEG } from './playlistCover'
import {
  code,
  identity,
  words,
  isCompilation,
  compareCatalogRelease,
  featureMarker,
  featureCredits,
  sameFeature,
  songCredits,
} from './matcher'
import { appleDetails, applePlaylists, appleTracks, createReadSession } from './readers'
import { rankReleases } from './releases'
import {
  byBarcode,
  spotifySnapshot,
  spotifyMatches,
  appendPlaylistSync,
  type SpotifySnapshot,
} from './spotifySync'
import type { Track } from './types'

type Access = { publicId?: string; name: string; developer: string; user: string; token: string }
type Origin = { description?: string; artwork?: string; id: string; tracks: Track[] }
type Change = {
  deferred?: boolean
  reason?: string
  source: Track
  pick?: Track
  status: 'present' | 'review' | 'add'
}
export type Continuation = { scope: string; held: Map<number, string> }
export type Plan = {
  jpeg?: string
  budgetResetAt?: number
  coverNotice?: string
  apple: Origin
  spotify: SpotifySnapshot
  changes: Change[]
}
export type Anchor = {
  description?: string
  artwork?: string
  appleId: string
  spotifyId: string
  ownerId: string
  seen: Set<string>
}

async function readSource({ developer, user, name, publicId }: Access, signal: AbortSignal): Promise<Origin> {
  const session = createReadSession(signal)
  const lists = await applePlaylists(developer, user, session, true)
  const sync = lists.filter((p) => p.name.trim().toLowerCase() === name.toLowerCase())
  if (sync.length !== 1)
    throw Error('Expected one Apple Music playlist with this name. Check the name and reconnect.')
  const id = sync[0]!.id
  const [result, details] = await Promise.all([
    appleTracks(developer, user, id, () => {}, session),
    publicId ? appleDetails(developer, user, id, sync[0]!.name, session) : undefined,
  ])
  if (result.skipped || result.degradedCatalog)
    throw Error('Apple Music returned an incomplete playlist. Retry before syncing.')
  return { id, tracks: result.tracks, ...details, artwork: details?.artwork || sync[0]!.artwork }
}

const titleKey = (track: Track) =>
  artistKey(track.artist.split(featureMarker)[0]!).split(';')[0]! + '|' + songCredits(track).title
const releaseTitle = (album: string) => words(album.replace(/\s+[-–—]\s+(single|ep)$/i, ''))
const artistKey = (value: string) =>
  value
    .split(/;|\s+&\s+|,\s+/)
    .map(words)
    .filter(Boolean)
    .join(';')

function creditIssue(source: Track, target: Track) {
  const a = songCredits(source)
  const b = songCredits(target)
  const leads = [source, target].map((t) => artistKey(t.artist.split(featureMarker)[0]!).split(';')[0])
  if (leads[0] !== leads[1]) return 'Lead artist differs'
  if (a.title !== b.title) return 'Title and track credits differ'
  const left = featureCredits(source, true)
  const right = featureCredits(target, true)
  if (left.declared !== right.declared) {
    const guests = (left.declared || right.declared).split(';')
    const other = left.declared ? right : left
    if (other.declared || !guests.every((name) => other.others.includes(name)))
      return 'Featured artist credits differ'
  }
  return 'Collaborator credits differ'
}

function issue(source: Track, t: Track) {
  if (!t.available || !source.available) return 'Unavailable recording'
  if (t.explicit !== (source.explicit ?? false)) return 'Rating mismatch'
  if (isCompilation(t)) return 'Spotify compilation'
  if (!source.seconds || !t.seconds || Math.abs(t.seconds - source.seconds) > 1) return 'Duration differs'
  const sameArtists = !!artistKey(source.artist) && artistKey(source.artist) === artistKey(t.artist)
  const sameTitle = !!words(source.title) && words(source.title) === words(t.title)
  if ((!sameArtists || !sameTitle) && (isCompilation(source) || !sameFeature(source, t)))
    return sameArtists ? 'Title or version differs' : creditIssue(source, t)
  if (words(source.version) !== words(t.version)) return 'Title or version differs'
  if (!releaseTitle(t.album) || !artistKey(t.albumArtist)) return 'Missing release metadata'
  if (isCompilation(source)) {
    if (compareCatalogRelease(source, t).reasons.includes('Title or version differs'))
      return 'Album version differs'
    if (artistKey(t.albumArtist) !== artistKey(t.artist)) return 'Unverified original release'
  } else {
    if (releaseTitle(source.album) !== releaseTitle(t.album)) return 'Album differs'
    if (artistKey(source.albumArtist) !== artistKey(t.albumArtist)) return 'Album credits differ'
  }
}

// Missing Apple ratings require an independent release check. A compilation
// source can only resolve to an unambiguous artist-owned release.
export function choosePlaylistSync(source: Track, candidates: Track[]) {
  if (!code(source) || !source.available) return
  if (source.explicit === null || isCompilation(source)) {
    const same = candidates.filter((t) => code(t) === code(source))
    if (same.some((t) => t.explicit !== null && t.explicit !== (source.explicit ?? false))) return
    const exact = same.filter((t) => !issue(source, t))
    return exact.length === 1 ? exact[0] : undefined
  }
  const ranked = rankReleases(source, candidates, { library: new Set(), playlist: new Set() }, true).filter(
    (r) => r.canChoose && r.sameCode && r.recording && !isCompilation(r.track),
  )
  const first = ranked[0]
  return first && ranked[1]?.tier !== first.tier ? first.track : undefined
}

async function previewScope(apple: Origin, spotify: SpotifySnapshot) {
  const raw = JSON.stringify([
    apple.id,
    apple.tracks,
    spotify.ownerId,
    spotify.id,
    spotify.tracks.map((t) => t.id),
  ])
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))),
  ).join('-')
}

// Keep only positions already sent to review, never replay a previous pick.
export async function continuePreview(plan: Plan, applied?: Anchor): Promise<Continuation | undefined> {
  if (!plan.budgetResetAt) return
  const held = new Map<number, string>()
  for (const [i, c] of plan.changes.entries())
    if (c.status === 'review' && !c.deferred) held.set(i, c.reason ?? 'Check earlier match')
  const spotify = applied
    ? {
        ...plan.spotify,
        id: applied.spotifyId,
        tracks: [...plan.spotify.tracks, ...plan.changes.flatMap((c) => (c.pick ? [c.pick] : []))],
      }
    : plan.spotify
  return { scope: await previewScope(plan.apple, spotify), held }
}

export async function previewPlaylistSync(
  access: Access,
  signal: AbortSignal,
  progress: (n: number, total: number) => void,
  anchor?: Anchor,
  continuation?: Continuation,
): Promise<Plan> {
  const [apple, spotify] = await Promise.all([
    readSource(access, signal),
    spotifySnapshot(access.token, signal, access.name, access.publicId),
  ])
  if (spotify.skipped || !spotify.ownerId)
    throw Error(
      'Could not verify the entire Spotify playlist. Unreadable entries · ' +
        spotify.skipped +
        ' · ' +
        (spotify.skipReason ?? 'unknown'),
    )
  if (
    anchor &&
    (apple.id !== anchor.appleId || spotify.id !== anchor.spotifyId || spotify.ownerId !== anchor.ownerId)
  )
    throw Error('The connected playlists changed. Preview again.')
  let budgetResetAt: number | undefined
  const changes = await matchNewTracks(apple.tracks, spotify, access.token, signal, progress, anchor?.seen, {
    held:
      !anchor && continuation && continuation.scope === (await previewScope(apple, spotify))
        ? continuation.held
        : undefined,
    pausePreview: anchor
      ? undefined
      : (until) => {
          budgetResetAt = until
        },
  })
  const plan: Plan = { apple, spotify, changes, budgetResetAt }
  if (!anchor && access.publicId && apple.artwork) {
    try {
      plan.jpeg = await coverJPEG(apple.artwork, signal)
    } catch {
      signal.throwIfAborted()
      const source = URL.parse(apple.artwork)
      const host = source?.hostname
      const label =
        host &&
        (host.endsWith('.apple.com') || host.endsWith('.mzstatic.com') || host.endsWith('.icloud.com'))
          ? host
          : 'this Apple artwork source'
      plan.coverNotice = 'No usable image from ' + label + '. Spotify artwork stays unchanged.'
    }
  }
  return plan
}

export async function matchNewTracks(
  tracks: Track[],
  spotify: SpotifySnapshot,
  token: string,
  signal: AbortSignal,
  progress: (n: number, total: number) => void = () => {},
  previous?: Set<string>,
  options?: {
    held?: Map<number, string>
    pausePreview?: (until: number) => void
    conserve?: boolean
    reviewSearches?: Map<string, Track[]>
    linksOnly?: boolean
    allowOtherRelease?: boolean
    alternateCodes?: (source: Track) => Promise<string[]>
    fallback?: (source: Track) => Promise<ReleaseAdvice>
    assess?: (source: Track, scores: { recording: number; release: number }, status: string) => void
  },
) {
  const seen = new Map(spotify.tracks.map((t) => [code(t), t]))
  const editionKey = (t: Track) => {
    const key = titleKey(t)
    if (!options?.alternateCodes && !options?.allowOtherRelease) return key
    return key.replace(/œ/g, 'oe').replace(/\s(?:ft|feat|featuring)\s+.*$/, '')
  }
  const titles = new Set(spotify.tracks.map(editionKey))
  const pending = tracks.filter((t) => !previous?.has(t.id))
  const changes: Change[] = []
  // One run, one account. Reuse search results, never another edition's decision.
  const albums = new Map<string, string[] | null>()
  const searches = options?.reviewSearches ?? new Map<string, Track[]>()
  for (const source of pending) {
    signal.throwIfAborted()
    const key = code(source)
    const title = editionKey(source)
    progress(changes.length + 1, pending.length)
    if (key && seen.has(key)) {
      const existing = seen.get(key)!
      options?.assess?.(source, confidence(source, existing), 'existing')
      changes.push({ source, status: choosePlaylistSync(source, [existing]) ? 'present' : 'review' })
      continue
    }
    const reason = !key
      ? 'Missing Apple recording code'
      : !source.available
        ? 'Unavailable on Apple Music'
        : !source.seconds
          ? 'Missing duration'
          : titles.has(title)
            ? 'Possible existing edition'
            : !isCompilation(source) &&
                source.explicit === null &&
                (!words(source.album) || !words(source.albumArtist))
              ? 'Missing album evidence'
              : undefined
    if (reason) {
      changes.push({ source, status: 'review', reason })
      continue
    }
    const held = options?.held?.get(changes.length)
    if (held) {
      changes.push({ source, status: 'review', reason: held })
      continue
    }
    let candidates: Track[]
    let slot: Track | undefined
    const conflict = (t: Track) => code(t) === key && t.explicit !== (source.explicit ?? false)
    const ratingConflict = () => [...searches.values()].some((rows) => rows.some(conflict))
    let diagnostic = ''
    const assess = (scores: { recording: number; release: number }, status: string) =>
      options?.assess?.(source, scores, diagnostic + status)
    try {
      const alternatives = options?.alternateCodes
        ? { codes: await options.alternateCodes(source), found: 0, aligned: 0 }
        : undefined
      if (alternatives) {
        const { status, track } = await byBarcode(token, source, signal, albums)
        if (status === 'title or credits differ') slot = track
        diagnostic = 'barcode ' + status + ' · '
        if (track && status !== 'verified') diagnostic += creditSummary(source, track) + ' · '
        if ((track && conflict(track)) || ratingConflict()) {
          assess({ recording: 0, release: 0 }, 'rating conflict')
          changes.push({ source, status: 'review', reason: 'Rating conflict' })
          continue
        }
        if (status === 'verified' && track) {
          const scores = confidence(source, track)
          const shifted = scores.recording < 95
          assess(
            { recording: shifted ? 95 : scores.recording, release: 100 },
            shifted ? creditSummary(source, track) : 'exact slot',
          )
          if (titles.has(editionKey(track))) {
            changes.push({
              source,
              status: 'review',
              reason: 'Possible existing edition',
            })
            continue
          }
          seen.set(key, track)
          titles.add(title)
          titles.add(editionKey(track))
          changes.push({
            source,
            status: 'add',
            pick: track,
            reason: shifted
              ? 'Reconciled credits · exact barcode, disc and position'
              : 'Verified recording · exact barcode, disc and position',
          })
          continue
        }
      }
      candidates = options?.linksOnly
        ? []
        : await spotifyMatches(
            token,
            source,
            signal,
            options?.conserve,
            searches,
            !!options?.reviewSearches,
            alternatives,
          )
      if ((alternatives || options?.allowOtherRelease) && ratingConflict()) {
        assess({ recording: 0, release: 0 }, 'rating conflict')
        changes.push({ source, status: 'review', reason: 'Rating conflict' })
        continue
      }
      if (alternatives)
        diagnostic +=
          'alternate codes ' +
          alternatives.codes.length +
          ' · title hits ' +
          alternatives.found +
          ' · aligned ' +
          alternatives.aligned +
          ' · '
    } catch (error) {
      if (!(error instanceof SearchPaused && error.reason === 'budget' && options?.pausePreview)) throw error
      options.pausePreview(error.until)
      for (const remaining of pending.slice(changes.length))
        changes.push({
          source: remaining,
          deferred: true,
          status: 'review',
          reason: 'Not checked · search budget reached',
        })
      break
    }
    const ordinary = choosePlaylistSync(source, candidates)
    const review = options?.reviewSearches && !ordinary ? reviewMatch(source, candidates) : undefined
    let pick = ordinary ?? review?.pick
    let resolvedReason: string | undefined
    const confirmed = slot && review && !pick ? corroboratedRemix(source, slot, candidates) : undefined
    const remix = options?.alternateCodes && review && !pick ? artistRemix(source, candidates) : undefined
    if (confirmed) {
      pick = confirmed
      resolvedReason = 'Exact remix slot · original credits confirmed on a second release'
      assess({ recording: 95, release: 100 }, 'corroborated remix')
    } else if (remix) {
      pick = remix
      resolvedReason = 'Named remix · same recording and artist release'
      assess({ recording: 95, release: 85 }, 'named remix')
    } else if (options?.fallback && review && !pick) {
      const initial = resolveEdition(source, candidates)
      const advice = options.linksOnly || initial.needsAdvice ? await options.fallback(source) : undefined
      const pool =
        advice?.linked && !candidates.some((t) => t.id === advice.linked?.id)
          ? [...candidates, advice.linked]
          : candidates
      const result = advice ? resolveEdition(source, pool, advice) : initial
      pick = result.pick
      resolvedReason = result.reason
      if (options.alternateCodes && !pick)
        diagnostic +=
          candidates
            .slice(0, 3)
            .map((t) => creditSummary(source, t))
            .join(' | ') + ' · '
      assess(result, advice?.status ?? 'rules')
      if (advice?.status === 'deferred' || advice?.status === 'retry') {
        changes.push({ source, status: 'review', deferred: true, reason: review.reason })
        continue
      }
    } else if (pick) assess(confidence(source, pick), 'baseline')
    if (options?.allowOtherRelease && review && !pick) {
      const alternative = otherRelease(source, candidates)
      if (alternative) {
        pick = alternative.pick
        resolvedReason = alternative.reason
        assess({ recording: alternative.recording, release: alternative.release }, 'different release')
      }
    }
    if (review && pick && titles.has(editionKey(pick))) {
      changes.push({ source, status: 'review', reason: 'Possible existing edition' })
      continue
    }
    if (review && !pick) {
      changes.push({ source, status: 'review', reason: review.reason })
      continue
    }
    if (!pick) {
      const exact = candidates.filter((t) => code(t) === key)
      const best = rankReleases(source, exact, { library: new Set(), playlist: new Set() }, true)[0]
      changes.push({
        source,
        status: 'review',
        reason: !best
          ? 'No Spotify recording code match'
          : source.explicit === null || isCompilation(source)
            ? exact.some((t) => t.explicit !== null && t.explicit !== (source.explicit ?? false))
              ? 'Conflicting ratings'
              : (issue(source, best.track) ?? 'Multiple editions')
            : best.canChoose
              ? 'Multiple editions'
              : best.label,
      })
      continue
    }
    seen.set(key, pick)
    titles.add(title)
    if (review) titles.add(editionKey(pick))
    changes.push({
      source,
      pick,
      status: 'add',
      reason:
        resolvedReason ??
        review?.reason ??
        (isCompilation(source)
          ? 'Artist release · exact recording'
          : source.explicit === null
            ? 'Exact album · Apple unrated · Spotify non-explicit'
            : undefined),
    })
  }
  return changes
}

export type DetailChoices = { description?: boolean; cover?: boolean }

export async function applyPlaylistSync(
  access: Access,
  plan: Plan,
  signal: AbortSignal,
  choices: DetailChoices = {},
): Promise<Anchor> {
  const { apple, spotify, changes } = plan
  const current = await readSource(access, signal)
  if (
    spotify.publicId !== access.publicId ||
    spotify.name !== access.name ||
    !spotify.ownerId ||
    current.id !== apple.id ||
    (choices.cover && coverIdentity(current.artwork) !== coverIdentity(apple.artwork)) ||
    (choices.description && current.description !== apple.description) ||
    current.tracks.length !== apple.tracks.length ||
    current.tracks.some(
      (t, i) => t.available !== apple.tracks[i]!.available || identity(t) !== identity(apple.tracks[i]!),
    )
  )
    throw Error('The Apple playlist changed. Preview again before syncing.')
  const additions = changes.flatMap((c) => (c.pick ? [c.pick] : []))
  const description = choices.description ? apple.description : undefined
  if (choices.cover && (!apple.artwork || !plan.jpeg)) throw Error('Preview the cover before publishing.')
  const jpeg = choices.cover ? plan.jpeg : undefined
  const id =
    description || jpeg
      ? await appendPlaylistSync(access.token, spotify, additions, signal, { description, jpeg })
      : await appendPlaylistSync(access.token, spotify, additions, signal)
  return {
    description,
    artwork: jpeg ? coverIdentity(apple.artwork) : undefined,
    appleId: apple.id,
    spotifyId: id,
    ownerId: spotify.ownerId,
    seen: new Set(apple.tracks.map((t) => t.id)),
  }
}

// Confirm playlist identity only. Existing tracks are never candidates for a write.
export function startingPlaylist(library: Track[], shared: Track[]) {
  if (!library.length || library.length !== shared.length) return false
  const title = (t: Track) => words(t.title.split('(')[0]!)
  let exact = 0
  for (const [i, track] of library.entries()) {
    const other = shared[i]!
    if (track.id === other.id) exact++
    else if (code(track) || !title(track) || title(track) !== title(other)) return false
  }
  return exact / library.length >= 0.95
}
