import { normalizeLayer, previewDjSet } from './djTracklist.ts'

export type State = 'candidate' | 'conflict' | 'supported' | 'reported' | 'unresolved' | 'corroborated'
type Verdict = {
  audioCheck?: 'miss' | 'alternate' | 'artistMismatch' | 'partial'
  start: number
  state: State
  audioLead?: string
  suggestion?: string
  url?: string
}
type Check = { start: number; end: number; reason: string; exclude?: number[] }
export type Evidence = {
  videoId: string
  revision: string
  discovery: 'available' | 'unavailable' | 'disabled'
  links: { url: string; title: string }[]
  checks: Check[]
  verdicts: Verdict[]
  expiresAt?: number
  cached: boolean
  distinctLists?: number
  recovery?: { tested: number; exact: number; different: number; abstained: number }
}
export type Observation = {
  start: number
  offset: number
  artist: string
  title: string
} & ({ provider: 'audd' } | { provider?: 'acrcloud'; score: number; margin: number })
export type Source = { url: string; title: string; text: string }
type Cue = ReturnType<typeof previewDjSet>['cues'][number]
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
export const matcherVersion = 2
// A quoted credit can include a label outside the title. Never strip an arbitrary edition.
function creditTitle(title: string) {
  const quoted = title.match(/^["“](.+)["”]\s+\(([^()]+)\)$/)
  const split = title.match(/^(.+)\s+[–—]\s+([^–—]+)$/)
  const parts = quoted ?? split
  if (!parts) return title
  const suffix = parts[2]!.trim()
  if (
    /\b(?:live|instrumental|acoustic|radio|dub|club|extended|vip|edit|mix|remix|remaster(?:ed)?|version|bootleg|flip|clean|explicit|feat|ft)\b/i.test(
      suffix,
    )
  )
    return title
  return /^(?:STMPD(?: RCRDS)?|.+\s(?:records(?: uk)?|recordings|recs|record label))$/i.test(suffix)
    ? parts[1]!
    : title
}
function creditArtist(name: string) {
  // Compare complete artist sets, retaining featured artists and distinguishing missing credits.
  const names = name
    .split(/\s+&\s+|,\s+|\s+(?:ft|feat)\.?\s+/i)
    .map(norm)
    .filter(Boolean)
  return [...new Set(names)].sort().join(';')
}
function identity(c: Cue) {
  if (c.issues.length || c.layers.length !== 1) return ''
  const layer = c.layers[0]!
  const a = creditArtist(layer.artist ?? ''),
    t = norm(creditTitle(layer.title ?? ''))
  return a && t ? a + '|' + t : ''
}
const playable = (s: string) =>
  previewDjSet(s).cues.filter((c) => c.startSeconds !== null && !c.issues.includes('check_order'))
