import { retryable } from '../engine/holdReasons'
import { changes, holds, matcherRevision, pairRun, pairDetails, receipt, snapshot, trigger } from './pairData'
import { disconnectedTools } from './maintenanceData'
import { ConvexError, v } from 'convex/values'
import { protectedByCleanup } from './cleanupData'
import { internalMutation, internalQuery, type MutationCtx } from './_generated/server'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { spotifyCooldown } from './searchBudget'

const anchor = v.object({ apple: v.number(), spotify: v.number(), digest: v.string() })
export const cadence = v.union(v.literal('daily'), v.literal('weekly'), v.literal('manual'))
const id = v.id('playlistPairs')
const ticket = { id, generation: v.number() }
const never = Number.MAX_SAFE_INTEGER
const day = 86400000
function nextCheck(cadence: string) {
  const today = Math.floor((Date.now() - 18 * 3600000) / day) * day
  return today + (cadence === 'weekly' ? 7 : 1) * day + 18 * 3600000
}
type Pair = Doc<'playlistPairs'>

function checkReason(row: Pair, manual: boolean, now: number) {
  if (!row.checked) return 'initial'
  if (manual) return 'manual'
  if ((row.held || row.deferred) && (row.matcherRevision ?? 0) < matcherRevision) return 'matcher'
  if (row.deferred) return 'backlog'
  if (row.recheckAt && row.recheckAt <= now) return 'retry'
  return 'scheduled'
}

export function reviewedReorder(row: Pair) {
  return (
    row.checked > 0 &&
    !!row.reviewedOrder &&
    row.phase === 'changed' &&
    row.history?.[0]?.trigger === 'inspect' &&
    row.history[0].outcome === 'changed' &&
    !!row.changes?.length &&
    row.changes.every((c) => c.kind === 'reordered' && c.before === c.now)
  )
}

type Mode = 'scheduled' | 'manual' | 'verify' | 'reconcile' | 'inspect' | 'resume' | 'keepOrder'
// One transaction may start many jobs. start never changes a manager, so each large row is read once.
type Managers = Map<string, Doc<'users'> | null>
async function start(ctx: MutationCtx, row: Pair, mode: Mode = 'scheduled', managers: Managers = new Map()) {
  const manual = mode !== 'scheduled'
  const verify = mode === 'verify' || mode === 'reconcile'
  const reviewing = mode === 'inspect' || mode === 'resume' || mode === 'keepOrder'
  if ((row.phase === 'changed') !== reviewing) return false
  if (mode === 'keepOrder' && !reviewedReorder(row)) return false
  if (mode === 'resume' && row.history?.[0]?.outcome !== 'restored') return false
  const paused = verify || reviewing
  const now = Date.now()
  if ((row.phase === 'pending') !== verify) return false
  if (row.until > now || (!manual && row.due > now)) return false
  if (
    await ctx.db
      .query('dailySync')
      .withIndex('by_target', (q) => q.eq('target', row.spotify))
      .first()
  )
    throw Error('Already linked')
  if (row.manager && !managers.has(row.manager)) managers.set(row.manager, await ctx.db.get(row.manager))
  const manager = row.manager ? managers.get(row.manager) : null
  const ready = Math.max(await spotifyCooldown(ctx), manager?.appleRetryAt ?? 0, row.retryAt ?? 0)
  if (ready > now) {
    await ctx.db.patch(row._id, {
      phase: paused ? row.phase : 'cooldown',
      retryAt: ready,
      due: paused || row.cadence === 'manual' ? never : ready,
    })
    return false
  }
  const root = await ctx.db.get(row.parent ?? row._id)
  if (!root || (row.parent && (!row.manager || root.manager !== row.manager))) {
    if (!paused) await ctx.db.patch(row._id, { phase: 'reconnect', due: never })
    return false
  }
  // The family shares a rotating refresh token. Only one member may use it at a time.
  if (root.manager) {
    const busy = Math.max(root.reservedUntil ?? 0, root.until)
    if (busy > now) {
      if (manual && row.phase !== 'ready') return false
      const waiting = root.waiting ?? []
      if (!waiting.includes(row._id)) await ctx.db.patch(root._id, { waiting: [...waiting, row._id] })
      if (!waiting.length) await wake(ctx, root._id, busy)
      return false
    }
    if (root.waiting?.length) await wake(ctx, root._id, now + 6 * 60000)
    await ctx.db.patch(root._id, { reservedUntil: now + 6 * 60000 })
  }
  const generation = row.generation + 1
  const reason = mode === 'manual' || mode === 'scheduled' ? checkReason(row, manual, now) : mode
  await ctx.db.patch(row._id, {
    generation,
    phase: paused ? row.phase : 'checking',
    until: now + 6 * 60000,
    due: paused || row.cadence === 'manual' ? never : now + day,
  })
  await ctx.scheduler.runAfter(0, internal.pairRunner.run, {
    id: row._id,
    generation,
    trigger: reason,
    incremental: reason === 'scheduled' && ['verified', 'unchanged'].includes(row.phase) && !row.deferred,
  })
  return true
}

