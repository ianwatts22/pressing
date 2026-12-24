import { previewLimit } from '../engine/cleanupLimits'
import { disconnectedTools, record, recordScan, scanCounts } from './maintenanceData'
import { linkedDuringCleanup, storedCleanup, batchView } from './cleanupData'
import { internal } from './_generated/api'
import { matcherRevision, nextDispatch, pairDetails, pairRun } from './pairData'
import { reviewedReorder, cadence, changeCadence, enrollPair, release, requestSync } from './pairs'
import { spotifyCooldown } from './searchBudget'
import { ConvexError, v, type Infer } from 'convex/values'
import { env, internalMutation, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server'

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
    ...pairDetails,
    pairId: v.optional(v.id('playlistPairs')),
    name: v.string(),
    twoWay: v.boolean(),
    cadence: v.string(),
    checked: v.number(),
    checkingUntil: v.optional(v.number()),
    nextCheck: v.optional(v.number()),
    reviewedGeneration: v.optional(v.number()),
    state: v.string(),
    held: v.number(),
    waiting: v.optional(v.number()),
  }),
)

async function summary(ctx: QueryCtx, token: string) {
  const viewer = await account(ctx, token)
  const links = viewer?.syncs
  if (!links) return []
  const [daily, pair, cooldown] = await Promise.all([
    links.daily ? ctx.db.get(links.daily) : null,
    ctx.db.get(links.pair),
    spotifyCooldown(ctx),
  ])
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
  const children =
    pair && pair.manager === viewer._id
      ? await ctx.db
          .query('playlistPairs')
          .withIndex('by_parent', (q) => q.eq('parent', links.pair))
          .take(100)
      : []
  for (const item of [pair, ...children]) {
    if (!item || (item.parent && item.manager !== viewer._id)) continue
    rows.push({
      ...(viewer.connectedTools && pair?.manager === viewer._id && item.manager === viewer._id
        ? {
            pairId: item._id,
            reviewedGeneration: reviewedReorder(item) ? item.generation : undefined,
            history: item.history,
            coverage: ['verified', 'unchanged'].includes(item.phase) ? item.coverage : undefined,
            verification: item.verification,
            holds: item.holds,
            changes: item.changes,
            retryAt: item.retryAt,
            recheckAt: item.recheckAt,
            nextCheck:
              item.cadence !== 'manual' && !item.until && item.due > 0 && item.due < Number.MAX_SAFE_INTEGER
                ? nextDispatch(
                    Math.max(item.due, item.retryAt ?? 0, viewer.appleRetryAt ?? 0, cooldown, Date.now()),
                  )
                : undefined,
          }
        : {}),
      name: item.label ?? links.pairName,
      twoWay: true,
      cadence:
        item.phase === 'changed' ||
        item.phase === 'pending' ||
        (item.cadence !== 'manual' && item.due === Number.MAX_SAFE_INTEGER)
          ? 'paused'
          : item.cadence,
      checked: item.checked,
      checkingUntil: item.until || undefined,
      state: item.phase === 'checking' ? 'interrupted' : item.phase,
      held: item.held,
      ...(item.deferred ? { waiting: item.deferred } : {}),
    })
  }
  return rows
}

// Tabs opened before syncList existed still subscribe to this.
export const syncStatus = query({
  args: {},
  returns: status,
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    return identity ? summary(ctx, identity.tokenIdentifier) : []
  },
})

