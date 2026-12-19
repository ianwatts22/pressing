import { v } from 'convex/values'
import { mutation, query, type QueryCtx } from './_generated/server'

function account(ctx: QueryCtx, tokenIdentifier: string) {
  return ctx.db
    .query('users')
    .withIndex('by_token', (q) => q.eq('tokenIdentifier', tokenIdentifier))
    .unique()
}

export const ensure = mutation({
  args: {},
  returns: v.id('users'),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw Error('Sign in required')
    const { tokenIdentifier } = identity
    const existing = await account(ctx, tokenIdentifier)
    if (existing) return existing._id
    return ctx.db.insert('users', { tokenIdentifier })
  },
})

export const current = query({
  args: {},
  returns: v.union(v.id('users'), v.null()),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return null
    return (await account(ctx, identity.tokenIdentifier))?._id ?? null
  },
})