export async function requestSync(
  ctx: MutationCtx,
  row: Pair,
  verify = false,
  review?: 'inspect' | 'resume' | 'keepOrder',
) {
  if ((row.phase === 'changed') !== !!review || (row.phase === 'pending') !== verify) return 'paused' as const
  if (review === 'resume' && row.history?.[0]?.outcome !== 'restored') return 'paused' as const
  if (row.until > Date.now()) return 'busy' as const
  if (review !== 'resume' && review !== 'keepOrder' && (row.lastManual ?? 0) + 300000 > Date.now())
    return 'recent' as const
  if (!(await start(ctx, row, review ?? (verify ? 'verify' : 'manual')))) {
    const current = await ctx.db.get(row._id)
    return current?.phase === 'cooldown' || (current?.retryAt ?? 0) > Date.now()
      ? ('cooldown' as const)
      : ('busy' as const)
  }
  await ctx.db.patch(row._id, { lastManual: Date.now() })
  return 'started' as const
}

export const enroll = internalMutation({
  args: { apple: v.string(), spotify: v.string(), grant: v.string(), anchor, cadence },
  returns: id,
  handler: async (ctx, args) => {
    return enrollPair(ctx, args)
  },
})

function wake(ctx: MutationCtx, id: Pair['_id'], until: number) {
  return ctx.scheduler.runAt(until + 100, internal.pairs.resumeQueue, { id, until })
}

// Normal completion hands the lease directly to the next due job. One timer covers crashes.
export async function release(ctx: MutationCtx, id: Pair['_id'], until: number) {
  const root = await ctx.db.get(id)
  if (!root || root.reservedUntil !== until) return
  await ctx.db.patch(id, { reservedUntil: undefined, waiting: undefined })
  const queue = root.waiting ?? []
  const managers: Managers = new Map()
  for (const [index, key] of queue.entries()) {
    const next = await ctx.db.get(key)
    if (!next || next.cadence === 'manual' || (next.parent ?? next._id) !== id) continue
    if (!(await start(ctx, next, 'scheduled', managers))) continue
    const rest = queue.slice(index + 1)
    if (rest.length) {
      const active = await ctx.db.get(id)
      await ctx.db.patch(id, { waiting: rest })
      await wake(ctx, id, active!.reservedUntil!)
    }
    break
  }
}
export const resumeQueue = internalMutation({
  args: { id, until: v.number() },
  returns: v.null(),
  handler: async (ctx, { id, until }) => {
    if (Date.now() >= until) await release(ctx, id, until)
    return null
  },
})

export async function enrollPair(
  ctx: MutationCtx,
  args: Pick<Pair, 'apple' | 'spotify' | 'grant' | 'anchor' | 'cadence' | 'parent' | 'manager' | 'label'>,
) {
  if (await protectedByCleanup(ctx, args.apple)) throw new ConvexError({ code: 'busy' })
  if (((await ctx.db.query('browserWrite').unique())?.until ?? 0) > Date.now())
    throw Error('Write in progress')
  if ((await ctx.db.query('playlistPairs').take(100)).length >= 100)
    throw Error('Personal launcher supports up to 100 pairs')
  const a = await ctx.db
    .query('playlistPairs')
    .withIndex('by_apple', (q) => q.eq('apple', args.apple))
    .first()
  const s = await ctx.db
    .query('playlistPairs')
    .withIndex('by_spotify', (q) => q.eq('spotify', args.spotify))
    .first()
  if (
    a ||
    s ||
    args.grant.length > 20000 ||
    !/^p\.[\w-]+$/.test(args.apple) ||
    !/^\w{22}$/.test(args.spotify) ||
    !/^([a-f0-9]{64})$/.test(args.anchor.digest)
  )
    throw Error('Invalid or already linked pair')
  const key = await ctx.db.insert('playlistPairs', {
    ...args,
    phase: 'ready',
    generation: 0,
    until: 0,
    due: 0,
    checked: 0,
    addedApple: 0,
    addedSpotify: 0,
    held: 0,
    deferred: 0,
  })
  await start(ctx, (await ctx.db.get(key))!, 'manual')
  return key
}
export const tick = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('playlistPairs')
      .withIndex('by_due', (q) => q.lte('due', Date.now()))
      .take(100)
    const managers: Managers = new Map()
    for (const row of rows) await start(ctx, row, 'scheduled', managers)
    return null
  },
})
export const list = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query('playlistPairs').take(100)
    return rows.map(
      ({
        _id,
        apple,
        spotify,
        cadence,
        phase,
        until,
        checked,
        addedApple,
        addedSpotify,
        coverage,
        held,
        deferred,
      }) => ({
        id: _id,
        apple,
        spotify,
        cadence,
        phase:
          until > Date.now() && phase === 'pending'
            ? 'checking'
            : until && until < Date.now() && phase === 'checking'
              ? 'interrupted'
              : phase,
        checked,
        addedApple,
        addedSpotify,
        coverage: ['verified', 'unchanged'].includes(phase) ? coverage : undefined,
        held,
        deferred,
      }),
    )
  },
})
export async function changeCadence(ctx: MutationCtx, row: Pair, value: Pair['cadence']) {
  if (row.until > Date.now() || row.phase === 'pending' || row.phase === 'changed') return false
  await ctx.db.patch(row._id, {
    cadence: value,
    due: value === 'manual' ? never : Math.max(nextCheck(value), row.retryAt ?? 0),
  })
  return true
}