function outcomeOnly({ requests: _requests, incidents: _incidents, ...entry }: Infer<typeof pairRun>) {
  return entry
}
// Every step of a check sends the whole list again, so it carries only the latest result of each pair.
export const syncList = query({
  args: {},
  returns: v.array(
    status.element.omit('history').extend({
      latest: v.optional(pairRun.omit('requests', 'incidents')),
      recorded: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    const rows = identity ? await summary(ctx, identity.tokenIdentifier) : []
    return rows.map(({ history, ...row }) => ({
      ...row,
      ...(history?.[0] ? { latest: outcomeOnly(history[0]), recorded: history.length } : {}),
    }))
  },
})

// Returns history for exactly the pairs whose history syncStatus shows to this account.
export const syncHistory = query({
  args: { id: v.id('playlistPairs') },
  returns: v.array(pairRun),
  handler: async (ctx, { id }) => {
    const identity = await ctx.auth.getUserIdentity()
    const viewer = identity && (await account(ctx, identity.tokenIdentifier))
    if (!viewer?.connectedTools || !viewer.syncs) return []
    const root = await ctx.db.get(viewer.syncs.pair)
    if (root?.manager !== viewer._id) return []
    const pair = id === root._id ? root : await ctx.db.get(id)
    if (!pair || pair.manager !== viewer._id || (pair !== root && pair.parent !== root._id)) return []
    return pair.history ?? []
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
    if (pair?.parent || (pair?.manager && pair.manager !== viewer._id)) throw Error('Already managed')
    if (!daily || daily.target !== args.dailyTarget || !pair || !args.pairName.trim())
      throw Error('Check the sync targets')
    if (
      viewer.syncs &&
      ((viewer.syncs.daily && viewer.syncs.daily !== daily._id && (await ctx.db.get(viewer.syncs.daily))) ||
        (viewer.syncs.pair !== args.pair && (await ctx.db.get(viewer.syncs.pair))))
    )
      throw Error('Different syncs already linked')
    await ctx.db.patch(viewer._id, {
      ...(viewer.syncs && viewer.syncs.pair !== args.pair ? disconnectedTools : {}),
      invitation: undefined,
      syncs: { daily: daily._id, pair: args.pair, pairName: args.pairName.trim() },
    })
    return summary(ctx, token)
  },
})

// A read-only status link never authorizes use of music credentials.
export const setConnectedTools = internalMutation({
  args: { subject: v.string(), pair: v.id('playlistPairs'), enabled: v.boolean() },
  returns: v.boolean(),
  handler: async (ctx, { subject, pair, enabled }) => {
    const issuer = env.CLERK_JWT_ISSUER_DOMAIN
    if (!issuer || issuer === 'disabled' || !/^user_[a-zA-Z0-9]+$/.test(subject))
      throw Error('Invalid identity')
    const viewer = await account(ctx, issuer + '|' + subject)
    const root = await ctx.db.get(pair)
    if (
      !viewer ||
      viewer.syncs?.pair !== pair ||
      !root ||
      root.parent ||
      (root.manager && root.manager !== viewer._id)
    )
      throw Error('Check account link')
    if (enabled && !root.manager) {
      if (root.until > Date.now()) throw Error('Sync running')
      await ctx.db.patch(pair, { manager: viewer._id })
    }
    await ctx.db.patch(
      viewer._id,
      enabled ? { connectedTools: true, proposal: undefined } : disconnectedTools,
    )
    return enabled
  },
})
export async function access(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity()
  const viewer = identity && (await account(ctx, identity.tokenIdentifier))
  if (!viewer?.connectedTools || !viewer.syncs) return null
  const root = await ctx.db.get(viewer.syncs.pair)
  if (!root || root.parent || root.manager !== viewer._id) return null
  return { viewer, root }
}
export const connected = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => !!(await access(ctx)),
})
async function authorized(ctx: QueryCtx) {
  const session = await access(ctx)
  if (!session) throw new ConvexError({ code: 'denied' })
  return session
}
async function managedPair(ctx: QueryCtx, id: import('./_generated/dataModel').Id<'playlistPairs'>) {
  const { viewer, root } = await authorized(ctx)
  const pair = id === root._id ? root : await ctx.db.get(id)
  if (!pair || pair.manager !== viewer._id || (pair.parent ?? pair._id) !== root._id)
    throw new ConvexError({ code: 'denied' })
  return { root, pair }
}

