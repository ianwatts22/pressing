import type { QueryCtx } from './_generated/server'
import { v } from 'convex/values'
export const batchView = v.object({
  kept: v.optional(v.array(v.number())),
  coverageBreakdown: v.optional(
    v.object({
      groups: v.number(),
      eligible: v.number(),
      planned: v.number(),
      baseline: v.number(),
      overlaps: v.number(),
      catalog: v.number(),
      unrated: v.optional(v.number()),
      unratedLater: v.optional(v.number()),
      excluded: v.array(v.object({ reason: v.string(), count: v.number() })),
    }),
  ),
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
      unrated: v.optional(v.boolean()),
      fromArt: v.optional(v.string()),
      toArt: v.optional(v.string()),
      reason: v.optional(v.string()),
      lists: v.optional(v.array(v.string())),
      overlaps: v.optional(v.array(v.string())),
    }),
  ),
})
export const storedCleanup = v.object({
  view: batchView,
  box: v.string(),
  editionKeys: v.optional(v.array(v.string())),
  protectedLists: v.optional(v.array(v.string())),
  retryAt: v.number(),
  purgeAt: v.number(),
})

export async function protectedByCleanup(ctx: QueryCtx, apple: string) {
  const plans = await ctx.db
    .query('users')
    .withIndex('by_cleanup', (q) => q.gt('cleanup.purgeAt', Date.now()))
    .take(101)
  return (
    plans.length > 100 ||
    plans.some(
      ({ cleanup }) =>
        cleanup &&
        !['preview', 'done'].includes(cleanup.view.phase) &&
        cleanup.protectedLists?.includes(apple),
    )
  )
}

export async function linkedDuringCleanup(ctx: QueryCtx, lists: string[]) {
  const daily = await ctx.db.query('dailySync').unique()
  if (daily && lists.includes(daily.source)) return true
  for (const list of lists) {
    if (
      await ctx.db
        .query('playlistPairs')
        .withIndex('by_apple', (q) => q.eq('apple', list))
        .first()
    )
      return true
  }
  return false
}
