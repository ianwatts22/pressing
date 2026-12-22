import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { query, mutation, internalMutation, type MutationCtx, type QueryCtx } from './_generated/server'
import { event, record, recordScan, scanCounts } from './maintenanceData'
import { release } from './pairs'
import { access } from './users'

const hour = 3600000
const day = 24 * hour
const week = 7 * day
// Anchor future runs just before the hourly :37 tick so scheduler latency cannot shift the day over time.
const nextRun = (now: number) => Math.floor((now - 37 * 60000) / hour) * hour + 37 * 60000 + week
const user = v.id('users')
const ticket = { user, pair: v.id('playlistPairs'), until: v.number() }

async function connection(ctx: QueryCtx, viewer: Doc<'users'>) {
  if (!viewer.connectedTools || !viewer.syncs) return
  const root = await ctx.db.get(viewer.syncs.pair)
  if (root && !root.parent && root.manager === viewer._id) return root
}

export const status = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      enabled: v.boolean(),
      next: v.union(v.number(), v.null()),
      running: v.boolean(),
      history: v.array(event),
      kept: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const session = await access(ctx)
    if (!session) return null
    const { nextAudit, auditUntil, cleanupHistory } = session.viewer
    return {
      enabled: !!nextAudit,
      next: nextAudit ?? null,
      running: (auditUntil ?? 0) > Date.now(),
      history: cleanupHistory ?? [],
      ...(session.viewer.keptEditions?.length ? { kept: session.viewer.keptEditions.length } : {}),
    }
  },
})

async function enable(ctx: MutationCtx, viewer: Doc<'users'>) {
  const recent = viewer.cleanupHistory?.find(
    (e) => (e.kind === 'scan' || e.kind === 'weekly') && e.at > Date.now() - hour,
  )
  const next = viewer.nextAudit ?? (recent ? nextRun(recent.at) : Date.now())
  if (!viewer.nextAudit) {
    await ctx.db.patch(viewer._id, { nextAudit: next })
    if (!recent) await ctx.scheduler.runAfter(0, internal.maintenanceRunner.check, { user: viewer._id })
  }
  return { next, reused: !!recent }
}

export const configure = mutation({
  args: { enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { enabled }) => {
    const session = await access(ctx)
    if (!session) throw new ConvexError({ code: 'denied' })
    if (enabled) await enable(ctx, session.viewer)
    else await ctx.db.patch(session.viewer._id, { nextAudit: undefined, auditUntil: undefined })
    return null
  },
})

export const enableAndCheck = internalMutation({
  args: { user },
  returns: v.object({ reused: v.boolean(), next: v.number() }),
  handler: async (ctx, { user }) => {
    const viewer = await ctx.db.get(user)
    if (!viewer || !(await connection(ctx, viewer))) throw Error('Linked Apple account required')
    return enable(ctx, viewer)
  },
})

export const tick = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const due = await ctx.db
      .query('users')
      .withIndex('by_nextAudit', (q) => q.gt('nextAudit', 0).lte('nextAudit', Date.now()))
      .take(20)
    for (const viewer of due)
      await ctx.scheduler.runAfter(0, internal.maintenanceRunner.check, { user: viewer._id })
    return null
  },
})

export const claim = internalMutation({
  args: { user },
  returns: v.union(
    v.null(),
    v.object({
      pair: v.id('playlistPairs'),
      until: v.number(),
      grant: v.string(),
      apple: v.string(),
      spotify: v.string(),
    }),
  ),
  handler: async (ctx, { user }) => {
    const viewer = await ctx.db.get(user)
    const now = Date.now()
    if (!viewer?.nextAudit || viewer.nextAudit > now) return null
    const root = await connection(ctx, viewer)
    if (!root) {
      await ctx.db.patch(user, { nextAudit: undefined, auditUntil: undefined })
      return null
    }
    const recent = viewer.cleanupHistory?.find((e) => e.kind === 'scan' && e.at > now - hour)
    if (recent) {
      await ctx.db.patch(user, { nextAudit: nextRun(now) })
      return null
    }
    const busy = Math.max(
      viewer.appleRetryAt ?? 0,
      viewer.scanAfter ?? 0,
      root.reservedUntil ?? 0,
      root.until,
    )
    if (busy > now || root.waiting?.length) {
      await ctx.db.patch(user, { nextAudit: Math.max(now + 60000, busy) })
      return null
    }
    const until = now + 540000
    const pair = root._id
    await ctx.db.patch(pair, { reservedUntil: until })
    await ctx.db.patch(user, { nextAudit: nextRun(now), auditUntil: until })
    await ctx.scheduler.runAt(until + 1, internal.maintenance.finish, { user, pair, until })
    return { pair, until, grant: root.grant, apple: root.apple, spotify: root.spotify }
  },
})

// The same mutation closes timed-out leases. Stale jobs never publish results.
export const finish = internalMutation({
  args: {
    ...ticket,
    grant: v.optional(v.string()),
    summary: v.optional(scanCounts),
    retryAt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { user, pair, until, grant, summary, retryAt }) => {
    const viewer = await ctx.db.get(user)
    const root = await ctx.db.get(pair)
    if (!viewer || !root || root.manager !== user) return null
    const ownsLease = root.reservedUntil === until
    if (ownsLease) {
      await release(ctx, pair, until)
      await ctx.db.patch(user, {
        scanAfter: Math.max(Date.now() + 30000, viewer.scanAfter ?? 0),
        ...(retryAt ? { appleRetryAt: Math.max(viewer.appleRetryAt ?? 0, retryAt) } : {}),
      })
    }
    if (
      !viewer.nextAudit ||
      viewer.auditUntil !== until ||
      viewer.syncs?.pair !== pair ||
      !viewer.connectedTools
    )
      return null
    const now = Date.now()
    const ok = ownsLease && until > now && root.grant === grant && summary
    await ctx.db.patch(user, {
      auditUntil: undefined,
      ...(ok
        ? recordScan(viewer, 'weekly', ok)
        : { ...record(viewer, { kind: 'failed', at: now }), nextAudit: Math.max(now + day, retryAt ?? 0) }),
    })
    return null
  },
})
