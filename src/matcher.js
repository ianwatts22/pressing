const words = (value) =>
  String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const title = (t) => words(t.title.replace(/\s*[(\[]feat(?:uring)?\.? [^\])]+[\])]/gi, ''))
const artist = (t) => words(t.artist.split(/;|\s+feat(?:uring)?\.?\s+/i)[0])
const variant =
  /\b(live|remix|mix|version|dub|edit|acoustic|remaster(?:ed)?|karaoke|cover|instrumental|sped up|slowed|demo|extended|rework|bootleg|re recorded|radio edit|mono|stereo|clean|explicit)\b/g
const qualifiers = (t) =>
  [...new Set((title(t) + ' ' + words(t.album) + ' ' + words(t.version)).match(variant))].sort().join()
const base = (t) => words(title(t).replace(variant, ''))
const code = (t) => {
  const value = String(t.isrc ?? '')
    .toUpperCase()
    .replace(/[ -]/g, '')
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(value) ? value : ''
}
const compilation = (t) =>
  t.compilation === true ||
  words(t.albumArtist) === 'various artists' ||
  /\b(various artists|compilation|party hits|bar mitzvah|best of|greatest hits|now thats what i call)\b/.test(
    words(t.album),
  )
const identity = (t) =>
  JSON.stringify([
    t.id,
    words(t.title),
    words(t.artist),
    words(t.album),
    t.version,
    code(t),
    t.explicit,
    t.seconds,
    t.compilation,
    t.albumArtist,
  ])

function compare(source, track) {
  const sameCode = !!code(source) && code(source) === code(track)
  const sameAlbum = !!words(source.album) && words(source.album) === words(track.album)
  const reasons = []
  if (track.available === false) reasons.push('Unavailable in this storefront')
  if (artist(source) !== artist(track)) reasons.push('Artist differs')
  if (
    title(source) !== title(track) ||
    qualifiers(source) !== qualifiers(track) ||
    words(source.version) !== words(track.version)
  )
    reasons.push('Title or version differs')
  if (source.explicit != null && track.explicit != null && source.explicit !== track.explicit)
    reasons.push('Explicit and clean versions differ')
  if (source.seconds && track.seconds && Math.abs(source.seconds - track.seconds) > 3)
    reasons.push('Length differs by more than 3 seconds')
  if (code(source) && code(track) && !sameCode) reasons.push('Recording codes differ')
  const blocked = !!reasons.length
  if (compilation(track)) reasons.push('Compilation release')
  if (!sameCode) reasons.push('No shared recording code')
  if (!sameAlbum && !track.library) reasons.push('Album unconfirmed')
  if (!track.album) reasons.push('Missing album')
  if ((source.explicit == null) !== (track.explicit == null)) reasons.push('Content rating unknown')
  const rank =
    (blocked ? -100 : 0) +
    (compilation(track) ? -30 : 0) +
    (sameCode ? 12 : 0) +
    (track.library ? 5 : 0) +
    (sameAlbum ? 3 : 0)
  return { track, reasons, rank, safe: !reasons.length, compatible: sameCode && !blocked }
}

function indexCatalog(tracks) {
  const index = new Map()
  for (const track of tracks) {
    const keys = ['t:' + base(track), code(track) && 'i:' + code(track)]
    for (const key of keys.filter(Boolean)) {
      if (!index.has(key)) index.set(key, [])
      index.get(key).push(track)
    }
  }
  return (source) => {
    const pool = new Set([
      ...(index.get('t:' + base(source)) ?? []),
      ...(index.get('i:' + code(source)) ?? []),
    ])
    return [...pool]
      .filter((t) => artist(t) === artist(source) || (code(t) && code(t) === code(source)))
      .map((t) => compare(source, t))
      .sort((a, b) => b.rank - a.rank)
  }
}

// A choice belongs to one local profile, direction and storefront. Revalidate both ends on replay.
function plan({ source, destination, scope }, choices = {}) {
  const find = indexCatalog(destination)
  const seen = new Set()
  const recordings = new Set()
  return source.map((song) => {
    const key = JSON.stringify([scope, identity(song)])
    const candidates = find(song)
    const choice = choices[key]
    const saved = candidates.find((c) => identity(c.track) === choice && c.track.available !== false)
    const [top, next] = candidates.filter((c) => c.safe)
    const tied = next && top.rank === next.rank
    const already = candidates.find((c) => c.compatible && c.track.inPlaylist)
    const possibleDuplicate =
      top &&
      !top.track.library &&
      candidates.some(
        (c) => c.track.library && (c.compatible || (!code(c.track) && title(c.track) === title(song))),
      )
    const chosen = choice !== undefined ? saved : (already ?? (tied || possibleDuplicate ? null : top))
    const row = { song, candidates, key, remembered: choice !== undefined }
    if (choice === 'skip') return { ...row, state: 'skip', reason: 'Skipped by you' }
    if (!chosen) {
      const reason = choice
        ? 'Saved release changed or disappeared'
        : tied
          ? 'Two equally good releases'
          : possibleDuplicate
            ? 'Check a possible library duplicate'
            : (candidates[0]?.reasons[0] ?? 'No candidate in this snapshot')
      return { ...row, state: 'review', reason }
    }
    const track = chosen.track
    const recording = JSON.stringify([
      code(track),
      artist(track),
      title(track),
      qualifiers(track),
      track.explicit,
      words(track.version),
    ])
    const repeat = seen.has(track.id) || (code(track) && recordings.has(recording))
    if (saved && already && !track.inPlaylist) {
      return { ...row, state: 'review', reason: 'Saved choice conflicts with an existing playlist copy' }
    }
    if (code(track)) recordings.add(recording)
    seen.add(track.id)
    const state = repeat || track.inPlaylist ? 'present' : track.library ? 'reuse' : 'add'
    const reason = repeat
      ? 'Repeated in source'
      : track.inPlaylist
        ? 'Already in playlist'
        : saved
          ? 'Your saved choice'
          : track.library
            ? 'Same recording in library'
            : 'Recording and album match'
    return { ...row, state, reason, track }
  })
}

function suggest(rows, index) {
  const current = rows[index].track
  if (!current) return null
  const neighbors = new Map()
  const seen = new Set([current.id])
  for (const { track } of rows.slice(Math.max(0, index - 3), index + 4)) {
    if (!track || seen.has(track.id)) continue
    seen.add(track.id)
    for (const name of track.playlists ?? []) {
      if (current.playlists?.includes(name)) continue
      if (!neighbors.has(name)) neighbors.set(name, [])
      neighbors.get(name).push(track.title)
    }
  }
  const [best, next] = [...neighbors.entries()].sort((a, b) => b[1].length - a[1].length)
  if (!best || best[1].length < 2 || best[1].length === next?.[1].length) return null
  return { playlist: best[0], neighbors: best[1] }
}

function manifest(rows, scope) {
  return {
    scope,
    mode: 'preview',
    complete: rows.every((r) => r.state !== 'review'),
    append: rows.filter((r) => ['add', 'reuse'].includes(r.state)).map((r) => r.track.id),
    audit: rows.map(({ song, track, state, reason }, i) => ({
      source: song.id,
      title: song.title,
      artist: song.artist,
      timestamp: song.time || undefined,
      suggestion: scope[1] === 'DJ set' ? suggest(rows, i) : undefined,
      target: track?.id,
      album: track?.album,
      state,
      reason,
    })),
  }
}
const matcher = { plan, manifest, identity, words, code, suggest }
if (typeof module !== 'undefined') module.exports = matcher
