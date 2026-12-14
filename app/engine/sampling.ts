import type { AuditReport } from './audit'
import type { Track } from './types'

function metadata(t?: Track) {
  if (!t) return null
  const {
    id,
    title,
    artist,
    album,
    albumArtist,
    isrc,
    version,
    seconds,
    explicit,
    compilation,
    available,
    library,
    inPlaylist,
  } = t
  return {
    id,
    title,
    artist,
    album,
    albumArtist,
    isrc,
    version,
    seconds,
    explicit,
    compilation,
    available,
    library,
    inPlaylist,
  }
}

// Deterministic stratified sample. Predictions stay separate from future human labels.
function select<T>(items: T[], key: (item: T) => string, cap: number) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item)
    const group = groups.get(k) ?? []
    group.push(item)
    groups.set(k, group)
  }
  return [...groups.values()].flatMap((group) => {
    const count = Math.min(group.length, cap)
    return Array.from({ length: count }, (_, i) => group[Math.floor(((i + 0.5) * group.length) / count)]!)
  })
}

export function reviewSample(report: AuditReport) {
  const decisions = select(report.rows, (r) => r.status, 50).map((r) => ({
    source: metadata(r.source),
    target: metadata(r.target),
    alternative: metadata(r.alternative),
    prediction: { status: r.status, reason: r.reason },
    review: null,
  }))
  const duplicates = select(report.duplicates, (d) => d.scope + ':' + d.kind, 25).map((d) => ({
    scope: d.scope,
    tracks: d.tracks.map(metadata),
    prediction: d.kind,
    review: null,
  }))
  return { schema: 'pass-the-set/review-v1', counts: report.counts, decisions, duplicates }
}
