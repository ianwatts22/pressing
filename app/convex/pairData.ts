import { v } from 'convex/values'
import { syncRun } from './dialData'

export const dispatchTime = { hourUTC: 18, minuteUTC: 10 }
export function nextDispatch(eligible: number) {
  const day = 86_400_000
  const offset = (dispatchTime.hourUTC * 60 + dispatchTime.minuteUTC) * 60_000
  return Math.ceil((eligible - offset) / day) * day + offset
}

// Increment only for changes that could resolve previously held entries.
export const matcherRevision = 4
export const trigger = v.union(
  v.literal('inspect'),
  v.literal('resume'),
  v.literal('keepOrder'),
  v.literal('verify'),
  v.literal('reconcile'),
  v.literal('initial'),
  v.literal('scheduled'),
  v.literal('manual'),
  v.literal('retry'),
  v.literal('backlog'),
  v.literal('matcher'),
)
const side = v.union(v.literal('apple'), v.literal('spotify'))
export const receipt = v.object({
  side,
  count: v.number(),
  digest: v.string(),
  prefix: v.optional(v.string()),
})
export const holds = v.array(v.object({ side, reason: v.string(), count: v.number() }))
const digest = v.object({ ordered: v.string(), multiset: v.string() })
export const snapshot = v.object({
  apple: digest,
  spotify: digest,
  evidence: v.optional(v.string()),
  catalog: v.optional(v.object({ apple: v.array(v.string()), spotify: v.array(v.string()) })),
})
export const changes = v.array(
  v.object({
    side,
    before: v.number(),
    now: v.number(),
    kind: v.union(
      v.literal('shorter'),
      v.literal('reordered'),
      v.literal('edited'),
      v.literal('added'),
      v.literal('unknown'),
    ),
  }),
)
export const pairRun = v.object({
  at: v.number(),
  trigger,
  outcome: v.string(),
  addedApple: v.number(),
  addedSpotify: v.number(),
  held: v.number(),
  deferred: v.number(),
  requests: syncRun.fields.requests,
  incidents: syncRun.fields.incidents,
})
export const pairDetails = {
  coverage: v.optional(
    v.object({
      apple: v.number(),
      spotify: v.number(),
      shared: v.number(),
      codeOnly: v.optional(v.number()),
      appleRepeats: v.number(),
      spotifyRepeats: v.number(),
    }),
  ),
  verification: v.optional(
    v.union(
      v.literal('unchanged'),
      v.literal('prefix'),
      v.literal('mismatch'),
      v.literal('unavailable'),
      v.literal('unplayable'),
      v.literal('noCode'),
      v.literal('unpaired'),
      v.literal('repeated'),
      v.literal('edition'),
      v.literal('aligned'),
      v.literal('alternate'),
    ),
  ),
  history: v.optional(v.array(pairRun)),
  holds: v.optional(holds),
  changes: v.optional(changes),
  recheckAt: v.optional(v.number()),
  retryAt: v.optional(v.number()),
}
