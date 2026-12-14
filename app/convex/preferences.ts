import { v, ConvexError } from 'convex/values'
import { internalMutation, internalQuery, type QueryCtx } from './_generated/server'
import { internal } from './_generated/api'

const lifetime = 90 * 86400000
const fingerprint = /^[0-9a-f]{64}$/
async function find(ctx: QueryCtx, key: string) {
  if (!fingerprint.test(key)) throw new ConvexError('Invalid preference key')
  return ctx.db
    .query('releasePreferences')
    .withIndex('by_key', (q) => q.eq('key', key))
    .unique()
}

export const lookup = internalQuery({
  args: { key: v.string() },
  returns: v.object({ choice: v.union(v.string(), v.null()) }),
  handler: async (ctx, { key }) => {
    const row = await find(ctx, key)
    return { choice: row && row.expiresAt > Date.now() ? row.choice : null }
  },
})

export const update = internalMutation({
  args: { key: v.string(), choice: v.union(v.string(), v.null()), expected: v.union(v.string(), v.null()) },
  returns: v.boolean(),
  handler: async (ctx, { key, choice, expected }) => {
    if (choice !== null && !fingerprint.test(choice)) throw new ConvexError('Invalid preference')
    const row = await find(ctx, key)
    const current = row && row.expiresAt > Date.now() ? row.choice : null
    if (current !== expected) return false
    if (row) await ctx.db.delete('releasePreferences', row._id)
    if (choice !== null) {
      const expiresAt = Date.now() + lifetime
      const id = await ctx.db.insert('releasePreferences', { key, choice, expiresAt })
      await ctx.scheduler.runAt(expiresAt, internal.preferences.expire, { id })
    }
    return true
  },
})

export const expire = internalMutation({
  args: { id: v.id('releasePreferences') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get('releasePreferences', id)
    if (row && row.expiresAt <= Date.now()) await ctx.db.delete('releasePreferences', id)
    return null
  },
})
