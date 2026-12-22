import { isCompilation, words } from './matcher'
import type { Track } from './types'

export function editionName(track: Track) {
  if (isCompilation(track)) return 'Compilation'
  const name = words(track.album)
  if (!name) return 'Unknown release'
  if (
    track.isSingle === true ||
    / ep$/.test(name) ||
    (track.isSingle === undefined && (/ single$/.test(name) || name === words(track.title)))
  )
    return 'Single / EP'
  if (/\b(deluxe|expanded|bonus tracks?)\b/.test(name)) return 'Deluxe'
  return 'Album'
}

export function albumFamily(album: string) {
  const named = album.replace(/\s+[(\[]?(?:deluxe|expanded)(?: edition| version)?[)\]]?\s*[:–—-]\s*.+$/i, '')
  return words(named).replace(/ (?:deluxe|expanded|bonus tracks?)(?: edition| version)?$/, '')
}

export function editionRank(track: Track) {
  return ['Deluxe', 'Album', 'Single / EP', 'Unknown release', 'Compilation'].indexOf(editionName(track))
}

// Callers first group copies of a recording or independently verified edit pairs.
export function preferredCopy(tracks: Track[]): Track {
  if (!tracks.length) throw Error('No editions to compare.')
  return [...tracks].sort(
    (a, b) =>
      Number(b.available) - Number(a.available) ||
      Number(isCompilation(a)) - Number(isCompilation(b)) ||
      Number(b.explicit === true) - Number(a.explicit === true) ||
      editionRank(a) - editionRank(b) ||
      Number(b.library) - Number(a.library),
  )[0]!
}

export function normalizeEdition(track: Track) {
  return { ...track, album: track.album.replace(/\b(deluxe|expanded|bonus tracks?) version\b/gi, '$1') }
}

export function confirmedShortRelease(t: Track) {
  const suffix = /\s(?:[-–—]\s+|[(\[])(ep|single)[)\]]?\s*$/i.exec(t.album)?.[1]?.toLowerCase()
  return t.isSingle === true || suffix === 'ep' || (suffix === 'single' && t.isSingle !== false)
}