export const reserveReport = internalMutation({
  args: { id: v.id('playlistPairs'), checked: v.number(), until: v.number() },
  handler: async (ctx, { id, checked, until }) => {
    const { root, pair } = await managedPair(ctx, id)
    const now = Date.now()
    if (
      root.reservedUntil !== until ||
      until <= now ||
      pair.checked !== checked ||
      !['verified', 'unchanged'].includes(pair.phase) ||
      !pair.held ||
      !pair.holds?.length ||
      pair.deferred ||
      pair.matcherRevision !== matcherRevision ||
      !pair.snapshot?.evidence
    )
      throw new ConvexError({ code: 'changed' })
    if ((pair.retryAt ?? 0) > now || (pair.lastReport ?? 0) + 60000 > now)
      throw new ConvexError({ code: 'cooldown' })
    await ctx.db.patch(id, { lastReport: now })
    return {
      digest: pair.anchor.digest,
      evidence: pair.snapshot.evidence,
      catalog: pair.snapshot.catalog,
      holds: pair.holds,
      held: pair.held,
      grant: pair.grant,
      apple: pair.apple,
      spotify: pair.spotify,
    }
  },
})

export const schedule = mutation({
  args: { id: v.id('playlistPairs'), previous: cadence, value: cadence },
  returns: v.boolean(),
  handler: async (ctx, { id, previous, value }) => {
    const { pair } = await managedPair(ctx, id)
    if (
      pair.cadence !== previous ||
      pair.phase === 'checking' ||
      pair.phase === 'reconnect' ||
      (!pair.checked && pair.phase === 'ready') ||
      (pair.cadence !== 'manual' && pair.due === Number.MAX_SAFE_INTEGER)
    )
      return false
    return previous === value || changeCadence(ctx, pair, value)
  },
})

export const syncNow = mutation({
  args: {
    id: v.id('playlistPairs'),
    verify: v.optional(v.boolean()),
    review: v.optional(v.union(v.literal('inspect'), v.literal('resume'), v.literal('keepOrder'))),
    reviewedGeneration: v.optional(v.number()),
  },
  returns: v.union(
    v.literal('started'),
    v.literal('busy'),
    v.literal('recent'),
    v.literal('paused'),
    v.literal('cooldown'),
  ),
  handler: async (ctx, { id, verify, review, reviewedGeneration }) => {
    const { root, pair } = await managedPair(ctx, id)
    if (review === 'keepOrder' && (!reviewedReorder(pair) || reviewedGeneration !== pair.generation))
      return 'paused' as const
    if (root.waiting?.length || (root.reservedUntil ?? 0) > Date.now()) return 'busy' as const
    return requestSync(ctx, pair, verify, review)
  },
})

export async function linkedPlaylists(ctx: QueryCtx, dailyOnly = false) {
  const daily = await ctx.db.query('dailySync').unique()
  const linked = dailyOnly
    ? []
    : (await ctx.db.query('playlistPairs').take(100)).map(({ apple, spotify }) => ({ apple, spotify }))
  if (daily) linked.push({ apple: daily.source, spotify: daily.target })
  return linked
}

export const beginRead = internalMutation({
  args: {
    scan: v.boolean(),
    spotifyOnly: v.optional(v.boolean()),
    planning: v.optional(v.boolean()),
    cleanupTicket: v.optional(v.string()),
  },
  handler: async (ctx, { scan, spotifyOnly, planning, cleanupTicket }) => {
    const { viewer, root } = await authorized(ctx)
    return reserveRead(ctx, { viewer, root }, { scan, spotifyOnly, planning, cleanupTicket })
  },
})

