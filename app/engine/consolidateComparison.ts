import { sameAlbum } from './audit'
import { code, compareCatalogRelease, songCredits } from './matcher'
import type { Track } from './types'

function index(tracks: Track[]) {
  const codes = new Map<string, number[]>()
  const titles = new Set<string>()
  tracks.forEach((t, i) => {
    const key = code(t)
    if (key) {
      const group = codes.get(key) ?? []
      group.push(i)
      codes.set(key, group)
    }
    titles.add(songCredits(t).title)
  })
  return { codes, titles }
}

function readable(t: Track) {
  return (
    !!code(t) &&
    !!t.artist.trim() &&
    !!t.title.trim() &&
    !!t.album.trim() &&
    t.available &&
    typeof t.explicit === 'boolean' &&
    !!t.seconds &&
    t.seconds > 0 &&
    Number.isFinite(t.seconds)
  )
}

// Match occurrences one-to-one. Counts alone hide repeated songs and changed editions.
export function comparePlaylists(spotify: Track[], apple: Track[], incomplete: boolean) {
  const left = index(spotify)
  const right = index(apple)
  const used = new Set<number>()
  const paired = new Set<number>()
  spotify.forEach((source, i) => {
    if (!readable(source)) return
    const slot = right.codes.get(code(source))?.find((j) => {
      if (used.has(j)) return false
      const target = apple[j]!
      if (!readable(target) || !sameAlbum(source, target)) return false
      const check = compareCatalogRelease(source, target)
      return check.compatible && check.creditsAgree
    })
    if (slot === undefined) return
    paired.add(i)
    used.add(slot)
  })
  function rest(tracks: Track[], matched: Set<number>, other: ReturnType<typeof index>) {
    return tracks.flatMap((track, i) => {
      if (matched.has(i)) return []
      const review =
        incomplete ||
        !readable(track) ||
        other.codes.has(code(track)) ||
        other.titles.has(songCredits(track).title)
      return [{ track, position: i + 1, review }]
    })
  }
  return { matched: paired.size, spotify: rest(spotify, paired, right), apple: rest(apple, used, left) }
}
