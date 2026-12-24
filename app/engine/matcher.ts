import type { Batch, Candidate, Row, Scope, Track } from './types'

export function words(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function code(track: Pick<Track, 'isrc'>): string {
  const value = track.isrc.toUpperCase().replace(/[ -]/g, '')
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(value) ? value : ''
}

// Keep playback state out of the saved mapping. Playlist membership can change every run.
export function identity(t: Track): string {
  return JSON.stringify([
    t.id,
    t.title,
    t.artist,
    t.album,
    t.version,
    code(t),
    t.explicit,
    t.seconds,
    t.compilation,
    t.albumArtist,
  ])
}

const editions =
  /\b(live|remix|mix|version|dub|edit|acoustic|remaster(?:ed)?|karaoke|cover|instrumental|sped up|slowed|demo|extended|rework|bootleg|re recorded|radio edit|mono|stereo|clean|explicit)\b/g
const compilations =
  /\b(various artists|compilation|party hits|bar mitzvah|best of|greatest hits|now thats what i call)\b/
export const featureMarker = /\s+(?:feat(?:uring)?|ft)\.?\s+/i
const creditSeparator = /;|\s+(?:feat(?:uring)?|ft)\.?\s+/i

export function albumCredit(track: Track) {
  return words(track.albumArtist.split(creditSeparator)[0] ?? '')
}

export function isCompilation(track: Track, artist = albumCredit(track), album = words(track.album)) {
  return track.compilation || /^(?:various(?: artists)?|v a)$/.test(artist) || compilations.test(album)
}

export function songCredits(track: Pick<Track, 'artist' | 'title'>, splitGroups = false) {
  const [primary = '', ...guests] = track.artist.split(creditSeparator)
  const artist = words(primary)
  const addGuest = (_: string, guest: string) => {
    guests.push(...guest.split(creditSeparator))
    return ''
  }
  // Keep edition suffixes in the title, even if they follow a guest's name.
  const title = words(
    track.title
      .replace(/\s+[-–—]\s+(?:feat\.|ft\.|featuring)\s+([^()[\]]+)$/i, (match, guest: string) =>
        words(guest).match(editions) || /\s[-–—]\s/.test(guest) || !words(guest)
          ? match
          : addGuest(match, guest),
      )
      .replace(/\s*[(\[](?:feat(?:uring)?|ft)\.?\s+([^\])]+)[\])]/gi, addGuest),
  )
  const names = splitGroups ? guests.flatMap((guest) => guest.split(/\s+&\s+|,\s+/)) : guests
  const credits = [...new Set(names.map(words).filter((name) => name && name !== artist))].sort().join(';')
  return { artist, title, credits }
}

// Only an explicit feature permits moving guests between fields. Preserve
// the lead and the boundaries of structured artist names.
export function featureCredits(track: Track, splitGroups: boolean) {
  const [artists = '', ...featured] = track.artist.split(featureMarker)
  const [lead = '', ...others] = artists.split(';')
  const { artist, title, credits } = songCredits(
    { artist: [lead, ...featured].join(';'), title: track.title },
    splitGroups,
  )
  return { artist, title, declared: credits, others: others.map(words) }
}

export function sameFeature(a: Track, b: Track) {
  const exact = compareFeatures(a, b, false)
  return exact === false ? compareFeatures(a, b, true) : exact
}

function compareFeatures(a: Track, b: Track, splitGroups: boolean) {
  const left = featureCredits(a, splitGroups)
  const right = featureCredits(b, splitGroups)
  if (!left.declared && !right.declared) return undefined
  if (!left.artist || left.artist !== right.artist || !left.title || left.title !== right.title) return false
  if (left.declared && right.declared && left.declared !== right.declared) return false
  const names = left.declared || right.declared
  const guests = names.split(';')
  for (const side of [left, right]) {
    if (!side.declared && !guests.every((g) => side.others.includes(g))) return false
  }
  const coLeads = (names: string[]) => names.filter((n) => !guests.includes(n)).join(';')
  return coLeads(left.others) === coLeads(right.others)
}

function describe(track: Track) {
  const { artist, title, credits } = songCredits(track)
  const album = words(track.album)
  const version = words(track.version)
  const qualifiers = [...new Set((title + ' ' + album + ' ' + version).match(editions))].sort().join()
  const albumArtist = albumCredit(track)
  const compilation = isCompilation(track, albumArtist, album)
  const isrc = code(track)
  const base = words(title.replace(editions, ''))
  const titleKey = artist && base ? JSON.stringify([artist, base]) : ''
  const recordingKey = isrc
    ? JSON.stringify([isrc, artist, title, qualifiers, track.explicit, version])
    : `id:${track.id}`
  return {
    track,
    artist,
    credits,
    title,
    album,
    albumArtist,
    version,
    qualifiers,
    compilation,
    isrc,
    titleKey,
    recordingKey,
  }
}