async function reserveRead(
  ctx: MutationCtx,
  { viewer, root }: Awaited<ReturnType<typeof authorized>>,
  {
    scan,
    spotifyOnly,
    planning,
    cleanupTicket,
    diagnostic,
  }: {
    scan: boolean
    spotifyOnly?: boolean
    planning?: boolean
    cleanupTicket?: string
    diagnostic?: boolean
  },
) {
  const now = Date.now()
  const until = now + (scan ? 540000 : 150000)
  if (root.waiting?.length || Math.max(root.reservedUntil ?? 0, root.until) > now)
    throw new ConvexError({ code: 'busy' })
  if (!spotifyOnly && (viewer.appleRetryAt ?? 0) > now) throw new ConvexError({ code: 'cooldown' })
  if (cleanupTicket !== undefined) {
    if (
      !scan ||
      !viewer.cleanup ||
      viewer.cleanup.view.ticket !== cleanupTicket ||
      viewer.cleanup.purgeAt <= now
    )
      throw new ConvexError({ code: 'changed' })
    if (viewer.cleanup.retryAt > now) throw new ConvexError({ code: 'cooldown' })
  } else if (scan) {
    if (
      planning &&
      viewer.cleanup &&
      viewer.cleanup.purgeAt > now &&
      !['preview', 'done'].includes(viewer.cleanup.view.phase)
    )
      throw new ConvexError({ code: 'busy' })
    if ((viewer.scanAfter ?? 0) > now) throw new ConvexError({ code: 'cooldown' })
    await ctx.db.patch(viewer._id, { scanAfter: until })
  } else {
    if ((viewer.nextRead ?? 0) > now) throw new ConvexError({ code: 'busy' })
    if (await spotifyCooldown(ctx)) throw new ConvexError({ code: 'cooldown' })
    await ctx.db.patch(viewer._id, { nextRead: now + 1000 })
  }
  // A sync must not change playlist positions midway through library review.
  await ctx.db.patch(root._id, { reservedUntil: until })
  const linked = await linkedPlaylists(ctx, !!(scan && !planning && !cleanupTicket && !diagnostic))
  return {
    id: root._id,
    apple: root.apple,
    spotify: root.spotify,
    grant: root.grant,
    until,
    linked,
    cleanup: cleanupTicket ? viewer.cleanup : undefined,
    keptEditions: planning ? viewer.keptEditions : undefined,
  }
}

// Operator diagnostics share the signed-in reader's lease, cooldowns and managed account boundary.
export const beginDiagnostic = internalMutation({
  args: { id: v.id('playlistPairs'), scan: v.boolean() },
  handler: async (ctx, { id, scan }) => {
    const root = await ctx.db.get(id)
    const viewer = root?.manager && (await ctx.db.get(root.manager))
    if (!root || root.parent || !viewer?.connectedTools || viewer.syncs?.pair !== id)
      throw new ConvexError({ code: 'denied' })
    return reserveRead(ctx, { root, viewer }, { scan, diagnostic: true })
  },
})
const lease = { id: v.id('playlistPairs'), until: v.number() }
export const endRead = internalMutation({
  args: { ...lease, scan: v.boolean(), retryAt: v.optional(v.number()), diagnostic: v.optional(v.boolean()) },
  returns: v.boolean(),
  handler: async (ctx, { id, until, scan, retryAt, diagnostic }) => {
    const row = await ctx.db.get(id)
    if (!row?.manager) return false
    const viewer = await ctx.db.get(row.manager)
    if (!viewer || row.reservedUntil !== until) return false
    if (scan || retryAt)
      await ctx.db.patch(viewer._id, {
        ...(scan ? { scanAfter: Date.now() + 30000 } : {}),
        ...(retryAt ? { appleRetryAt: Math.max(viewer.appleRetryAt ?? 0, retryAt) } : {}),
      })
    await release(ctx, id, until)
    if (diagnostic) return viewer.connectedTools === true && viewer.syncs?.pair === id && until > Date.now()
    return (await access(ctx))?.root._id === id && until > Date.now()
  },
})
export const rotate = internalMutation({
  args: { ...lease, grant: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, until, grant }) => {
    if ((await ctx.db.get(id))?.reservedUntil !== until || until <= Date.now())
      throw new ConvexError({ code: 'expired' })
    await ctx.db.patch(id, { grant })
    return null
  },
})
export const remember = internalMutation({
  args: {
    ...lease,
    ticket: v.string(),
    sharedId: v.optional(v.string()),
    apple: v.string(),
    spotify: v.string(),
    grant: v.string(),
    label: v.string(),
    anchor: v.object({ apple: v.number(), spotify: v.number(), digest: v.string() }),
  },
  returns: v.null(),
  handler: async (ctx, { id, until, ...proposal }) => {
    const { viewer, root } = await authorized(ctx)
    if (root._id !== id || root.reservedUntil !== until || until <= Date.now())
      throw new ConvexError({ code: 'expired' })
    const expires = Date.now() + 600000
    await ctx.db.patch(viewer._id, { proposal: { ...proposal, parent: id, expires } })
    await ctx.scheduler.runAt(expires, internal.users.expire, { user: viewer._id, ticket: proposal.ticket })
    return null
  },
})
export const expire = internalMutation({
  args: { user: v.id('users'), ticket: v.string() },
  returns: v.null(),
  handler: async (ctx, { user, ticket }) => {
    if ((await ctx.db.get(user))?.proposal?.ticket === ticket)
      await ctx.db.patch(user, { proposal: undefined })
    return null
  },
})
export const confirm = mutation({
  args: { ticket: v.string() },
  returns: v.null(),
  handler: async (ctx, { ticket }) => {
    const { viewer, root } = await authorized(ctx)
    const p = viewer.proposal
    if (!p || p.parent !== root._id || p.ticket !== ticket || p.expires <= Date.now())
      throw new ConvexError({ code: 'expired' })
    const daily = await ctx.db.query('dailySync').unique()
    if (daily && (p.apple === daily.source || p.sharedId === daily.source || p.spotify === daily.target))
      throw new ConvexError({ code: 'linked' })
    if (await spotifyCooldown(ctx)) throw new ConvexError({ code: 'cooldown' })
    const { apple, spotify, grant, label, parent, anchor } = p
    await enrollPair(ctx, {
      apple,
      spotify,
      grant,
      label,
      parent,
      anchor,
      manager: viewer._id,
      cadence: 'daily',
    })
    await ctx.db.patch(viewer._id, { proposal: undefined })
    return null
  },
})

