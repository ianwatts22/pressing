'use node'
import { createHash } from 'node:crypto'
import type { auditApple } from '../engine/appleCleanup'
import type { Infer } from 'convex/values'
import type { scanCounts } from './maintenanceData'

type Audit = Pick<
  Awaited<ReturnType<typeof auditApple>>,
  'recordingGroups' | 'compilationEntries' | 'skipped' | 'degraded'
> & {
  duplicateExamples: { keepId: string; other: { id: string }[] }[]
  details: { fromId: string }[]
}
export function scanSummary(pair: string, audit: Audit): Infer<typeof scanCounts> {
  const { recordingGroups: duplicates, compilationEntries: compilations } = audit
  const complete =
    !audit.degraded &&
    duplicates === audit.duplicateExamples.length &&
    compilations === audit.details.length &&
    duplicates + compilations <= 2000
  const key = (ids: string[]) =>
    createHash('sha256')
      .update(JSON.stringify([pair, ...ids.sort()]))
      .digest('base64url')
      .slice(0, 22)
  return {
    duplicates,
    compilations,
    partial: !!audit.skipped || !complete,
    keys: complete
      ? {
          duplicates: audit.duplicateExamples.map((t) => key([t.keepId, ...t.other.map((s) => s.id)])),
          compilations: audit.details.map((t) => key([t.fromId])),
        }
      : undefined,
  }
}
