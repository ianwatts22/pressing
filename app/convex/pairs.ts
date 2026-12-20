import { v } from 'convex/values'
import { internalMutation, internalQuery, type MutationCtx } from './_generated/server'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { spotifyCooldown } from './searchBudget'

const anchor = v.object({ apple: v.number(), spotify: v.number(), digest: v.string() })
const cadence = v.union(v.literal('daily'), v.literal('weekly'), v.literal('manual'))
const id = v.id('playlistPairs')
const ticket = { id, generation: v.number() }
const never = Number.MAX_SAFE_INTEGER
const day = 86400000
function nextCheck(cadence: string) {
  const today = Math.floor((Date.now() - 18 * 3600000) / day) * day
  return today + (cadence === 'weekly' ? 7 : 1) * day + 18 * 3600000
}
type Pair = Doc<'playlistPairs'>

async function start(ctx: MutationCtx, row: Pair, manual = false) {
  const now = Date.now()
  if (row.until > now || row.phase === 'pending' || row.phase === 'changed' || (!manual && row.due > now))
    return false
  if ((await ctx.db.query('dailySync').unique())?.target === row.spotify) throw Error('Already linked')
  const ready = await spotifyCooldown(ctx)
  if (ready > now) {
    await ctx.db.patch(row._id, { phase: 'cooldown', due: row.cadence === 'manual' ? never : ready })
    return false
  }
  const generation = row.generation + 1
  await ctx.db.patch(row._id, {
    generation,
    phase: 'checking',
    until: now + 6 * 60000,
    due: row.cadence === 'manual' ? never : now + day,
  })
  await ctx.scheduler.runAfter(0, internal.pairRunner.run, {
    id: row._id,
    generation,
    incremental: !manual && ['verified', 'unchanged'].includes(row.phase) && !row.deferred,
  })
  return true
}

export const enroll = internalMutation({
  args: { apple: v.string(), spotify: v.string(), grant: v.string(), anchor, cadence },
  returns: id,
  handler: async (ctx, args) => {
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
    await start(ctx, (await ctx.db.get(key))!, true)
    return key
  },
})
export const tick = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('playlistPairs')
      .withIndex('by_due', (q) => q.lte('due', Date.now()))
      .take(100)
    for (const row of rows) await start(ctx, row)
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
        held,
        deferred,
      }),
    )
  },
})
export const control = internalMutation({
  args: { id, command: v.union(cadence, v.literal('disconnect'), v.literal('sync')) },
  returns: v.boolean(),
  handler: async (ctx, { id, command }) => {
    const row = await ctx.db.get(id)
    if (!row || row.until > Date.now()) return false
    if (command === 'disconnect') {
      await ctx.db.delete(id)
      return true
    }
    if (command === 'sync') return start(ctx, row, true)
    if (row.phase === 'pending' || row.phase === 'changed') return false
    await ctx.db.patch(id, {
      cadence: command,
      due: command === 'manual' ? never : nextCheck(command),
    })
    return true
  },
})
export const load = internalQuery({
  args: ticket,
  handler: async (ctx, { id, generation }) => {
    const row = await ctx.db.get(id)
    return row && row.generation === generation && row.until > Date.now() && row.phase === 'checking'
      ? row
      : null
  },
})
export const checkpoint = internalMutation({
  args: { ...ticket, grant: v.optional(v.string()), pending: v.optional(v.boolean()) },
  handler: async (ctx, { id, generation, grant, pending }) => {
    const row = await ctx.db.get(id)
    if (
      !row ||
      row.generation !== generation ||
      row.until <= Date.now() ||
      !['checking', 'pending'].includes(row.phase)
    )
      throw Error('Inactive')
    if (grant) await ctx.db.patch(id, { grant })
    if (pending) await ctx.db.patch(id, { phase: 'pending', due: never })
    if (pending === false)
      await ctx.db.patch(id, {
        phase: 'checking',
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
  },
  handler: async (ctx, { id, generation, ...data }) => {
    const row = await ctx.db.get(id)
    if (!row || row.generation !== generation || !row.until) return
    const phase =
      row.phase === 'pending' && !['verified', 'cooldown', 'reconnect'].includes(data.phase)
        ? 'pending'
        : data.phase
    const paused = ['changed', 'pending', 'reconnect'].includes(phase) || row.cadence === 'manual'
    const due = paused ? never : nextCheck(row.cadence)
    await ctx.db.patch(id, {
      ...data,
      anchor: data.anchor ?? row.anchor,
      phase,
      due,
      checked: ['verified', 'unchanged'].includes(phase) ? Date.now() : row.checked,
      until: 0,
    })
  },
})

export const forAppleAudit = internalQuery({
  args: { id },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id)
    return row ? { apple: row.apple, spotify: row.spotify, grant: row.grant } : null
  },
})