export const cleanupStatus = query({
  args: {},
  returns: v.union(batchView, v.null()),
  handler: async (ctx) => {
    const session = await access(ctx)
    const saved = session?.viewer.cleanup
    if (!session || !saved || saved.purgeAt <= Date.now()) return null
    const { view } = saved
    if (
      view.phase === 'ready' &&
      (!saved.protectedLists || (await linkedDuringCleanup(ctx, saved.protectedLists)))
    )
      return {
        ...view,
        phase: 'blocked' as const,
        reason: 'Recheck your playlist connections before removing anything.',
      }
    if (['checking', 'preparing'].includes(view.phase) && (session.root.reservedUntil ?? 0) <= Date.now())
      return {
        ...view,
        phase: view.phase === 'preparing' ? ('paused' as const) : ('blocked' as const),
        reason: 'The last check was interrupted. Keep the originals.',
      }
    if (view.kept?.length && view.coverageBreakdown) {
      const summary = view.coverageBreakdown
      const kept = view.kept.map((i) => view.items[i]!)
      const saved = kept.filter((i) => i.saved && !i.unrated)
      const unrated = kept.filter((i) => i.unrated).length
      const overlaps = saved.filter((i) => i.overlaps?.length).length
      const reason = 'Kept by you'
      const count = saved.length + (summary.excluded.find((e) => e.reason === reason)?.count ?? 0)
      const excluded = summary.excluded.filter((e) => e.reason !== reason)
      if (count) excluded.push({ reason, count })
      return {
        ...view,
        coverageBreakdown: {
          ...summary,
          excluded,
          eligible: summary.eligible - saved.length,
          planned: summary.planned - saved.length,
          baseline: summary.baseline - saved.length + overlaps,
          overlaps: summary.overlaps - overlaps,
          catalog: summary.catalog - (kept.length - saved.length - unrated),
          ...(summary.unrated ? { unrated: summary.unrated - unrated } : {}),
        },
      }
    }
    return view
  },
})

export const keepEdition = mutation({
  args: { ticket: v.string(), index: v.number(), keep: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { ticket, index, keep }) => {
    const { viewer, root } = await authorized(ctx)
    if ((root.reservedUntil ?? 0) > Date.now()) throw new ConvexError({ code: 'busy' })
    const saved = viewer.cleanup
    if (
      !saved ||
      saved.view.phase !== 'preview' ||
      saved.view.ticket !== ticket ||
      saved.view.expires <= Date.now() ||
      saved.purgeAt <= Date.now() ||
      !Number.isSafeInteger(index)
    )
      throw new ConvexError({ code: 'changed' })
    const key = saved.editionKeys?.[index]
    if (!key || !saved.view.items[index]) throw new ConvexError({ code: 'changed' })
    const kept = new Set(viewer.keptEditions)
    if (keep) kept.add(key)
    else kept.delete(key)
    if (kept.size > 2000) throw new ConvexError({ code: 'size' })
    const indices = new Set(saved.view.kept)
    if (keep) indices.add(index)
    else indices.delete(index)
    await ctx.db.patch(viewer._id, {
      keptEditions: [...kept],
      cleanup: { ...saved, view: { ...saved.view, kept: [...indices] } },
    })
    return null
  },
})

