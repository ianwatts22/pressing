import { creditedArtist, differentMix, preferredSuggestion, references } from './duplicateReview'
import { albumFamily, editionName } from './editions'
import { albumCredit, code, compareCatalogRelease, isCompilation, words } from './matcher'
import type { Track } from './types'

export function searchTitle(title: string) {
  return title.replace(/\s*[(\[]bonus track[)\]]\s*$/i, '')
}

// A catalog lookup can confirm a renamed artist for one saved release, never an artist-wide alias.
export function currentCredit(saved: Track, fresh?: Track): Track {
  if (
    !fresh ||
    saved.id !== fresh.id ||
    !code(saved) ||
    code(saved) !== code(fresh) ||
    isCompilation(saved) ||
    isCompilation(fresh) ||
    !saved.available ||
    !fresh.available ||
    saved.explicit !== fresh.explicit ||
    !saved.seconds ||
    saved.seconds !== fresh.seconds ||
    words(saved.title) !== words(fresh.title) ||
    words(saved.version) !== words(fresh.version) ||
    !words(saved.album) ||
    words(saved.album) !== words(fresh.album) ||
    albumCredit(saved) !== albumCredit(fresh) ||
    !creditedArtist(fresh) ||
    words(fresh.artist) === words(saved.artist) ||
    creditedArtist(saved)
  )
    return saved
  return { ...saved, artist: fresh.artist }
}

export type Alternate = { album: string; id: string; basis: 'timing' | 'code' | 'linked'; saved: boolean }

function indexKey(t: Track) {
  return JSON.stringify([words(t.artist), words(searchTitle(t.title))])
}

// These are leads only. They never enter duplicate counts, recovery proposals or sync.
export function alternateEditions(saved: Track[], catalog: Track[], links: Map<string, string[]>) {
  const { repeated, unique } = references(saved)
  const candidates = new Map<string, Track[]>()
  const seen = new Set<string>()
  for (const t of [...saved, ...catalog]) {
    if (
      seen.has(t.id) ||
      repeated.has(t.id) ||
      !code(t) ||
      !t.available ||
      isCompilation(t) ||
      !creditedArtist(t) ||
      !words(t.album) ||
      !t.seconds ||
      t.seconds <= 0 ||
      !Number.isFinite(t.seconds) ||
      (!t.releaseSlot && !t.barcodeSlot)
    )
      continue
    if (!t.library && unique.has(t.id)) continue
    seen.add(t.id)
    const key = indexKey(t)
    const group = candidates.get(key) ?? []
    group.push(t)
    candidates.set(key, group)
  }
  return (source: Track): Alternate | null => {
    if (
      !source.available ||
      !code(source) ||
      repeated.has(source.id) ||
      !source.seconds ||
      source.seconds <= 0 ||
      !Number.isFinite(source.seconds)
    )
      return null
    const aliases = links.get(code(source)) ?? []
    const base = { ...source, title: searchTitle(source.title) }
    const options = (candidates.get(indexKey(source)) ?? []).filter((t) => {
      if (
        source.id === t.id ||
        t.explicit !== source.explicit ||
        words(t.album) === words(source.album) ||
        differentMix([source, t])
      )
        return false
      const diff = Math.abs(source.seconds! - t.seconds!)
      if (code(source) === code(t) ? diff > 3 : diff > (aliases.includes(code(t)) ? 1 : 0.25)) return false
      const match = compareCatalogRelease(base, { ...t, title: searchTitle(t.title) })
      return (
        match.creditsAgree &&
        match.reasons.every((reason) =>
          ['Recording codes differ', 'No shared recording code', 'Album unconfirmed'].includes(reason),
        )
      )
    })
    const same = options.filter((t) => code(source) === code(t))
    const linked = options.filter((t) => aliases.includes(code(t)))
    const group = same.length ? same : linked.length ? linked : options
    if (
      !group.length ||
      new Set(group.map(code)).size > 1 ||
      new Set(
        group.filter((t) => ['Deluxe', 'Album'].includes(editionName(t))).map((t) => albumFamily(t.album)),
      ).size > 1
    )
      return null
    const pick = preferredSuggestion(group)
    return {
      album: pick.album,
      id: pick.id,
      basis: same.length ? 'timing' : linked.length ? 'linked' : 'code',
      saved: pick.library,
    }
  }
}
