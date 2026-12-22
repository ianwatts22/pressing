import { pairDiff, priorReasons, type Lists, type Side } from './pairSync'
import { localReasons, group, type Hold, type CatalogReasons, local } from './holdReasons'
import type { Track } from './types'
// Rebuild the list from a fresh matching snapshot. Never persist track data or
// infer which individual candidate caused a catalog result from aggregate counts.
export function holdExamples(lists: Lists, holds: Hold[], ordered?: CatalogReasons) {
  const rows: {
    from: Side
    position: number
    title: string
    artist: string
    album: string
    reason: string
  }[] = []
  const add = (target: Side, song: Track, position: number, reason: string) => {
    rows.push({
      from: target === 'apple' ? 'spotify' : 'apple',
      position,
      title: Array.from(song.title).slice(0, 180).join(''),
      artist: Array.from(song.artist).slice(0, 120).join(''),
      album: Array.from(song.album).slice(0, 120).join(''),
      reason,
    })
  }
  const diff = pairDiff(lists, add)
  for (const target of ['apple', 'spotify'] as const) {
    const from = target === 'apple' ? 'spotify' : 'apple'
    const { eligible, holds: expected } = target === 'apple' ? diff.toApple : diff.toSpotify
    const reasons = holds.filter((h) => h.side === target)
    const catalog = reasons.filter((h) => !local(h.reason))
    if (
      catalog.reduce((n, h) => n + h.count, 0) !== eligible.length ||
      localReasons.some(
        (r) => (expected[r] ?? 0) !== reasons.filter((h) => h.reason === r).reduce((n, h) => n + h.count, 0),
      )
    )
      return null
    const prior = priorReasons(target, eligible.length, holds, ordered)
    let index = 0
    const items = new Set(eligible)
    lists[from].forEach((t, i) => {
      if (items.delete(t)) add(target, t, i + 1, prior?.[index++] ?? 'Catalog review')
    })
  }
  const priority = { catalog: 0, incomplete: 1, overlap: 2 }
  rows.sort(
    (a, b) =>
      priority[group(a.reason)] - priority[group(b.reason)] ||
      a.from.localeCompare(b.from) ||
      a.position - b.position,
  )
  return { rows: rows.slice(0, 100), total: rows.length }
}