export const resetKeptEditions = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const { viewer, root } = await authorized(ctx)
    if ((root.reservedUntil ?? 0) > Date.now()) throw new ConvexError({ code: 'busy' })
    // Keep the current preview frozen. Previously excluded tracks may reappear on the next scan.
    await ctx.db.patch(viewer._id, { keptEditions: undefined })
    return null
  },
})

export const dismissCleanup = internalMutation({
  args: { ticket: v.string() },
  returns: v.null(),
  handler: async (ctx, { ticket }) => {
    const { viewer, root } = await authorized(ctx)
    if (root.reservedUntil && root.reservedUntil > Date.now()) throw new ConvexError({ code: 'busy' })
    if (viewer.cleanup?.view.ticket !== ticket) throw new ConvexError({ code: 'changed' })
    await ctx.db.patch(viewer._id, { cleanup: undefined })
    return null
  },
})

export const expireCleanup = internalMutation({
  args: { user: v.id('users'), ticket: v.string(), at: v.number() },
  returns: v.null(),
  handler: async (ctx, { user, ticket, at }) => {
    const saved = (await ctx.db.get(user))?.cleanup
    if (saved?.view.ticket === ticket && saved.purgeAt === at && at <= Date.now())
      await ctx.db.patch(user, { cleanup: undefined })
    return null
  },
})

export const checkpointCleanup = internalMutation({
  args: {
    ...lease,
    grant: v.string(),
    initial: v.boolean(),
    summary: v.optional(scanCounts),
    value: v.union(storedCleanup, v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { id, until, grant, initial, summary, value }) => {
    const { root, viewer } = await authorized(ctx)
    const prior = viewer.cleanup
    if (root._id !== id || root.reservedUntil !== until || until <= Date.now() || root.grant !== grant)
      throw new ConvexError({ code: 'denied' })
    if (!initial && (!prior || prior.purgeAt <= Date.now() || prior.view.ticket !== value?.view.ticket))
      throw new ConvexError({ code: 'changed' })
    if (
      value &&
      (value.box.length > 500000 ||
        value.view.items.length > (value.view.phase === 'preview' ? previewLimit : 25))
    )
      throw new ConvexError({ code: 'size' })
    if (value && (prior?.view.ticket !== value.view.ticket || prior.purgeAt !== value.purgeAt))
      await ctx.scheduler.runAt(value.purgeAt, internal.users.expireCleanup, {
        user: viewer._id,
        ticket: value.view.ticket,
        at: value.purgeAt,
      })
    if (value?.protectedLists && !['preview', 'paused', 'blocked', 'done'].includes(value.view.phase)) {
      if (await linkedDuringCleanup(ctx, value.protectedLists)) throw new ConvexError({ code: 'linked' })
    }
    const phase = value?.view.phase
    const history =
      initial && summary
        ? recordScan(viewer, 'scan', summary, value?.view.items.length ?? 0)
        : !initial &&
            value &&
            phase &&
            phase !== prior?.view.phase &&
            phase !== 'preview' &&
            phase !== 'checking' &&
            phase !== 'preparing'
          ? record(viewer, {
              at: Date.now(),
              kind: phase,
              items: value.view.items.length,
              remaining: value.view.remaining,
            })
          : {}
    await ctx.db.patch(viewer._id, {
      ...history,
      cleanup: value ?? undefined,
      ...(value?.retryAt ? { appleRetryAt: Math.max(viewer.appleRetryAt ?? 0, value.retryAt) } : {}),
    })
    return null
  },
})
