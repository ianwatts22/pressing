import { v } from 'convex/values'
import { env, internalMutation, mutation, query, type QueryCtx } from './_generated/server'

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

const status = v.array(
  v.object({
    name: v.string(),
    twoWay: v.boolean(),
    cadence: v.string(),
    checked: v.number(),
    checkingUntil: v.optional(v.number()),
    state: v.string(),
    held: v.number(),
  }),
)

async function summary(ctx: QueryCtx, token: string) {
  const links = (await account(ctx, token))?.syncs
  if (!links) return []
  const [daily, pair] = await Promise.all([ctx.db.get(links.daily), ctx.db.get(links.pair)])
  const rows = []
  if (daily)
    rows.push({
      name: daily.name,
      twoWay: false,
      cadence: daily.enabled ? 'daily' : 'paused',
      checked:
        daily.outcome === 'connected' && !daily.recentRuns?.length && !daily.coverage ? 0 : daily.checkedAt,
      checkingUntil: daily.runningUntil || undefined,
      state: daily.pending ? 'unconfirmed' : daily.runningUntil ? 'interrupted' : daily.outcome,
      held: daily.held,
    })
  if (pair)
    rows.push({
      name: links.pairName,
      twoWay: true,
      cadence:
        pair.phase === 'changed' ||
        pair.phase === 'pending' ||
        (pair.cadence !== 'manual' && pair.due === Number.MAX_SAFE_INTEGER)
          ? 'paused'
          : pair.cadence,
      checked: pair.checked,
      checkingUntil: pair.until || undefined,
      state: pair.phase === 'checking' ? 'interrupted' : pair.phase,
      held: pair.held,
    })
  return rows
}

export const syncStatus = query({
  args: {},
  returns: status,
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    return identity ? summary(ctx, identity.tokenIdentifier) : []
  },
})

// Only an operator can associate existing personal jobs with a registered Clerk account.
export const linkPersonalSyncs = internalMutation({
  args: { subject: v.string(), dailyTarget: v.string(), pair: v.id('playlistPairs'), pairName: v.string() },
  returns: status,
  handler: async (ctx, args) => {
    const issuer = env.CLERK_JWT_ISSUER_DOMAIN
    if (!issuer || issuer === 'disabled' || !/^user_[a-zA-Z0-9]+$/.test(args.subject))
      throw Error('Invalid Clerk identity')
    const token = issuer + '|' + args.subject
    const viewer = await account(ctx, token)
    if (!viewer) throw Error('Account has not signed in yet')
    const daily = await ctx.db.query('dailySync').unique()
    const pair = await ctx.db.get(args.pair)
    if (!daily || daily.target !== args.dailyTarget || !pair || !args.pairName.trim())
      throw Error('Check the sync targets')
    if (
      viewer.syncs &&
      ((viewer.syncs.daily !== daily._id && (await ctx.db.get(viewer.syncs.daily))) ||
        (viewer.syncs.pair !== args.pair && (await ctx.db.get(viewer.syncs.pair))))
    )
      throw Error('Different syncs already linked')
    await ctx.db.patch(viewer._id, {
      syncs: { daily: daily._id, pair: args.pair, pairName: args.pairName.trim() },
    })
    return summary(ctx, token)
  },
})
