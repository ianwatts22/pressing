import { code, compareCatalogRelease, isCompilation, sameFeature, songCredits, words } from './matcher'
import { albumFamily, editionName, editionRank } from './editions'
import type { Track } from './types'

const names = (credit: string) => credit.split(/;|\s+&\s+|,\s+/).map(words)
const album = (t: Track) => words(t.album.replace(/\s+[-–—]\s+(single|ep)$/i, ''))
const same = (a: string[], b: string[]) => a.join(';') === b.join(';')
const sorted = (a: string[]) => [...a].sort()
const distinct = (a: string[]) => a.every(Boolean) && new Set(a).size === a.length

// Require the entire added credit to be named in the same version on both sides.
function credits(a: Track, b: Track) {
  const left = names(a.artist)
  const right = names(b.artist)
  if (!distinct(left) || !distinct(right)) return
  if (sameFeature(a, b) || sameFeature({ ...a, artist: a.artist.replace(/\s+&\s+|,\s+/g, ';') }, b))
    return 'feature'
  if (!words(a.title) || words(a.title) !== words(b.title)) return
  if (same(left, right)) return 'exact'
  if (
    same(sorted(left), sorted(right)) &&
    !/\b(?:feat|ft|featuring)\b/i.test([a.artist, b.artist, a.title, b.title].join(' '))
  )
    return 'joint billing'
  if (left[0] !== right[0]) return
  const mix = a.title.match(/(?:\(|\[|\s[-–—]\s)([^()[\]]+?)\s+(?:remix|extended mix|mix)[)\]]?$/i)
  if (!mix) return
  const remixers = names(mix[1]!)
  if (!distinct(remixers) || remixers.includes(left[0]!)) return
  const base = (list: string[]) => list.filter((n) => !remixers.includes(n))
  if (same(base(left), base(right)) && remixers.every((n) => left.includes(n) || right.includes(n)))
    return 'named remixer'
}

function inspect(a: Track, b: Track) {
  if (!b.available || !a.available) return 'Unavailable'
  if (!a.seconds || !b.seconds || Math.abs(a.seconds - b.seconds) > 1) return 'Duration'
  if (compareCatalogRelease(a, b).reasons.includes('Title or version differs'))
    return 'Title or version differs'
  const credit = credits(a, b)
  const left = names(a.albumArtist)
  const right = names(b.albumArtist)
  const equal = !!album(a) && album(a) === album(b)
  const owners = same(sorted(left), sorted(right))
  const artist = names(b.artist)
  const owned = right[0] === artist[0] && right.every((n) => artist.includes(n))
  const release = equal ? 'same' : editionName(a) + '/' + editionName(b)
  const artistDelta = () => {
    const source = names(a.artist)
    const added = artist.filter((n) => !source.includes(n))
    const lost = source.filter((n) => !artist.includes(n))
    const mentioned = (n: string) => (' ' + words(a.title) + ' ').includes(' ' + n + ' ')
    if (source[0] !== artist[0]) return 'lead changes'
    if (!lost.length && added.length && added.every(mentioned)) return 'additional credit in title'
    if (!added.length && lost.length && lost.every(mentioned)) return 'omitted credit in title'
    return 'credits'
  }
  const flags = [
    isCompilation(b) ? 'compilation' : '',
    credit ??
      (words(a.title) === words(b.title)
        ? artistDelta()
        : songCredits(a).title === songCredits(b).title
          ? 'guest'
          : 'title'),
    release,
    owners ? '' : owned ? 'artist release' : 'owner differs',
  ]
    .filter(Boolean)
    .join(' · ')
  if (!credit || !album(b) || !distinct(right)) return flags
  // Preserve a compilation the listener picked only when both catalogs agree on the release.
  if (isCompilation(b)) {
    if (isCompilation(a) && credit !== 'joint billing' && owners && words(a.album) === words(b.album))
      return { track: b, reason: credit + ' · same source compilation', rank: 3 }
    return flags
  }
  if (credit === 'joint billing' && (!equal || !owners || !owned)) return flags
  if (equal && owners && distinct(left) && !isCompilation(a))
    return { track: b, reason: credit + ' · same album', rank: 0 }
  if (credit !== 'joint billing' && equal && owners && distinct(left))
    return { track: b, reason: credit + ' · same release credits', rank: 1 }
  const sharedLead = left.includes(artist[0]!) && right.includes(artist[0]!)
  const onlyPerformers = [...left, ...right].every((n) => artist.includes(n))
  if (credit !== 'joint billing' && equal && sharedLead && onlyPerformers)
    return { track: b, reason: credit + ' · shared album lead', rank: 1 }
  if (!owned || credit === 'joint billing') return flags
  if (equal && left.every((n) => artist.includes(n)) && left.includes(right[0]!))
    return { track: b, reason: credit + ' · same artist release', rank: 1 }
  if (
    /\b(live|remaster(?:ed)?|mixed|dj mix|karaoke|acoustic|instrumental|edit|dub|demo|cover|sped up|slowed)\b/.test(
      album(a) + ' ' + album(b),
    )
  )
    return flags
  if (
    isCompilation(a) ||
    (sharedLead && onlyPerformers && (a.isSingle || b.isSingle)) ||
    (owners && (a.isSingle || b.isSingle || albumFamily(album(a)) === albumFamily(album(b))))
  )
    return { track: b, reason: credit + ' · artist edition', rank: 2 }
  return flags
}

