import { v } from 'convex/values'

export const coverage = v.object({
  at: v.number(),
  apple: v.number(),
  spotify: v.number(),
  matched: v.number(),
  repeats: v.optional(v.array(v.number())),
  appleSeconds: v.number(),
  spotifySeconds: v.number(),
  reasons: v.array(v.object({ label: v.string(), positions: v.array(v.number()) })),
  assessments: v.optional(
    v.array(
      v.object({ position: v.number(), recording: v.number(), release: v.number(), evidence: v.string() }),
    ),
  ),
  planned: v.number(),
  excluded: v.optional(v.array(v.number())),
  recheck: v.optional(v.object({ revision: v.number(), checked: v.array(v.number()) })),
})
export const reconcile = v.object({
  target: v.string(),
  expectedSize: v.number(),
  exclude: v.array(v.number()),
  apply: v.boolean(),
  links: v.optional(v.boolean()),
  barcodes: v.optional(v.boolean()),
  positions: v.optional(v.array(v.number())),
  review: v.optional(v.boolean()),
  reviewedTrack: v.optional(v.string()),
  reviewedSnapshot: v.optional(v.string()),
})

export const plan = v.object({
  positions: v.array(v.number()),
  present: v.array(v.number()),
  snapshot: v.optional(v.string()),
  checks: v.optional(v.array(v.object({ position: v.number(), reason: v.string() }))),
  at: v.number(),
})

const provider = v.union(v.literal('Apple Music'), v.literal('Spotify'))
const endpoint = v.union(
  v.literal('playlist'),
  v.literal('catalog'),
  v.literal('search'),
  v.literal('token'),
  v.literal('profile'),
  v.literal('append'),
)
export const syncRun = v.object({
  at: v.number(),
  outcome: v.string(),
  mode: v.union(
    v.literal('daily'),
    v.literal('manual'),
    v.literal('preview'),
    v.literal('apply'),
    v.literal('recovery'),
  ),
  requests: v.array(v.object({ provider, endpoint, count: v.number() })),
  incidents: v.array(
    v.object({
      provider,
      endpoint,
      status: v.union(v.number(), v.null()),
      reason: v.union(
        v.literal('rate_limit'),
        v.literal('quota'),
        v.literal('server'),
        v.literal('denied'),
        v.literal('invalid'),
        v.literal('network'),
      ),
      at: v.number(),
      retryAfterMs: v.union(v.number(), v.null()),
      delayMs: v.number(),
      retry: v.boolean(),
    }),
  ),
})