export function recordingIdentity(track: Track) {
  return describe(track).recordingKey
}

type Facts = ReturnType<typeof describe>

function conflicts(a: Facts, b: Facts): string[] {
  const source = a.track
  const track = b.track
  const reasons: string[] = []
  if (!track.available) reasons.push('Unavailable in this storefront')
  if (!a.artist || a.artist !== b.artist) reasons.push('Artist differs')
  const feature =
    a.artist === b.artist && a.title === b.title && (a.credits || b.credits)
      ? sameFeature(source, track)
      : undefined
  if (feature === false || (feature === undefined && a.credits && b.credits && a.credits !== b.credits))
    reasons.push('Featured artists differ')
  const differentMasters = /\b(?:remaster|remastered)\b/.test(a.qualifiers) && a.album !== b.album
  if (
    !a.title ||
    a.title !== b.title ||
    a.qualifiers !== b.qualifiers ||
    a.version !== b.version ||
    differentMasters
  )
    reasons.push('Title or version differs')
  if (source.explicit !== track.explicit)
    reasons.push(
      source.explicit === null || track.explicit === null
        ? 'Content rating unknown'
        : 'Explicit and clean versions differ',
    )
  if (source.seconds && track.seconds && Math.abs(source.seconds - track.seconds) > 3)
    reasons.push('Length differs by more than 3 seconds')
  if (a.isrc && b.isrc && a.isrc !== b.isrc) reasons.push('Recording codes differ')
  return reasons
}

export function eligibleForSuggestion(source: Track, candidate: Track): boolean {
  const target = describe(candidate)
  return !!target.album && !target.compilation && conflicts(describe(source), target).length === 0
}

function compare(a: Facts, b: Facts, sameService: boolean): Candidate {
  const track = b.track
  const exact = sameService && track.id === a.track.id && !track.id.startsWith('local-row-')
  const sameCode = !!a.isrc && a.isrc === b.isrc
  const sameAlbum = !!a.album && a.album === b.album
  const reasons = conflicts(a, b)
  const compatible = (sameCode || exact) && !reasons.length
  if (b.compilation) reasons.push('Compilation release')
  if (!sameCode && !exact) reasons.push('No shared recording code')
  const family = (album: string) =>
    album.replace(/ (?:deluxe|expanded|bonus track|anniversary)(?: edition)?$/, '')
  const ownedEdition = track.library && (a.artist === b.albumArtist || family(a.album) === family(b.album))
  if (!sameAlbum && !ownedEdition) reasons.push('Album unconfirmed')
  if (!b.album) reasons.push('Missing album')
  const safe = reasons.length === 0
  const rank =
    (safe ? 100 : 0) +
    (compatible ? 40 : 0) +
    (track.available ? 10 : 0) +
    (track.library ? 5 : 0) +
    (exact ? 3 : 0) +
    (sameAlbum ? 2 : 0) -
    (b.compilation ? 15 : 0) -
    reasons.length
  return { track, reasons, rank, safe, compatible }
}

// Catalog search also returns near matches outside the library index.
export function compareCatalogRelease(source: Track, track: Track) {
  const a = describe(source)
  const b = describe(track)
  const aligned = sameFeature(source, track)
  const creditsAgree =
    aligned ??
    (a.credits === b.credits &&
      source.artist.split(';').slice(1).map(words).join(';') ===
        track.artist.split(';').slice(1).map(words).join(';'))
  return {
    ...compare(a, b, false),
    creditsAgree,
    recording: a.isrc && a.recordingKey === b.recordingKey ? b.recordingKey : null,
  }
}

function indexCatalog(tracks: Track[], sameService: boolean) {
  const index = new Map<string, Facts[]>()
  function keys(facts: Facts) {
    return [facts.titleKey, facts.isrc, sameService ? 'id:' + facts.track.id : ''].filter(Boolean)
  }
  for (const track of tracks) {
    const facts = describe(track)
    for (const key of keys(facts)) {
      const group = index.get(key)
      if (group) group.push(facts)
      else index.set(key, [facts])
    }
  }
  return (song: Track): Candidate[] => {
    const source = describe(song)
    const pool = new Set(keys(source).flatMap((key) => index.get(key) ?? []))
    return [...pool]
      .map((target) => compare(source, target, sameService))
      .sort((a, b) => b.rank - a.rank || (a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0))
  }
}

export function plan(batch: Batch, choices: Record<string, string> = {}): Row[] {
  return planner(batch)(choices)
}

