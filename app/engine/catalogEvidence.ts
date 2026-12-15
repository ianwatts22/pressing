import type { Entry } from '../convex/catalogData'
import { albumCredit, code, compareCatalogRelease, isCompilation, songCredits, words } from './matcher'
import { normalizeEdition } from './editions'
import { rankReleases, type Collection } from './releases'
import type { Track } from './types'

export type Evidence = {
  isrc: string
  fresh: boolean
  ambiguous: boolean
  entries: Entry[]
}
const leadName = (artist: string) => artist.split(/;|\s+(?:feat(?:uring)?|ft)\.?\s+/i)[0]!
const primary = (artist: string) => words(leadName(artist))
const bonus = (title: string) => title.replace(/\s*[(\[]bonus track[)\]]\s*$/i, '')
const baseTitle = (title: string) => songCredits({ artist: '', title: bonus(title) }).title

function knownLead(entry: Entry, artist: string) {
  const { lead } = entry.recording
  return (
    !!lead &&
    !!primary(artist) &&
    primary(entry.recording.artist) === words(lead.credited) &&
    [words(lead.credited), words(lead.canonical)].includes(primary(artist))
  )
}

export function recordingEvidence(source: Track, snapshot: Evidence | null): Entry | undefined {
  if (
    !snapshot?.fresh ||
    snapshot.ambiguous ||
    snapshot.entries.length !== 1 ||
    !code(source) ||
    snapshot.isrc !== code(source)
  )
    return
  const entry = snapshot.entries[0]!
  const r = entry.recording
  const sourceCredits = songCredits(source).credits
  const recordingCredits = songCredits(r).credits
  if (
    sourceCredits &&
    recordingCredits &&
    sourceCredits !== recordingCredits &&
    songCredits(source, true).credits !== songCredits(r, true).credits
  )
    return
  if (
    (/\b(live|remix|mix|edit|dub|instrumental|acoustic|remaster(?:ed)?|demo|karaoke|clean|explicit|version)\b/.test(
      words(r.version),
    ) &&
      words(r.version) !== words(source.version)) ||
    r.video ||
    r.possiblyTruncated ||
    !r.isrcs.includes(snapshot.isrc) ||
    !r.durationMs ||
    !source.seconds ||
    Math.abs(r.durationMs / 1000 - source.seconds) > 2 ||
    !primary(source.artist) ||
    (primary(r.artist) !== primary(source.artist) && !knownLead(entry, source.artist)) ||
    !baseTitle(source.title) ||
    baseTitle(r.title) !== baseTitle(source.title)
  )
    return
  return entry
}

export function relatedCodes(source: Track, entry: Entry | undefined) {
  const others = [...new Set(entry?.recording.isrcs)].filter(
    (s) => s !== code(source) && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(s),
  )
  return others.length <= 3 ? others : []
}

function albumEvidence(entry: Entry, track: Track) {
  const releases = entry.releases.filter(
    (r) =>
      r.status === 'Official' &&
      words(r.title) === words(track.album) &&
      entry.recording.tracks.some(
        (t) => t.releaseId === r.mbid && baseTitle(t.title) === baseTitle(track.title),
      ),
  )
  if (!releases.length) return
  if (releases.every((r) => r.secondaryTypes.includes('Compilation'))) return 'compilation'
  if (
    releases.every(
      (r) => r.type === 'Album' && !r.secondaryTypes.length && primary(r.artist) === albumCredit(track),
    )
  )
    return 'album'
}

// A second ISRC can reveal an album edition. It can never authorize a write or saved choice.
export function rankForReview(source: Track, tracks: Track[], collection: Collection, entry?: Entry) {
  const ranked = rankReleases(source, tracks, collection, true)
  const keep = (r: (typeof ranked)[number]) => Number(r.canChoose && (r.track.library || r.track.inPlaylist))
  const byPreference = (a: (typeof ranked)[number], b: (typeof ranked)[number]) =>
    keep(b) - keep(a) || a.tier - b.tier
  if (!entry) return ranked.sort(byPreference)
  const aliases = relatedCodes(source, entry)
  const clean = (t: Track) => normalizeEdition({ ...t, title: bonus(t.title) })
  const result = ranked.map((row) => {
    const t = row.track
    if (!row.sameCode && !aliases.includes(code(t))) return row
    const evidence = albumEvidence(entry, t)
    if (evidence === 'compilation')
      return {
        ...row,
        tier: 8,
        canChoose: false,
        explicitAlternative: false,
        label: 'MusicBrainz lists this release as a compilation',
      }
    const alias =
      row.sameCode &&
      primary(t.artist) !== primary(source.artist) &&
      knownLead(entry, t.artist) &&
      knownLead(entry, source.artist) &&
      albumCredit(t) === primary(t.artist) &&
      albumCredit(source) === primary(source.artist)
    if (
      evidence !== 'album' ||
      isCompilation(t) ||
      (!row.credited && !alias) ||
      !t.available ||
      !source.available ||
      !t.seconds ||
      !source.seconds ||
      Math.abs(t.seconds - source.seconds) > 1 ||
      source.explicit === null ||
      t.explicit !== source.explicit
    )
      return row
    const candidate = alias
      ? { ...t, artist: leadName(source.artist) + t.artist.slice(leadName(t.artist).length) }
      : t
    const check = compareCatalogRelease(clean(source), clean(candidate))
    if (
      !check.creditsAgree ||
      check.reasons.some(
        (r) => !['Recording codes differ', 'No shared recording code', 'Album unconfirmed'].includes(r),
      )
    )
      return row
    if (alias)
      return {
        ...row,
        tier: 1.5,
        canChoose: false,
        label: 'MusicBrainz links the artist names · review album edition',
      }
    if (!row.sameCode)
      return {
        ...row,
        tier: 1.5,
        canChoose: false,
        label: 'MusicBrainz links both recording codes · review album edition',
      }
    if (row.canChoose) return { ...row, label: row.label + ' · Album confirmed by MusicBrainz' }
    return row
  })
  return result.sort(byPreference)
}