export const control = internalMutation({
  args: {
    id,
    command: v.union(
      cadence,
      v.literal('disconnect'),
      v.literal('reconcile'),
      v.literal('verify'),
      v.literal('sync'),
    ),
  },
  returns: v.boolean(),
  handler: async (ctx, { id, command }) => {
    const row = await ctx.db.get(id)
    if (!row || row.until > Date.now()) return false
    if (command === 'disconnect') {
      if ((row.reservedUntil ?? 0) > Date.now()) return false
      if (
        await ctx.db
          .query('playlistPairs')
          .withIndex('by_parent', (q) => q.eq('parent', id))
          .first()
      )
        return false
      if (row.manager && !row.parent) {
        const viewer = await ctx.db.get(row.manager)
        if (viewer?.syncs?.pair === id)
          await ctx.db.patch(viewer._id, {
            ...disconnectedTools,
            ...(!viewer.syncs.daily ? { syncs: undefined } : {}),
          })
      }
      await ctx.db.delete(id)
      return true
    }
    if (command === 'reconcile') {
      if (row.receipt || row.verification !== 'aligned' || row.deferred !== 1 || !row.checked) return false
      return start(ctx, row, 'reconcile')
    }
    if (command === 'verify') return start(ctx, row, 'verify')
    if (command === 'sync') return start(ctx, row, 'manual')
    return changeCadence(ctx, row, command)
  },
})
export const load = internalQuery({
  args: { ...ticket, verify: v.optional(v.boolean()), reviewing: v.optional(v.boolean()) },
  handler: async (ctx, { id, generation, verify, reviewing }) => {
    const row = await ctx.db.get(id)
    if (
      !row ||
      row.generation !== generation ||
      row.until <= Date.now() ||
      row.phase !== (reviewing ? 'changed' : verify ? 'pending' : 'checking')
    )
      return null
    if (!row.parent) return row
    const root = await ctx.db.get(row.parent)
    if (!root || !row.manager || root.manager !== row.manager) return null
    return { ...row, credentials: root.grant }
  },
})
export const checkpoint = internalMutation({
  args: {
    ...ticket,
    grant: v.optional(v.string()),
    pending: v.optional(v.boolean()),
    receipt: v.optional(receipt),
    progress: v.optional(
      v.object({ anchor, snapshot, held: v.number(), deferred: v.number(), holds: v.optional(holds) }),
    ),
    confirmed: v.optional(anchor),
  },
  handler: async (ctx, { id, generation, grant, pending, receipt, progress, confirmed }) => {
    const row = await ctx.db.get(id)
    if (
      !row ||
      row.generation !== generation ||
      row.until <= Date.now() ||
      (!['checking', 'pending'].includes(row.phase) &&
        !(row.phase === 'changed' && grant && pending === undefined && !receipt && !progress && !confirmed))
    )
      throw Error('Inactive')
    if (grant) await ctx.db.patch(row.parent ?? id, { grant })
    if (pending) await ctx.db.patch(id, { ...progress, phase: 'pending', due: never, receipt })
    if (pending === false)
      await ctx.db.patch(id, {
        ...progress,
        phase: 'checking',
        receipt: undefined,
        anchor: confirmed ?? row.anchor,
        due: row.cadence === 'manual' ? never : nextCheck(row.cadence),
      })
  },
})
export const finish = internalMutation({
  args: {
    ...ticket,
    phase: v.string(),
    anchor: v.optional(anchor),
    addedApple: v.number(),
    addedSpotify: v.number(),
    held: v.number(),
    deferred: v.number(),
    cursor: v.number(),
    trigger: v.optional(trigger),
    requests: v.optional(pairRun.fields.requests),
    incidents: v.optional(pairRun.fields.incidents),
    snapshot: v.optional(snapshot),
    coverage: pairDetails.coverage,
    verification: pairDetails.verification,
    changes: v.optional(changes),
    reviewedOrder: v.optional(v.string()),
    holds: v.optional(holds),
    revision: v.optional(v.number()),
    appleRetryAt: v.optional(v.number()),
    retryAt: v.optional(v.number()),
  },
  handler: async (ctx, { id, generation, trigger, requests, incidents, revision, appleRetryAt, ...data }) => {
    const row = await ctx.db.get(id)
    if (!row || row.generation !== generation || !row.until) return
    const reviewing = trigger === 'inspect' || trigger === 'resume' || trigger === 'keepOrder'
    if ((row.phase === 'changed') !== reviewing) return
    const phase = reviewing
      ? data.phase === 'restored' &&
        ((trigger === 'resume' && row.history?.[0]?.outcome === 'restored') ||
          (trigger === 'keepOrder' &&
            reviewedReorder(row) &&
            !!data.anchor &&
            data.anchor.apple === row.anchor.apple &&
            data.anchor.spotify === row.anchor.spotify))
        ? row.checked
          ? 'unchanged'
          : 'ready'
        : 'changed'
      : row.phase === 'pending' &&
          data.phase !== 'verified' &&
          (trigger === 'verify' || trigger === 'reconcile' || !['cooldown', 'reconnect'].includes(data.phase))
        ? 'pending'
        : data.phase
    const paused = ['changed', 'pending', 'reconnect'].includes(phase) || row.cadence === 'manual'
    const now = Date.now()
    const due = paused ? never : Math.max(nextCheck(row.cadence), data.retryAt ?? 0)
    const entry = {
      at: now,
      trigger: trigger ?? ('scheduled' as const),
      outcome:
        reviewing || (phase === 'pending' && (trigger === 'verify' || trigger === 'reconcile'))
          ? data.phase
          : phase,
      addedApple: data.addedApple,
      addedSpotify: data.addedSpotify,
      held: data.held,
      deferred: data.deferred,
      requests: requests ?? [],
      incidents: incidents ?? [],
    }
    const transient = data.holds?.some((h) => retryable(h.reason))
    const earlierRetry = data.holds?.some((h) => h.reason === 'Previously reviewed')
      ? row.recheckAt
      : undefined
    if (row.manager && appleRetryAt && appleRetryAt > now) {
      const manager = await ctx.db.get(row.manager)
      if (manager && (manager.appleRetryAt ?? 0) < appleRetryAt)
        await ctx.db.patch(manager._id, { appleRetryAt })
    }
    await ctx.db.patch(id, {
      ...data,
      receipt: phase === 'pending' ? row.receipt : undefined,
      verification: phase === 'pending' ? data.verification : undefined,
      history: [entry, ...(row.history ?? [])].slice(0, 10),
      retryAt: data.retryAt && data.retryAt > now ? data.retryAt : undefined,
      ...(phase === 'unchanged' && !row.recheckAt && transient ? { recheckAt: nextCheck('weekly') } : {}),
      ...(phase === 'verified' && revision !== undefined
        ? {
            matcherRevision: trigger === 'verify' || trigger === 'reconcile' ? row.matcherRevision : revision,
            recheckAt: earlierRetry ?? (transient ? nextCheck('weekly') : undefined),
          }
        : {}),
      reviewedOrder:
        trigger === 'inspect' && phase === 'changed' && data.phase === 'changed'
          ? data.reviewedOrder
          : undefined,
      anchor: reviewing && phase === 'changed' ? row.anchor : (data.anchor ?? row.anchor),
      phase,
      due,
      checked: ['verified', 'unchanged'].includes(phase) ? Date.now() : row.checked,
      until: 0,
    })
    if (row.manager) await release(ctx, row.parent ?? id, row.until)
  },
})

export const forAppleAudit = internalQuery({
  args: { id },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id)
    if (!row) return null
    const root = row.parent ? await ctx.db.get(row.parent) : row
    if (!root || (row.parent && (!row.manager || row.manager !== root.manager))) return null
    if (root.manager && (await ctx.db.get(root.manager))?.syncs?.selfService) return null
    return { apple: root.apple, spotify: root.spotify, grant: root.grant }
  },
})
