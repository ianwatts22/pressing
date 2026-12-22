import { ConvexError, v } from 'convex/values'
import { spotifyReconnectUri } from '../engine/connections'
import { internalMutation, internalQuery, query, mutation, type QueryCtx } from './_generated/server'
import { disconnectedTools } from './maintenanceData'
import { access } from './users'

const service = v.union(v.literal('apple'), v.literal('spotify'))
const binding = v.object({ apple: v.string(), spotify: v.string(), grant: v.string() })
const snapshot = v.object({
  user: v.id('users'),
  id: v.id('playlistPairs'),
  root: binding,
  previouslyChecked: v.boolean(),
  children: v.array(binding),
})

function configured() {
  return {
    spotify: process.env.SPOTIFY_RECONNECT_URI === spotifyReconnectUri,
    apple: !!(
      process.env.APPLE_MUSIC_TEAM_ID &&
      process.env.APPLE_MUSIC_KEY_ID &&
      process.env.APPLE_MUSIC_PRIVATE_KEY
    ),
  }
}

const membership = v.array(v.id('playlistPairs'))
async function family(ctx: QueryCtx, root: import('./_generated/dataModel').Doc<'playlistPairs'>) {
  const children = await ctx.db
    .query('playlistPairs')
    .withIndex('by_parent', (q) => q.eq('parent', root._id))
    .take(101)
  if (children.length > 100 || children.some((row) => row.manager !== root.manager)) return null
  return children
}
// Operator-linked accounts can also have a separate one-way connection.
export const disconnect = mutation({
  args: { pairs: membership },
  returns: v.null(),
  handler: async (ctx, { pairs }) => {
    const session = await access(ctx)
    if (!session?.viewer.syncs?.selfService || session.viewer.syncs.daily)
      throw new ConvexError({ code: 'denied' })
    const { viewer, root } = session
    const children = await family(ctx, root)
    if (!children) throw new ConvexError({ code: 'changed' })
    const rows = [root, ...children]
    if (rows.length !== pairs.length || rows.some((row, i) => row._id !== pairs[i]))
      throw new ConvexError({ code: 'changed' })
    const now = Date.now()
    if (
      (root.reservedUntil ?? 0) > now ||
      (viewer.auditUntil ?? 0) > now ||
      rows.some((row) => row.until > now)
    )
      throw new ConvexError({ code: 'busy' })
    for (const row of rows) await ctx.db.delete(row._id)
    await ctx.db.patch(viewer._id, { ...disconnectedTools, syncs: undefined, invitation: undefined })
    return null
  },
})
export const availability = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({ apple: v.boolean(), spotify: v.boolean(), selfService: v.optional(membership) }),
  ),
  handler: async (ctx) => {
    const session = await access(ctx)
    if (!session) return null
    const { root, viewer } = session
    if (!viewer.syncs?.selfService || viewer.syncs.daily) return { ...configured(), selfService: undefined }
    const children = await family(ctx, root)
    return {
      ...configured(),
      selfService: children ? [root._id, ...children.map((child) => child._id)] : undefined,
    }
  },
})

async function current(ctx: QueryCtx, provider: 'apple' | 'spotify') {
  const session = await access(ctx)
  if (!session || !configured()[provider]) throw new ConvexError({ code: 'denied' })
  const { root, viewer } = session
  const cleanup = viewer.cleanup
  if (
    provider === 'apple' &&
    cleanup &&
    cleanup.purgeAt > Date.now() &&
    !['preview', 'done'].includes(cleanup.view.phase)
  )
    throw new ConvexError({ code: 'cleanup' })
  const pairs = await family(ctx, root)
  if (!pairs) throw new ConvexError({ code: 'changed' })
  const project = ({ apple, spotify, grant }: typeof root) => ({ apple, spotify, grant })
  return {
    reservedUntil: root.reservedUntil,
    preview: viewer.cleanup?.view.phase === 'preview',
    snapshot: {
      previouslyChecked: !!root.checked,
      user: viewer._id,
      id: root._id,
      root: project(root),
      children: pairs.map(project),
    },
  }
}

export const load = internalQuery({
  args: { service },
  returns: snapshot,
  handler: async (ctx, args) => (await current(ctx, args.service)).snapshot,
})

export const commit = internalMutation({
  args: { service, until: v.number(), previous: snapshot, grant: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { reservedUntil, preview, snapshot: next } = await current(ctx, args.service)
    const prior = args.previous
    const same = (a: typeof next.root, b: typeof next.root) =>
      a.apple === b.apple && a.spotify === b.spotify && a.grant === b.grant
    if (
      reservedUntil !== args.until ||
      args.until <= Date.now() ||
      next.id !== prior.id ||
      next.user !== prior.user ||
      next.previouslyChecked !== prior.previouslyChecked ||
      !same(next.root, prior.root) ||
      next.children.length !== prior.children.length ||
      next.children.some((child, i) => !same(child, prior.children[i]!))
    )
      throw new ConvexError({ code: 'changed' })
    await ctx.db.patch(next.id, { grant: args.grant })
    // Preview tickets bind to the previous Music-User-Token.
    await ctx.db.patch(next.user, {
      proposal: undefined,
      ...(args.service === 'apple' && preview ? { cleanup: undefined } : {}),
    })
    return null
  },
})
