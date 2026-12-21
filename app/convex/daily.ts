import { protectedByCleanup } from './cleanupData'
import type { Doc } from './_generated/dataModel'
import type { Infer } from 'convex/values'
import { coverage, reconcile, plan, syncRun } from './dialData'
import { v } from 'convex/values'
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from './_generated/server'
import { internal } from './_generated/api'
import { searchBatchReadyAt, spotifyCooldown } from './searchBudget'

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
      spotifyPauseUntil: v.number(),
      budgetResetAt: v.optional(v.number()),
      recoveryAt: v.optional(v.number()),
      checkedAt: v.number(),
      outcome: v.string(),
      added: v.number(),
      held: v.number(),
      size: v.number(),
      coverage: v.optional(coverage),
      recentRuns: v.array(syncRun),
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
      spotifyPauseUntil: await spotifyCooldown(ctx),
      budgetResetAt: row.budgetResetAt,
      recoveryAt: row.recoveryAt,
      checkedAt,
      outcome: !running && row.runningUntil ? 'interrupted' : outcome,
      added,
      held,
      size: row.seen.length,
      coverage: row.coverage,
      recentRuns: row.recentRuns ?? [],
    }
  },
})

const reservation = (ctx: QueryCtx) => ctx.db.query('browserWrite').unique()

export const reviewChecks = internalQuery({
  args: {},
  returns: v.union(v.null(), plan),
  handler: async (ctx) => (await current(ctx))?.preview ?? null,
})