export function assess(text: string, sources: Source[], duration: number) {
  const base = playable(text)
  const stamp = (rows: Cue[]) => rows.map((c) => c.startSeconds + '@' + identity(c)).join(';')
  const seen = new Set([stamp(base)])
  const lists = sources.flatMap(({ url, text }) => {
    const rows = playable(text)
    // Even independent-looking sites often publish the same cue sheet.
    const key = stamp(rows)
    if (!rows.length || seen.has(key)) return []
    seen.add(key)
    return [{ url, rows }]
  })
  const recovery = { tested: 0, exact: 0, different: 0, abstained: 0 }
  const sections = base.map((c, i) => {
    const start = c.startSeconds!,
      end = base[i + 1]?.startSeconds ?? duration
    const versions = new Map<string, { suggestion: string; url: string }>()
    for (const { url, rows } of lists) {
      const nearby = rows.filter((r) => Math.abs(r.startSeconds! - start) <= 5)
      if (nearby.length !== 1) continue
      const row = nearby[0]!
      if (base.some((other) => other !== c && Math.abs(other.startSeconds! - row.startSeconds!) <= 5))
        continue
      const key = identity(row)
      if (!key) continue
      const l = row.layers[0]!
      versions.set(key, { suggestion: l.artist + ' – ' + l.title, url })
    }
    const expected = identity(c)
    // Blind reconstruction uses only timestamps and external labels. Never use a vote count.
    if (expected && end - start >= 30 && end <= duration) {
      recovery.tested++
      if (versions.size !== 1) recovery.abstained++
      else if (versions.has(expected)) recovery.exact++
      else recovery.different++
    }
    const same = !!expected && versions.has(expected)
    const gap = c.issues.includes('unknown')
    const layered = c.layers.length > 1
    const alternate = [...versions].find(([k]) => k !== expected)?.[1]
    // A named sample or original mix cannot resolve an anonymous edit or overlay.
    const generic =
      gap &&
      !layered &&
      c.layers.every((l) => /^(id\d*|unknown|tba|tbd|unidentified|\?+)$/i.test(l.title ?? ''))
    const artist = creditArtist(c.layers[0]?.artist ?? '')
    const candidate =
      generic &&
      versions.size === 1 &&
      (!artist || artist === 'id' || [...versions.keys()][0]!.startsWith(artist + '|'))
    const state: State | undefined =
      layered || c.issues.includes('unreleased')
        ? 'unresolved'
        : gap
          ? candidate
            ? 'candidate'
            : versions.size > 1
              ? 'conflict'
              : 'unresolved'
          : alternate
            ? 'conflict'
            : same
              ? 'corroborated'
              : undefined
    const suggestion =
      (candidate || (!gap && !layered && !!expected && versions.size === 1)) && alternate
        ? alternate
        : undefined
    return { start, end, gap, layered, generic, artist, expected, state, ...suggestion }
  })
  return { matcherVersion, sections, duration, recovery, distinctLists: lists.length }
}
export type Analysis = ReturnType<typeof assess>
export function planChecks(
  analysis: Analysis,
  requests: number,
  reports: number[],
  observations: Observation[],
  excluded: Pick<Observation, 'start' | 'offset'>[] = [],
) {
  const checks: Check[] = [],
    verdicts: Verdict[] = []
  for (const cue of analysis.sections) {
    const { start, end, gap, layered, expected, suggestion, url } = cue
    const knownArtist = cue.artist && normalizeLayer(cue.artist) !== 'ID - ID'
    const sample = observations.find((o) => o.start === start)
    let state: State | undefined = cue.state
    let audioLead: string | undefined
    let audioCheck: Verdict['audioCheck']
    const reported = reports.includes(start)
    if (reported) state = 'reported'
    else if (
      sample &&
      (sample.provider === 'audd' || (sample.score >= 90 && sample.margin >= 10)) &&
      sample.artist.trim() &&
      sample.title.trim() &&
      !layered
    ) {
      const key = creditArtist(sample.artist) + '|' + norm(sample.title)
      const [suggestedArtist, ...suggestedTitle] = suggestion?.split(' – ') ?? []
      const agreesWithAlternate =
        !!suggestedArtist &&
        key === creditArtist(suggestedArtist) + '|' + norm(creditTitle(suggestedTitle.join(' – ')))
      if (expected) {
        state = key === expected ? 'supported' : 'conflict'
        if (state === 'conflict' && agreesWithAlternate) {
          audioCheck = 'alternate'
          audioLead = sample.artist + ' – ' + sample.title
        }
      } else if (gap && agreesWithAlternate) state = 'supported'
      else if (cue.generic && !suggestion && (!knownArtist || creditArtist(sample.artist) === cue.artist)) {
        audioLead = sample.artist + ' – ' + sample.title
        if (state !== 'conflict') state = 'candidate'
      } else if (gap && suggestion) state = 'conflict'
    }
    if (sample?.provider === 'audd' && !reported) {
      if (sample.title && sample.artist) {
        audioLead = sample.artist + ' – ' + sample.title
        if (layered || (gap && !cue.generic && knownArtist)) audioCheck = 'partial'
        else if (gap && knownArtist && creditArtist(sample.artist) !== cue.artist)
          audioCheck = 'artistMismatch'
      } else {
        audioCheck = 'miss'
        state ??= 'unresolved'
      }
    }
    if (state)
      verdicts.push({
        start,
        state,
        ...(audioLead ? { audioLead } : {}),
        ...(audioCheck ? { audioCheck } : {}),
        ...(suggestion && url ? { suggestion, url } : {}),
      })
    if (end - start < 30 || end > analysis.duration || sample) continue
    const reason = reported
      ? 'reported'
      : state === 'conflict'
        ? 'conflict'
        : gap
          ? 'unknown'
          : requests >= 10
            ? 'popular'
            : null
    if (!reason) continue
    const exclude = excluded
      .filter((o) => o.start === start)
      .map((o) => o.offset)
      .sort((a, b) => a - b)
    let next = start + 5
    for (const offset of exclude) if (Math.abs(next - offset) < 10) next = offset + 10
    if (next + 15 <= end) checks.push({ start, end, reason, ...(exclude.length ? { exclude } : {}) })
  }
  return { checks, verdicts }
}