// The private daily worker and its repair previews use the same recording checks.
export function reviewMatch(source: Track, candidates: Track[]) {
  const exact = candidates.filter((t) => code(source) && code(t) === code(source))
  if (!exact.length) return { reason: 'No matching recording code' }
  if (exact.some((t) => t.explicit !== (source.explicit ?? false))) return { reason: 'Rating conflict' }
  const checks = exact.map((t) => inspect(source, t))
  const valid = checks.filter((t) => typeof t !== 'string').sort((a, b) => a.rank - b.rank)
  const first = valid[0]
  if (!first) return { reason: [...new Set(checks)].slice(0, 3).join(' / ') }
  const peers = valid.filter((v) => v.rank === first.rank)
  if (peers.length > 1) {
    if (peers.some((p) => p.track.isSingle === undefined)) return { reason: 'Unknown edition type' }
    const original = peers.filter(
      ({ track: t }) => album(t) === album(source) && t.isSingle === source.isSingle,
    )
    const pool = original.length ? original : peers
    const tier = Math.min(...pool.map((p) => editionRank(p.track)))
    const preferred = pool.filter((p) => editionRank(p.track) === tier)
    if (preferred.length === 1)
      return { pick: preferred[0]!.track, reason: preferred[0]!.reason + ' · preferred edition' }
    // Distinguish reissues using the album release day, disc and track number.
    if (source.releaseSlot && preferred.every(({ track }) => track.releaseSlot)) {
      const aligned = preferred.filter(
        ({ track }) =>
          track.releaseSlot === source.releaseSlot &&
          album(track) === album(source) &&
          track.isSingle === source.isSingle &&
          isCompilation(track) === isCompilation(source) &&
          same(sorted(names(track.albumArtist)), sorted(names(source.albumArtist))),
      )
      const ref = aligned[0]?.track
      if (
        ref &&
        aligned.every(
          ({ track: t }) =>
            t.title === ref.title &&
            t.version === ref.version &&
            t.artist === ref.artist &&
            t.album === ref.album &&
            t.albumArtist === ref.albumArtist &&
            t.seconds === ref.seconds,
        )
      )
        return {
          pick: aligned.map((p) => p.track).sort((a, b) => a.id.localeCompare(b.id))[0]!,
          reason: 'Same recording, release date, disc and track number',
        }
    }
    const reference = preferred[0]!.track
    const sameRelease = preferred.every(
      ({ track: t }) =>
        t.album === reference.album &&
        t.artist === reference.artist &&
        t.albumArtist === reference.albumArtist &&
        t.title === reference.title &&
        t.version === reference.version &&
        album(t) === album(source) &&
        t.isSingle !== undefined &&
        t.isSingle === source.isSingle &&
        same(names(t.albumArtist), names(source.albumArtist)) &&
        words(t.title) === words(source.title) &&
        same(names(t.artist), names(source.artist)) &&
        t.seconds === source.seconds &&
        t.releaseSlot === reference.releaseSlot &&
        (!source.releaseSlot || !t.releaseSlot || t.releaseSlot === source.releaseSlot) &&
        t.compilation === source.compilation,
    )
    if (sameRelease)
      return {
        pick: preferred.map((p) => p.track).sort((a, b) => a.id.localeCompare(b.id))[0]!,
        reason: 'Identical recording, duration and release metadata',
      }
    return { reason: 'Multiple matching editions' }
  }
  return { pick: first.track, reason: first.reason }
}
