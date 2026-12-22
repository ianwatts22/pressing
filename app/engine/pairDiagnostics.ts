import type { Track } from './types'
import { isCompilation, code, words, sameFeature, songCredits, compareCatalogRelease } from './matcher'
import { codeOnlyPairs, pairPositions, complete, titleKey, coveredRepeats, type Lists } from './pairSync'

// Aggregate only. Never return metadata from a listener's playlist.
function disagreement(a: Track, b: Track) {
  const split = (t: Track) => t.artist.split(/;|,\s+|\s+&\s+/).map(words)
  const left = split(a),
    right = split(b)
  const credit =
    words(a.artist) === words(b.artist)
      ? 'same'
      : sameFeature(a, b)
        ? 'feature'
        : [...left].sort().join(';') === [...right].sort().join(';')
          ? 'sameNames'
          : left[0] !== right[0]
            ? 'lead'
            : [...left, ...right].every(
                  (n) =>
                    (left.includes(n) && right.includes(n)) ||
                    (' ' + words(a.title + ' ' + b.title) + ' ').includes(' ' + n + ' '),
                )
              ? 'inTitle'
              : 'other'
  const title =
    words(a.title) === words(b.title)
      ? 'same'
      : songCredits(a).title === songCredits(b).title
        ? 'feature'
        : titleKey(a) === titleKey(b)
          ? 'alias'
          : 'different'
  const version = compareCatalogRelease(a, b).reasons.includes('Title or version differs')
    ? 'version'
    : 'compatible'
  const album = (t: Track) => words(t.album.replace(/\s+[-–—]\s+(?:single|ep)$/i, ''))
  return [
    credit,
    left[0] === right[0]
      ? left.length === right.length
        ? 'sameSize'
        : left.length > right.length
          ? 'moreApple'
          : 'moreSpotify'
      : 'leadDiff',
    words(a.albumArtist) && words(a.albumArtist) === words(b.albumArtist) ? 'albumOwner' : 'noOwner',
    title,
    title === 'different'
      ? words(a.title).startsWith(words(b.title) + ' ') || words(b.title).startsWith(words(a.title) + ' ')
        ? 'suffix'
        : 'otherTitle'
      : 'aligned',
    version,
    album(a) === album(b) ? 'sameAlbum' : 'otherAlbum',
    !a.releaseSlot || !b.releaseSlot
      ? 'missingSlot'
      : a.releaseSlot === b.releaseSlot
        ? 'slot'
        : a.releaseSlot.split('/').slice(1).join('/') === b.releaseSlot.split('/').slice(1).join('/')
          ? 'date'
          : 'differentSlot',
    a.seconds === b.seconds
      ? 'exactDuration'
      : Math.abs(a.seconds! - b.seconds!) <= 0.25
        ? 'nearDuration'
        : 'rounded',
    isCompilation(a) || isCompilation(b) ? 'compilation' : 'artistRelease',
    a.explicit === null ? (b.explicit ? 'conflict' : 'unrated') : 'rated',
    Math.abs(a.seconds! - b.seconds!) > 1 ? '2-3s' : '0-1s',
  ].join('/')
}

export function pairDiagnostics({ apple, spotify }: Lists) {
  const covered = pairPositions({ apple, spotify })
  const sides = { apple, spotify }
  function report(side: keyof Lists) {
    const other = side === 'apple' ? 'spotify' : 'apple'
    const tracks = sides[side]
    const remaining = new Set(covered[side])
    const repeats = coveredRepeats(tracks, covered[side])
    for (const n of repeats) remaining.add(n)
    const group = (key: (t: Lists['apple'][number]) => string) => {
      const index = new Map<string, Lists['apple']>()
      for (const t of sides[other]) {
        const k = key(t)
        if (!k) continue
        const existing = index.get(k)
        if (existing) existing.push(t)
        else index.set(k, [t])
      }
      return index
    }
    const byCode = group(code),
      byTitle = group(titleKey)
    const keys = new Set(byCode.keys())
    const counts: Record<string, number> = {}
    const bump = (reason: string) => {
      counts[reason] = (counts[reason] ?? 0) + 1
    }
    for (const [i, t] of tracks.entries()) {
      if (remaining.has(i + 1)) continue
      const sameCode = byCode.get(code(t)) ?? []
      const sameTitle = byTitle.get(titleKey(t)) ?? []
      const picks = sameCode.length ? sameCode : sameTitle
      const reason = !code(t)
        ? 'noCode'
        : sameCode.length
          ? 'sameCode'
          : keys.has(code(t))
            ? 'repeat'
            : !complete(t)
              ? 'incomplete'
              : sameTitle.length
                ? 'sameTitle'
                : 'lookup'
      if (reason === 'lookup') keys.add(code(t))
      if (!picks.length) {
        bump(reason)
        continue
      }
      if (picks.length > 1) {
        bump(reason + '-multiple')
        continue
      }
      const s = picks[0]!
      const delta = t.seconds && s.seconds ? Math.abs(t.seconds - s.seconds) : Infinity
      const a = side === 'apple' ? t : s
      const sp = side === 'apple' ? s : t
      const mismatch =
        !s.available || !t.available
          ? 'unavailable'
          : (a.explicit !== null && sp.explicit === null) || (a.explicit === null && sp.explicit === true)
            ? 'ratingMissing'
            : !complete(t) || !complete(s)
              ? 'incomplete'
              : t.explicit !== null && s.explicit !== null && t.explicit !== s.explicit
                ? 'rating'
                : delta > 3
                  ? 'duration'
                  : delta > 1
                    ? 'closeDuration'
                    : !words(s.artist) || words(s.artist) !== words(t.artist)
                      ? 'credit'
                      : !words(s.title) ||
                          words(t.title) !== words(s.title) ||
                          words(t.version) !== words(s.version)
                        ? 'version'
                        : !words(s.album) || words(s.album) !== words(t.album)
                          ? 'release'
                          : 'aligned'
      bump(reason + '-' + mismatch)
    }
    return {
      entries: tracks.length,
      covered: covered[side].length,
      repeats: repeats.length,
      remaining: counts,
    }
  }
  const { left, right, codes } = codeOnlyPairs({ apple, spotify }, covered)
  const byCode = new Map<string, Track[]>()
  for (const song of right) {
    const k = code(song)
    const group = byCode.get(k) ?? []
    group.push(song)
    byCode.set(k, group)
  }
  const gaps: Record<string, number> = {}
  for (const i of codes.apple) {
    const a = left[i - 1]!
    const reasons = new Set(
      (byCode.get(code(a)) ?? [])
        .filter(
          (s) =>
            s.available &&
            s.seconds &&
            Math.abs(a.seconds! - s.seconds) <= 3 &&
            (a.explicit === null || s.explicit === a.explicit),
        )
        .map((s) => disagreement(a, s)),
    )
    const key = reasons.size === 1 ? [...reasons][0]! : 'multiple'
    gaps[key] = (gaps[key] ?? 0) + 1
  }
  return {
    apple: report('apple'),
    spotify: report('spotify'),
    codePairs: covered.apple.length + codes.apple.length,
    gaps,
  }
}
