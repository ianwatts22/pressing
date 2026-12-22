import type { Side } from './pairSync'
export const localReasons = [
  'Missing recording code',
  'Recording code already present or repeated',
  'Incomplete track',
  'Similar title already present',
  'Same release details, recording code differs',
  'Recording code matches, details differ',
] as const

export type Hold = { side: Side; reason: string; count: number }
export const local = (reason: string) => localReasons.some((r) => r === reason)

export function group(reason: string) {
  if (
    [
      'Recording code matches, details differ',
      'Similar title already present',
      'Same release details, recording code differs',
      'Already in playlist',
      'Recording code already present or repeated',
    ].includes(reason)
  )
    return 'overlap'
  return local(reason) ? 'incomplete' : 'catalog'
}
export function holdSummary(holds: Hold[]) {
  const summary = { overlap: 0, incomplete: 0, catalog: 0 }
  for (const h of holds) summary[group(h.reason)] += h.count
  return summary
}

export type CatalogReasons = Record<Side, string[]>
export const retryable = (reason: string) =>
  reason === 'No complete catalog result' || reason === 'Needs recheck'
