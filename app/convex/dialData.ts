import { v } from 'convex/values'

export const coverage = v.object({
  at: v.number(),
  apple: v.number(),
  spotify: v.number(),
  matched: v.number(),
  appleSeconds: v.number(),
  spotifySeconds: v.number(),
  reasons: v.array(v.object({ label: v.string(), positions: v.array(v.number()) })),
  planned: v.number(),
})
export const reconcile = v.object({
  target: v.string(),
  expectedSize: v.number(),
  exclude: v.array(v.number()),
  apply: v.boolean(),
})

export const plan = v.object({
  positions: v.array(v.number()),
  present: v.array(v.number()),
  snapshot: v.optional(v.string()),
  at: v.number(),
})