// Choices never change which releases match, so keep the matches and rerun only the decisions.
export function planner(batch: Batch) {
  const matches = matchSource(batch)
  const recordingKeys = new Map<Track, string>()
  function recordingKey(track: Track) {
    const key = recordingKeys.get(track) ?? recordingIdentity(track)
    recordingKeys.set(track, key)
    return key
  }
  return (choices: Record<string, string>) => decide(matches, choices, recordingKey)
}

type Match = Pick<Row, 'song' | 'key' | 'candidates'>

// Separate from planner() so the library index is freed once matching is done.
function matchSource({ source, destination, scope }: Batch): Match[] {
  const find = indexCatalog(destination, scope[1] === scope[2])
  return source.map((song) => ({
    song,
    key: JSON.stringify([scope, identity(song)]),
    candidates: find(song),
  }))
}

function decide(
  matches: Match[],
  choices: Record<string, string>,
  recordingKey: (track: Track) => string,
): Row[] {
  const seen = new Set<string>()
  const recordings = new Set<string>()
  return matches.map(({ song, key, candidates }): Row => {
    const choice = choices[key]
    const row = { song, candidates, key, remembered: choice !== undefined }
    if (choice === 'skip') return { ...row, state: 'skip', reason: 'Skipped by you' }
    const review = (reason: string): Row => ({ ...row, state: 'review', reason })
    const already = candidates.find((c) => c.compatible && c.track.inPlaylist)
    const [top, runnerUp] = candidates.filter((c) => c.safe)
    let chosen = already ?? top
    if (choice !== undefined) {
      const saved = candidates.find((c) => c.track.available && identity(c.track) === choice)
      if (!saved) return review('Saved release changed or disappeared')
      if (already && !saved.track.inPlaylist)
        return review('Saved choice conflicts with an existing playlist copy')
      chosen = saved
    } else if (!already) {
      if (!top) return review(candidates[0]?.reasons[0] ?? 'No candidate in this snapshot')
      if (runnerUp?.rank === top.rank) return review('Two equally good releases')
      const possibleDuplicate = candidates.some(
        (c) =>
          (c.track.inPlaylist || (!top.track.library && c.track.library)) &&
          (c.compatible || !code(c.track) || code(c.track) === code(song)),
      )
      if (possibleDuplicate) return review('Check a possible library duplicate')
    }
    if (!chosen) return review('No candidate in this snapshot')
    const track = chosen.track
    const recording = recordingKey(track)
    const repeated = seen.has(track.id) || recordings.has(recording)
    seen.add(track.id)
    recordings.add(recording)
    if (repeated || track.inPlaylist)
      return {
        ...row,
        track,
        state: 'present',
        reason: repeated
          ? 'Repeated in source'
          : chosen.reasons.includes('Compilation release')
            ? 'Already in playlist on a compilation'
            : 'Already in playlist',
      }
    return {
      ...row,
      track,
      state: track.library ? 'reuse' : 'add',
      reason: row.remembered
        ? 'Your saved choice'
        : track.library
          ? 'Same recording in library'
          : 'Recording and album match',
    }
  })
}

export function suggest(rows: Row[], index: number) {
  const current = rows[index]?.track
  if (!current) return null
  const neighbors = new Map<string, string[]>()
  const seen = new Set([describe(current).recordingKey])
  for (const { track } of rows.slice(Math.max(0, index - 3), index + 4)) {
    if (!track) continue
    const key = describe(track).recordingKey
    if (seen.has(key)) continue
    seen.add(key)
    for (const name of new Set(track.playlists)) {
      if (current.playlists.includes(name)) continue
      const titles = neighbors.get(name)
      if (titles) titles.push(track.title)
      else neighbors.set(name, [track.title])
    }
  }
  const [best, next] = [...neighbors].sort((a, b) => b[1].length - a[1].length)
  if (!best || best[1].length < 2 || best[1].length === next?.[1].length) return null
  return { playlist: best[0], neighbors: best[1] }
}

export function manifest(rows: Row[], scope: Scope) {
  return {
    scope,
    mode: 'preview' as const,
    complete: rows.every((row) => row.state !== 'review'),
    append: rows.flatMap((r) => ((r.state === 'add' || r.state === 'reuse') && r.track ? [r.track.id] : [])),
    audit: rows.map(({ song, track, state, reason }, i) => ({
      source: song.id,
      title: song.title,
      artist: song.artist,
      ...(song.time ? { timestamp: song.time } : {}),
      ...(scope[1] === 'DJ set' ? { suggestion: suggest(rows, i) } : {}),
      ...(track ? { target: track.id, album: track.album } : {}),
      state,
      reason,
    })),
  }
}
