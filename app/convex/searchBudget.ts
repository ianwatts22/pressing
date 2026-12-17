import { DAY, SECOND, RateLimiter } from '@convex-dev/rate-limiter'
import { v } from 'convex/values'
import { components } from './_generated/api'
import { internalMutation, internalQuery, type QueryCtx } from './_generated/server'

const pace = new RateLimiter(components.rateLimiter, {
  spotifySearch: { kind: 'token bucket', rate: 1, period: SECOND, capacity: 1 },
})
// Our own conservative ceiling. Spotify does not publish this number.
const limit = 50
// The internal, manually requested barcode preview can spend up to 46 extra searches.
const previewLimit = limit + 46
const ledger = (ctx: QueryCtx) => ctx.db.query('searchBudget').unique()
export async function spotifyCooldown(ctx: QueryCtx) {
  const until = (await ledger(ctx))?.providerUntil ?? 0
  return until > Date.now() ? until : 0
}
const recent = (times: number[]) => times.filter((time) => time > Date.now() - DAY)

// An interrupted repair starts over. Wait for at least one lookup per approved
// position, while keeping the per-request gate for extra searches and retries.
export async function searchBatchReadyAt(ctx: QueryCtx, count: number) {
  if (count > limit) return null
  const row = await ledger(ctx)
  const hits = recent(row?.hits ?? [])
  const needed = hits.length + count - limit
  const availableAt = needed > 0 ? hits[needed - 1]! + DAY : 0
  return Math.max(availableAt, row?.providerUntil ?? 0)
}

export const status = internalQuery({
  args: {},
  returns: v.object({ remaining: v.number(), resetAt: v.number(), providerUntil: v.number() }),
  handler: async (ctx) => {
    const row = await ledger(ctx)
    const hits = recent(row?.hits ?? [])
    return {
      remaining: Math.max(0, limit - hits.length),
      resetAt: hits.length ? hits[Math.max(0, hits.length - limit)]! + DAY : 0,
      providerUntil: Math.max(0, row?.providerUntil ?? 0),
    }
  },
})

export const block = internalMutation({
  args: { delayMs: v.number() },
  returns: v.null(),
  handler: async (ctx, { delayMs }) => {
    if (!Number.isSafeInteger(delayMs) || delayMs < 0) throw Error('Invalid Spotify delay')
    const row = await ledger(ctx)
    const providerUntil = Math.max(row?.providerUntil ?? 0, Date.now() + delayMs)
    if (row) await ctx.db.patch(row._id, { providerUntil })
    else await ctx.db.insert('searchBudget', { hits: [], providerUntil })
    return null
  },
})

export const claim = internalMutation({
  args: { worker: v.optional(v.boolean()), barcodes: v.optional(v.boolean()) },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({
      ok: v.literal(false),
      reason: v.union(v.literal('pace'), v.literal('budget'), v.literal('provider')),
      waitMs: v.number(),
    }),
  ),
  handler: async (ctx, { worker, barcodes }) => {
    const row = await ledger(ctx)
    const pair = await ctx.db.query('dailySync').unique()
    const now = Date.now()
    const spotifyPause = pair?.recentRuns?.[0]?.incidents.some(
      (i) => i.provider === 'Spotify' && !i.retry && i.at + i.delayMs === pair.retryAt,
    )
    const until = Math.max(row?.providerUntil ?? 0, spotifyPause ? pair!.retryAt : 0)
    if (until > now) return { ok: false, reason: 'provider', waitMs: until - now } as const
    const hits = recent(row?.hits ?? [])
    // Leave the full window available for an already approved repair.
    if (!worker && (pair?.recoveryAt || (pair && pair.runningUntil > now)))
      return {
        ok: false,
        reason: 'budget',
        waitMs: Math.max(SECOND, (pair.recoveryAt ?? pair.runningUntil) - now),
      } as const
    const ceiling = worker && barcodes ? previewLimit : limit
    if (hits.length >= ceiling)
      return {
        ok: false,
        reason: 'budget',
        waitMs: hits[hits.length - ceiling]! + DAY - now,
      } as const
    const permit = await pace.limit(ctx, 'spotifySearch')
    if (!permit.ok)
      return { ok: false, reason: 'pace', waitMs: Math.max(1, Math.ceil(permit.retryAfter)) } as const
    hits.push(now)
    if (row) await ctx.db.patch(row._id, { hits })
    else await ctx.db.insert('searchBudget', { hits, providerUntil: 0 })
    return { ok: true } as const
  },
})
