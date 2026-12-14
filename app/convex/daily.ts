import { v } from 'convex/values'
import { internalMutation, internalQuery, type QueryCtx } from './_generated/server'
import { internal } from './_generated/api'

// One private subscription for the personal launcher. No public functions.
const current = (ctx: QueryCtx) => ctx.db.query('dailySync').unique()
const ticket = { id: v.id('dailySync'), generation: v.number() }
const binding = {
  source: v.string(),
  market: v.string(),
  target: v.string(),
  owner: v.string(),
  grant: v.string(),
}

export const status = internalQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      enabled: v.boolean(),
      target: v.string(),
      running: v.boolean(),
      pending: v.boolean(),
      retryAt: v.number(),
      checkedAt: v.number(),
      outcome: v.string(),
      added: v.number(),
      held: v.number(),
      size: v.number(),
    }),
  ),
  handler: async (ctx) => {
    const row = await current(ctx)
    if (!row) return null
    const { enabled, target, pending, retryAt, checkedAt, outcome, added, held } = row
    const running = row.runningUntil > Date.now()
    return {
      enabled,
      target,
      running,
      pending,
      retryAt,
      checkedAt,
      outcome: !running && row.runningUntil ? 'interrupted' : outcome,
      added,
      held,
      size: row.seen.length,
    }
  },
})

const reservation = (ctx: QueryCtx) => ctx.db.query('browserWrite').unique()

// Serialize public browser writes with enrollment. Once connected, the worker
// owns additions for this destination until the user disconnects.
export const reserve = internalMutation({
  args: { target: v.string() },
  returns: v.union(v.id('browserWrite'), v.null()),
  handler: async (ctx, { target }) => {
    const lease = await reservation(ctx)
    if (lease && lease.until > Date.now()) return null
    if ((await current(ctx))?.target === target) return null
    if (lease) await ctx.db.delete(lease._id)
    return await ctx.db.insert('browserWrite', { until: Date.now() + 10 * 60 * 1000 })
  },
})
export const release = internalMutation({
  args: { lease: v.id('browserWrite') },
  returns: v.null(),
  handler: async (ctx, { lease }) => {
    if (await ctx.db.get(lease)) await ctx.db.delete(lease)
    return null
  },
})

export const connect = internalMutation({
  args: { ...binding, seen: v.array(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, data) => {
    if (((await reservation(ctx))?.until ?? 0) > Date.now()) return false
    const row = await current(ctx)
    if (row) {
      if (
        row.runningUntil > Date.now() ||
        row.pending ||
        row.outcome === 'batch' ||
        row.retryAt > Date.now() ||
        row.owner !== data.owner ||
        row.source !== data.source ||
        row.target !== data.target ||
        row.market !== data.market
      )
        return false
      await ctx.db.patch(row._id, {
        grant: data.grant,
        enabled: true,
        outcome: 'connected',
        generation: row.generation + 1,
        runningUntil: 0,
      })
    } else {
      await ctx.db.insert('dailySync', {
        ...data,
        name: 'dial',
        enabled: true,
        generation: 0,
        runningUntil: 0,
        pending: false,
        retryAt: 0,
        checkedAt: Date.now(),
        outcome: 'connected',
        added: 0,
        held: 0,
      })
    }
    return true
  },
})

export const control = internalMutation({
  args: { command: v.union(v.literal('pause'), v.literal('resume'), v.literal('disconnect')) },
  returns: v.boolean(),
  handler: async (ctx, { command }) => {
    const row = await current(ctx)
    if (!row || row.runningUntil > Date.now()) return false
    if (command === 'disconnect') await ctx.db.delete(row._id)
    else {
      if ((row.pending || row.outcome === 'batch') && command === 'resume') return false
      await ctx.db.patch(row._id, { enabled: command === 'resume' })
    }
    return true
  },
})

export const request = internalMutation({
  args: { manual: v.boolean() },
  returns: v.string(),
  handler: async (ctx, { manual }) => {
    const row = await current(ctx)
    if (!row || !row.enabled) return 'paused'
    const now = Date.now()
    if (row.runningUntil > now) return 'busy'
    if (row.pending) return 'unconfirmed'
    if (row.retryAt > now) return 'cooldown'
    if (!manual && now - row.checkedAt < 30 * 60 * 1000) return 'recent'
    const generation = row.generation + 1
    await ctx.db.patch(row._id, { generation, runningUntil: now + 11 * 60 * 1000 })
    await ctx.scheduler.runAfter(0, internal.dialRunner.run, { id: row._id, generation })
    return 'queued'
  },
})

export const load = internalQuery({
  args: ticket,
  handler: async (ctx, { id, generation }) => {
    const row = await ctx.db.get(id)
    return row &&
      row.enabled &&
      row.generation === generation &&
      row.runningUntil > Date.now() &&
      !row.pending
      ? row
      : null
  },
})

export const checkpoint = internalMutation({
  args: { ...ticket, grant: v.optional(v.string()), pending: v.optional(v.boolean()) },
  returns: v.boolean(),
  handler: async (ctx, { id, generation, ...change }) => {
    const row = await ctx.db.get(id)
    if (!row || !row.enabled || row.generation !== generation || row.runningUntil <= Date.now()) return false
    await ctx.db.patch(id, change)
    return true
  },
})

export const finish = internalMutation({
  args: {
    ...ticket,
    seen: v.optional(v.array(v.string())),
    added: v.number(),
    held: v.number(),
    retryAt: v.number(),
    outcome: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { id, generation, ...result }) => {
    const row = await ctx.db.get(id)
    if (!row || row.generation !== generation || !row.runningUntil) return null
    const enabled =
      !row.pending &&
      result.outcome !== 'reconnect' &&
      result.outcome !== 'changed' &&
      result.outcome !== 'batch'
    await ctx.db.patch(id, {
      ...result,
      checkedAt: Date.now(),
      runningUntil: 0,
      enabled,
      outcome: row.pending ? 'unconfirmed' : result.outcome,
    })
    return null
  },
})