// Serialize public browser writes with enrollment. Once connected, the worker
// owns additions for this destination until the user disconnects.
export const reserve = internalMutation({
  args: { target: v.string() },
  returns: v.union(v.id('browserWrite'), v.null()),
  handler: async (ctx, { target }) => {
    const lease = await reservation(ctx)
    if (lease && lease.until > Date.now()) return null
    if ((await current(ctx))?.target === target) return null
    if (
      await ctx.db
        .query('playlistPairs')
        .withIndex('by_spotify', (q) => q.eq('spotify', target))
        .first()
    )
      return null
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
    if (await protectedByCleanup(ctx, data.source)) return false
    if (
      await ctx.db
        .query('playlistPairs')
        .withIndex('by_spotify', (q) => q.eq('spotify', data.target))
        .first()
    )
      return false
    const row = await current(ctx)
    if (row) {
      if (
        row.runningUntil > Date.now() ||
        row.pending ||
        row.outcome === 'batch' ||
        row.retryAt > Date.now() ||
        row.recoveryAt ||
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
        staged: undefined,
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
    if (row.recoveryJob) await ctx.scheduler.cancel(row.recoveryJob)
    if (command === 'disconnect') await ctx.db.delete(row._id)
    else {
      if ((row.pending || row.outcome === 'batch') && command === 'resume') return false
      await ctx.db.patch(row._id, {
        enabled: command === 'resume',
        staged: undefined,
        recoveryAt: undefined,
        recoveryJob: undefined,
      })
    }
    return true
  },
})

const scheduled = v.object({ ...ticket, at: v.number(), attempt: v.number() })
async function deferRepair(
  ctx: MutationCtx,
  row: Doc<'dailySync'>,
  retryAt: number,
  attempt: number,
  repair: Infer<typeof reconcile>,
) {
  const searches = row.preview?.positions.length ?? row.coverage?.planned ?? 0
  const readyAt = await searchBatchReadyAt(ctx, searches)
  if (readyAt === null) return null
  const at = Math.max(Date.now(), retryAt, readyAt) + 60000
  const recoveryJob = await ctx.scheduler.runAt(at, internal.daily.request, {
    manual: true,
    repair,
    recovery: { id: row._id, generation: row.generation, at, attempt },
  })
  await ctx.db.patch(row._id, { recoveryAt: at, recoveryJob })
  return at
}

// A previously queued recovery may only be narrowed to the exact Apple
// positions from its read-only comparison, never expanded.
export const restrictRecovery = internalMutation({
  args: { target: v.string(), previewAt: v.number(), present: v.array(v.number()) },
  returns: v.boolean(),
  handler: async (ctx, { target, previewAt, present }) => {
    const row = await current(ctx)
    if (
      !row?.recoveryAt ||
      !row.enabled ||
      row.target !== target ||
      row.preview ||
      row.runningUntil ||
      row.pending ||
      !row.coverage ||
      row.coverage.at !== previewAt ||
      present.length !== row.coverage.matched ||
      new Set(present).size !== present.length ||
      present.some((n) => !Number.isInteger(n) || n < 1 || n > row.seen.length)
    )
      return false
    const held = new Set([...present, ...row.coverage.reasons.flatMap((r) => r.positions)])
    const positions = row.seen.map((_, i) => i + 1).filter((n) => !held.has(n))
    if (positions.length !== row.coverage.planned) return false
    await ctx.db.patch(row._id, { preview: { at: previewAt, present, positions } })
    return true
  },
})

export const scheduleRepair = internalMutation({
  args: { target: v.string(), previewAt: v.number() },
  returns: v.union(v.null(), v.number()),
  handler: async (ctx, { target, previewAt }) => {
    const row = await current(ctx)
    if (
      !row?.enabled ||
      row.target !== target ||
      row.runningUntil ||
      row.pending ||
      row.recoveryAt ||
      row.outcome !== 'cooldown' ||
      !row.coverage?.planned ||
      row.coverage.at !== previewAt ||
      row.preview?.at !== previewAt ||
      row.preview.checks ||
      row.coverage.apple !== row.seen.length ||
      row.coverage.planned > 100
    )
      return null
    return deferRepair(ctx, row, row.retryAt, 1, {
      target,
      expectedSize: row.seen.length,
      apply: true,
      exclude: row.coverage.reasons.flatMap((r) => r.positions),
    })
  },
})

export const request = internalMutation({
  args: { manual: v.boolean(), repair: v.optional(reconcile), recovery: v.optional(scheduled) },
  returns: v.string(),
  handler: async (ctx, { manual, repair, recovery }) => {
    const row = await current(ctx)
    if (!row || !row.enabled) return 'paused'
    const now = Date.now()
    if (
      recovery &&
      (!repair ||
        row._id !== recovery.id ||
        row.generation !== recovery.generation ||
        row.recoveryAt !== recovery.at ||
        now < recovery.at)
    )
      return 'stale'
    if (row.recoveryAt && !recovery) return 'cooldown'
    if (repair && (!manual || repair.target !== row.target || repair.expectedSize !== row.seen.length))
      return 'conflict'
    if (row.runningUntil > now) return 'busy'
    if (row.pending) return 'unconfirmed'
    // Other checks can consume quota after a recovery was scheduled.
    if (recovery && repair && row.preview) {
      const readyAt = await searchBatchReadyAt(ctx, row.preview.positions.length)
      if (readyAt !== null && Math.max(row.retryAt, readyAt) > now) {
        await deferRepair(ctx, row, row.retryAt, recovery.attempt, repair)
        return 'cooldown'
      }
    }
    if (row.retryAt > now || (await spotifyCooldown(ctx)) > now) return 'cooldown'
    const barcodePreview = manual && repair?.barcodes && repair.review && !repair.links
    if ((row.budgetResetAt ?? 0) > now && !repair?.apply && !barcodePreview) return 'budget'
    if (!manual && now - row.checkedAt < 30 * 60 * 1000) return 'recent'
    const generation = row.generation + 1
    await ctx.db.patch(row._id, {
      generation,
      runningUntil: now + 11 * 60 * 1000,
      recoveryAt: undefined,
      recoveryJob: undefined,
    })
    await ctx.scheduler.runAfter(0, internal.dialRunner.run, {
      id: row._id,
      generation,
      manual,
      repair,
      attempt: recovery?.attempt,
    })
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

export const expireStage = internalMutation({
  args: { id: v.id('dailySync'), expires: v.number() },
  returns: v.null(),
  handler: async (ctx, { id, expires }) => {
    const row = await ctx.db.get(id)
    if (row?.staged?.expires === expires && expires <= Date.now())
      await ctx.db.patch(id, { staged: undefined })
    return null
  },
})

export const finish = internalMutation({
  args: {
    ...ticket,
    seen: v.optional(v.array(v.string())),
    preview: v.optional(plan),
    retryRepair: v.optional(reconcile),
    run: v.optional(syncRun),
    staged: v.optional(v.object({ expires: v.number(), box: v.string() })),
    budgetResetAt: v.optional(v.number()),
    attempt: v.optional(v.number()),
    coverage: v.optional(coverage),
    added: v.number(),
    held: v.number(),
    retryAt: v.number(),
    outcome: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { id, generation, retryRepair, attempt, run, ...result }) => {
    const row = await ctx.db.get(id)
    if (!row || row.generation !== generation || !row.runningUntil) return null
    // Commit the read-back and clear the write marker together. A crash before
    // this transaction must never leave a supposedly safe write to repeat.
    const pending = row.pending && !(result.outcome === 'verified' && result.added > 0 && result.coverage)
    const enabled =
      !pending && result.outcome !== 'reconnect' && result.outcome !== 'changed' && result.outcome !== 'batch'
    if (
      enabled &&
      (result.outcome === 'cooldown' || result.outcome === 'budget') &&
      retryRepair?.apply &&
      (result.preview ?? row.preview) &&
      (attempt ?? 0) < 2 &&
      (result.budgetResetAt ?? result.retryAt) > Date.now()
    )
      await deferRepair(ctx, row, result.budgetResetAt ?? result.retryAt, (attempt ?? 0) + 1, retryRepair)
    if (result.staged)
      await ctx.scheduler.runAt(result.staged.expires, internal.daily.expireStage, {
        id,
        expires: result.staged.expires,
      })
    const changedSource =
      result.seen &&
      (result.seen.length !== row.seen.length || result.seen.some((id, i) => id !== row.seen[i]))
    await ctx.db.patch(id, {
      ...result,
      pending,
      coverage: result.coverage ?? (changedSource ? undefined : row.coverage),
      staged: result.staged,
      budgetResetAt: result.budgetResetAt,
      ...(run
        ? {
            recentRuns: [
              { ...run, outcome: pending ? 'unconfirmed' : result.outcome },
              ...(row.recentRuns ?? []),
            ].slice(0, 10),
          }
        : {}),
      preview:
        pending || (row.preview?.checks && result.outcome !== 'preview')
          ? undefined
          : (result.preview ??
            (result.outcome === 'cooldown' || result.outcome === 'budget' ? row.preview : undefined)),
      checkedAt: Date.now(),
      runningUntil: 0,
      enabled,
      outcome: pending ? 'unconfirmed' : result.outcome,
    })
    return null
  },
})
