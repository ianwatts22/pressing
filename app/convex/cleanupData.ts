import { v } from 'convex/values'
export const batchView = v.object({
  ticket: v.string(),
  phase: v.union(
    v.literal('preview'),
    v.literal('preparing'),
    v.literal('paused'),
    v.literal('ready'),
    v.literal('checking'),
    v.literal('partial'),
    v.literal('done'),
    v.literal('blocked'),
  ),
  name: v.string(),
  expires: v.number(),
  playlistCount: v.number(),
  additions: v.number(),
  remaining: v.number(),
  reason: v.string(),
  items: v.array(
    v.object({
      artist: v.string(),
      title: v.string(),
      from: v.string(),
      to: v.string(),
      positions: v.number(),
      saved: v.boolean(),
    }),
  ),
})
export const storedCleanup = v.object({
  view: batchView,
  box: v.string(),
  protectedLists: v.optional(v.array(v.string())),
  retryAt: v.number(),
  purgeAt: v.number(),
})
