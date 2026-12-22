import { v, type Infer } from 'convex/values'
import type { Doc } from './_generated/dataModel'

const count = v.optional(v.number())
export const event = v.object({
  at: v.number(),
  kind: v.union(
    ...(['scan', 'weekly', 'ready', 'partial', 'done', 'paused', 'blocked', 'failed'] as const).map((k) =>
      v.literal(k),
    ),
  ),
  duplicates: count,
  compilations: count,
  newDuplicates: count,
  newCompilations: count,
  items: count,
  remaining: count,
  partial: v.optional(v.boolean()),
})
export type CleanupEvent = Infer<typeof event>
export const findings = v.object({
  duplicates: v.array(v.string()),
  compilations: v.array(v.string()),
  incomplete: v.optional(v.boolean()),
})
export const scanCounts = v.object({
  duplicates: v.number(),
  compilations: v.number(),
  partial: v.boolean(),
  keys: v.optional(findings),
})
export const maintenanceFields = {
  keptEditions: v.optional(v.array(v.string())),
  nextAudit: v.optional(v.number()),
  auditUntil: v.optional(v.number()),
  cleanupHistory: v.optional(v.array(event)),
  findings: v.optional(findings),
}

export const disconnectedTools = {
  keptEditions: undefined,
  connectedTools: false,
  proposal: undefined,
  cleanup: undefined,
  nextAudit: undefined,
  auditUntil: undefined,
  cleanupHistory: undefined,
  findings: undefined,
}

type Viewer = Doc<'users'>
export function record(viewer: Viewer, entry: CleanupEvent) {
  return { cleanupHistory: [entry, ...(viewer.cleanupHistory ?? [])].slice(0, 20) }
}
export function recordScan(
  viewer: Viewer,
  kind: 'scan' | 'weekly',
  counts: Infer<typeof scanCounts>,
  items?: number,
) {
  const { keys, ...data } = counts
  const previous = viewer.findings
  const uncertain = previous?.incomplete || previous?.duplicates.some((k) => !k.startsWith('r:'))
  type Field = 'duplicates' | 'compilations'
  function added(field: Field) {
    if (!keys || !previous || uncertain) return undefined
    const old = new Set(previous[field])
    return keys[field].filter((k) => !old.has(k)).length
  }
  // A skipped entry may return on the next read. Only a complete scan can rule out older findings.
  function retain(field: Field) {
    const current = keys?.[field] ?? []
    if (!counts.partial || !previous) return current
    const prior = previous[field].filter((k) => field !== 'duplicates' || k.startsWith('r:'))
    return [...new Set([...current, ...prior])]
  }
  const duplicates = retain('duplicates')
  const compilations = retain('compilations')
  const incomplete = !!(counts.partial && uncertain) || duplicates.length > 2000 || compilations.length > 2000
  return {
    ...record(viewer, {
      at: Date.now(),
      kind,
      ...data,
      items,
      newDuplicates: added('duplicates'),
      newCompilations: added('compilations'),
    }),
    ...(keys
      ? {
          findings: {
            duplicates: duplicates.slice(0, 2000),
            compilations: compilations.slice(0, 2000),
            incomplete,
          },
        }
      : {}),
  }
}
