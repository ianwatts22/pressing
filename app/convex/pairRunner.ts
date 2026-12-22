'use node'
import { holdExamples } from '../engine/pairHolds'
import { pairDiagnostics } from '../engine/pairDiagnostics'
import { matcherRevision, trigger } from './pairData'
import { monitorSync, beginRequest } from '../engine/syncDiagnostics'
import {
  prefixIdentity,
  matchingInputs,
  inspectUnconfirmed,
  appendReceipt,
  describeChanges,
  pairSnapshot,
  verifyTail,
} from '../engine/pairChanges'
import { scanSummary } from './maintenanceSummary'
import {
  breakdown,
  selectBatch,
  type GroupReport,
  preview as batchPreview,
  proposeBatch,
  UnsafeBatch,
  type Batch,
} from '../engine/cleanupBatch'
import { cleanupReads, runCleanup } from '../engine/cleanupRun'
import { cleanupProvider, CleanupRateLimited } from '../engine/cleanupProvider'
import { createHash, randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { duplicateReview, type DuplicateReview } from '../engine/duplicateReview'
import {
  AppleReadLimited,
  spotifyTracks,
  appleTracks,
  applePlaylists,
  spotifyPlaylists,
  createReadSession,
} from '../engine/readers'
import { ConvexError, v } from 'convex/values'
import { z } from 'zod'
import { action, internalAction, type ActionCtx } from './_generated/server'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { pairBinding, pairProviders } from '../engine/pairProviders'
import {
  pairBatchSize,
  anchorFor,
  applyPair,
  pairDiff,
  pairCoverage,
  WriteDeclined,
  summarizePairHolds,
} from '../engine/pairSync'
import { seal, unseal } from '../engine/privateGrant'
import { governSearch, pauseSearch } from '../engine/searchGate'
import { retryDelay } from '../engine/operations'
import { recordingEvidence, relatedCodes } from '../engine/catalogEvidence'
import type { Track } from '../engine/types'
import { code } from '../engine/matcher'
import { boundedRecovery, playlistImpact } from '../engine/playlistRecovery'
import { auditApple } from '../engine/appleCleanup'
import { signDeveloperToken } from './musicKit'

export const grantSchema = z.object({
  binding: pairBinding,
  client: z.string().min(1),
  refresh: z.string().min(1),
  user: z.string().min(1),
  owner: z.string().min(1),
  public: z.boolean(),
  appleVisibility: z.enum(['public', 'private', 'unknown']).optional(),
})
export const approvalSchema = grantSchema
  .pick({ binding: true, owner: true, public: true, appleVisibility: true })
  .required()
type Job = Doc<'playlistPairs'> & { credentials?: string }
type Grant = z.infer<typeof grantSchema>
async function refresh(grant: Grant, signal: AbortSignal) {
  const record = beginRequest(signal, 'Spotify', 'token')
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    redirect: 'error',
    signal,
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: grant.refresh,
      client_id: grant.client,
    }),
  })
  if (response.status === 429) {
    record?.(response, 'rate_limit', retryDelay(response, 60000))
    await pauseSearch(signal, retryDelay(response, 60000))
    return 'cooldown' as const
  }
  if (!response.ok) record?.(response, response.status >= 500 ? 'server' : 'denied')
  if (!response.ok) return response.status >= 500 ? ('failed' as const) : ('reconnect' as const)
  const token = z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      scope: z.string().optional(),
    })
    .parse(await response.json())
  return token
}
export const run = internalAction({
  args: {
    id: v.id('playlistPairs'),
    generation: v.number(),
    incremental: v.boolean(),
    trigger: v.optional(trigger),
  },
  returns: v.null(),
  handler: async (ctx, { incremental, trigger, ...ticket }): Promise<null> => {
    const row: Job | null = await ctx.runQuery(internal.pairs.load, {
      ...ticket,
      verify: trigger === 'verify' || trigger === 'reconcile',
      reviewing: trigger === 'inspect' || trigger === 'resume' || trigger === 'keepOrder',
    })
    if (!row) return null
    const signal = AbortSignal.timeout(240000)
    governSearch(signal, {
      claim: () => ctx.runMutation(internal.searchBudget.claim, {}),
      block: (delayMs) => ctx.runMutation(internal.searchBudget.block, { delayMs }),
    })
    let appleRetryAt = 0
    let awaitingConfirmation = false
    const stats = monitorSync(signal)
    const details: Pick<
      Job,
      'reviewedOrder' | 'coverage' | 'snapshot' | 'changes' | 'holds' | 'retryAt' | 'verification'
    > = {}
    const result = {
      addedApple: 0,
      addedSpotify: 0,
      held: row.held,
      deferred: row.deferred,
      cursor: row.cursor ?? 0,
      anchor: row.anchor,
    }
    async function execute(row: Job) {
      const credentials = grantSchema.parse(unseal(row.credentials ?? row.grant))
      const grant = row.parent ? { ...credentials, ...approvalSchema.parse(unseal(row.grant)) } : credentials
      if (grant.owner !== credentials.owner) return 'changed'
      if (grant.binding.apple !== row.apple || grant.binding.spotify !== row.spotify) return 'changed'
      const token = await refresh(grant, signal)
      if (typeof token === 'string') return token
      if (token.refresh_token)
        await ctx.runMutation(internal.pairs.checkpoint, {
          ...ticket,
          grant: seal({ ...credentials, refresh: token.refresh_token }),
        })
      if (
        token.scope &&
        !token.scope.split(' ').includes(grant.public ? 'playlist-modify-public' : 'playlist-modify-private')
      )
        return 'reconnect'
      const provider = pairProviders(
        grant.binding,
        { developer: signDeveloperToken(false), user: grant.user, token: token.access_token },
        signal,
      )
      if (token.refresh_token) grant.refresh = token.refresh_token
      const check = async () => {
        const actual = await provider.owners()
        if (actual.owner !== grant.owner || actual.public !== grant.public) throw Error('Ownership changed')
        if (grant.appleVisibility === undefined && row.checked) {
          grant.appleVisibility = z.enum(['public', 'private', 'unknown']).parse(actual.appleVisibility)
          await ctx.runMutation(internal.pairs.checkpoint, { ...ticket, grant: seal(grant) })
        }
        if (actual.appleVisibility !== grant.appleVisibility) throw Error('Visibility changed')
      }
      await check()
      const lists = await provider.read()
      const previous = row.anchor
      const before = {
        apple: lists.apple.slice(0, previous.apple),
        spotify: lists.spotify.slice(0, previous.spotify),
      }
      const prefix = await anchorFor(before)
      const unchanged = lists.apple.length === previous.apple && lists.spotify.length === previous.spotify
      if (trigger === 'inspect' || trigger === 'resume' || trigger === 'keepOrder') {
        const keepOrder = trigger === 'keepOrder'
        if (keepOrder || !unchanged || prefix.digest !== previous.digest) {
          const changes = await describeChanges(previous, row.snapshot, lists)
          details.changes = changes
          if (!unchanged || !row.checked || !changes.length || !changes.every((c) => c.kind === 'reordered'))
            return 'changed'
          const evidence = await matchingInputs(lists)
          if (trigger === 'inspect') details.reviewedOrder = evidence
          if (!keepOrder || row.reviewedOrder !== evidence) return 'changed'
        }
        if (trigger === 'resume' || keepOrder) {
          const again = await provider.read()
          if (
            (await anchorFor(again)).digest !== prefix.digest ||
            (await matchingInputs(again)) !== (await matchingInputs(lists))
          ) {
            details.changes = await describeChanges(previous, row.snapshot, again)
            return 'changed'
          }
          await check()
          const stable = row.snapshot?.evidence === (await matchingInputs(lists))
          if (!stable) result.cursor = 0
          const summary = summarizePairHolds(lists, {
            holds: stable ? row.holds : undefined,
            deferred: row.deferred,
          })
          result.held = summary.held
          result.deferred = summary.deferred
          details.holds = summary.holds
          details.snapshot = await pairSnapshot(lists)
          details.coverage = pairCoverage(lists)
          if (keepOrder) result.anchor = prefix
        }
        details.changes = []
        return 'restored'
      }
      if (trigger === 'verify' || trigger === 'reconcile') {
        details.changes = await describeChanges(previous, row.snapshot, lists)
        if (prefix.digest !== previous.digest || unchanged) {
          details.verification = prefix.digest !== previous.digest ? 'prefix' : 'unchanged'
          return 'pending'
        }
        const receipt = row.receipt
        if (!receipt?.prefix) {
          details.verification = inspectUnconfirmed(before, lists)
          if (
            trigger !== 'reconcile' ||
            receipt ||
            row.verification !== 'aligned' ||
            details.verification !== 'aligned' ||
            row.deferred !== 1 ||
            !row.checked
          )
            return 'pending'
          // Accept the independently verified current pair as a new baseline. Never claim a past write.
          const again = await provider.read()
          if ((await prefixIdentity(again)) !== (await prefixIdentity(lists))) {
            details.verification = 'prefix'
            return 'pending'
          }
          await check()
          const summary = summarizePairHolds(lists, { holds: row.holds, deferred: 0 })
          result.held = summary.held
          result.deferred = summary.deferred
          details.holds = summary.holds
          details.snapshot = await pairSnapshot(lists)
          details.changes = []
          result.anchor = await anchorFor(lists)
          result.cursor = 0
          details.coverage = pairCoverage(lists)
          return 'verified'
        }
        if ((await prefixIdentity(before)) !== receipt.prefix) {
          details.verification = 'prefix'
          return 'pending'
        }
        const remaining = Math.max(0, row.deferred - receipt.count)
        if (!(await verifyTail(previous, lists, receipt))) {
          details.verification = 'mismatch'
          return 'pending'
        }
        const summary = summarizePairHolds(lists, { holds: row.holds, deferred: remaining })
        result.held = summary.held
        result.deferred = summary.deferred
        details.holds = summary.holds
        details.changes = []
        details.snapshot = await pairSnapshot(lists)
        result.anchor = await anchorFor(lists)
        result.cursor = 0
        details.coverage = pairCoverage(lists)
        if (receipt.side === 'apple') result.addedApple = receipt.count
        else result.addedSpotify = receipt.count
        return 'verified'
      }
      if (prefix.digest !== previous.digest || (!row.checked && !unchanged)) {
        details.changes = await describeChanges(previous, row.snapshot, lists)
        return 'changed'
      }
      const stable = unchanged && row.snapshot?.evidence === (await matchingInputs(lists))
      if (incremental && unchanged) {
        const summary = summarizePairHolds(lists, {
          holds: stable ? row.holds : undefined,
          deferred: row.deferred,
        })
        result.held = summary.held
        result.deferred = summary.deferred
        details.holds = summary.holds
        details.coverage = pairCoverage(lists)
        if (!stable) details.snapshot = await pairSnapshot(lists)
        return 'unchanged'
      }
      const current = stable && row.matcherRevision === matcherRevision
      const plan =
        trigger === 'retry' &&
        current &&
        !row.deferred &&
        !row.cursor &&
        row.holds?.length &&
        row.snapshot?.catalog
          ? await provider.plan(lists, 0, { holds: row.holds, catalog: row.snapshot?.catalog })
          : await provider.plan(lists, current ? (row.cursor ?? 0) : 0)
      const initial = summarizePairHolds(lists, {
        ...plan,
        deferred: plan.deferred + plan.additions.apple.length + plan.additions.spotify.length,
      })
      result.held = initial.held
      result.deferred = initial.deferred
      details.holds = initial.holds
      let baseline = lists
      const after = await applyPair(lists, plan.additions, {
        read: provider.read,
        confirmed: async (side, current) => {
          const anchor = await anchorFor(current)
          const snapshot = await pairSnapshot(current)
          const summary = summarizePairHolds(current, {
            ...plan,
            deferred: plan.deferred + (side === 'apple' ? plan.additions.spotify.length : 0),
          })
          await ctx.runMutation(internal.pairs.checkpoint, {
            ...ticket,
            pending: false,
            confirmed: anchor,
            progress: { anchor, snapshot, ...summary },
          })
          awaitingConfirmation = false
          baseline = current
          result.anchor = anchor
          result.held = summary.held
          result.deferred = summary.deferred
          details.holds = summary.holds
          details.snapshot = snapshot
          if (side === 'apple') result.addedApple = plan.additions.apple.length
          else result.addedSpotify = plan.additions.spotify.length
          result.cursor = 0
        },
        append: async (side, items) => {
          await check()
          result.anchor = await anchorFor(baseline)
          details.snapshot = await pairSnapshot(baseline)
          await ctx.runMutation(internal.pairs.checkpoint, {
            ...ticket,
            pending: true,
            progress: {
              anchor: result.anchor,
              snapshot: details.snapshot,
              held: result.held,
              deferred: result.deferred,
              holds: details.holds,
            },
            receipt: { ...(await appendReceipt(side, items)), prefix: await prefixIdentity(baseline) },
          })
          awaitingConfirmation = true
          await provider.append(side, items)
        },
      })
      if (plan.retryAt) details.retryAt = plan.retryAt
      result.cursor = plan.cursor ?? 0
      details.snapshot ??= await pairSnapshot(after)
      if (plan.catalog && (plan.catalog.apple.length || plan.catalog.spotify.length)) {
        const noWrites = !plan.additions.apple.length && !plan.additions.spotify.length
        if (
          noWrites ||
          details.snapshot.evidence ===
            (await matchingInputs({
              apple: [...lists.apple, ...plan.additions.apple],
              spotify: [...lists.spotify, ...plan.additions.spotify],
            }))
        )
          details.snapshot.catalog = plan.catalog
      }
      details.coverage = pairCoverage(after)
      result.anchor = await anchorFor(after)
      result.addedApple = plan.additions.apple.length
      result.addedSpotify = plan.additions.spotify.length
      return 'verified'
    }
    const phase = await execute(row).catch((e) => {
      if (e instanceof AppleReadLimited) appleRetryAt = Date.now() + e.retryAfterMs
      if (awaitingConfirmation && !(e instanceof WriteDeclined)) return 'pending'
      if (e instanceof AppleReadLimited) return 'cooldown'
      if (e instanceof WriteDeclined) return e.status === 429 ? 'cooldown' : 'reconnect'
      if (stats.denied) return 'reconnect'
      return 'failed'
    })
    for (const incident of stats.incidents) {
      if (incident.provider === 'Apple Music' && !incident.retry && incident.delayMs > 0)
        appleRetryAt = Math.max(appleRetryAt, incident.at + incident.delayMs)
    }
    if (stats.retryAt || appleRetryAt)
      details.retryAt = Math.max(details.retryAt ?? 0, stats.retryAt, appleRetryAt)
    await ctx.runMutation(internal.pairs.finish, {
      ...ticket,
      ...result,
      ...details,
      phase,
      trigger,
      revision: matcherRevision,
      appleRetryAt,
      requests: stats.requests,
      incidents: stats.incidents,
    })
    return null
  },
})

// Operator-only, one-off inspection of a personal connection. Never scheduled by sync.
export const appleCleanup = internalAction({
  args: { id: v.id('playlistPairs'), transferName: v.string(), detailLimit: v.optional(v.number()) },
  handler: async (
    ctx,
    { id, transferName, detailLimit = 0 },
  ): Promise<Awaited<ReturnType<typeof auditApple>>> => {
    if (!Number.isInteger(detailLimit) || detailLimit < 0 || detailLimit > 1000)
      throw Error('Invalid review size')
    const row = await ctx.runQuery(internal.pairs.forAppleAudit, { id })
    if (!row) throw Error('No active connection')
    const grant = grantSchema.parse(unseal(row.grant))
    if (grant.binding.apple !== row.apple || grant.binding.spotify !== row.spotify)
      throw Error('Connection changed')
    const audit = await auditApple(
      signDeveloperToken(false),
      grant.user,
      transferName,
      AbortSignal.timeout(510000),
      detailLimit,
      (tracks) => alternateCodes(ctx, tracks),
    )
    return { ...audit, recovery: boundedRecovery(audit.recovery) }
  },
})

type Lease = { id: Doc<'playlistPairs'>['_id']; until: number; linked: { apple: string; spotify: string }[] }
type Reader = Lease & {
  credential: string
  keptEditions?: string[]
  saved?: Doc<'users'>['cleanup']
  grant: Grant
  developer: string
  signal: AbortSignal
}
async function readConnected<T>(
  ctx: ActionCtx,
  mode: 'read' | 'spotify' | 'scan' | 'plan',
  read: (data: Reader) => Promise<T>,
  cleanupTicket?: string,
  diagnosticId?: Lease['id'],
): Promise<T> {
  const scan = mode === 'scan' || mode === 'plan'
  const lease = diagnosticId
    ? await ctx.runMutation(internal.users.beginDiagnostic, { id: diagnosticId, scan })
    : await ctx.runMutation(internal.users.beginRead, {
        scan,
        planning: mode === 'plan',
        spotifyOnly: mode === 'spotify',
        cleanupTicket,
      })
  const { id, until, linked } = lease
  const signal = AbortSignal.timeout(scan ? 510000 : 120000)
  let result: T
  let active = false
  let retryAt: number | undefined
  try {
    const grant = grantSchema.parse(unseal(lease.grant))
    if (grant.binding.apple !== lease.apple || grant.binding.spotify !== lease.spotify)
      throw new ConvexError({ code: 'changed' })
    result = await read({
      id,
      until,
      linked,
      grant,
      credential: lease.grant,
      saved: lease.cleanup,
      keptEditions: lease.keptEditions,
      developer: signDeveloperToken(false),
      signal,
    })
  } catch (e) {
    if (e instanceof ConvexError) throw e
    if (e instanceof AppleReadLimited) {
      retryAt = Date.now() + e.retryAfterMs
      throw new ConvexError({ code: 'cooldown' })
    }
    const reason = e instanceof Error ? e.message : ''
    const code = reason.startsWith('Reconnect ')
      ? 'reconnect'
      : reason.includes('did not confirm')
        ? 'permission'
        : 'unavailable'
    throw new ConvexError({ code })
  } finally {
    active = await ctx.runMutation(internal.users.endRead, {
      id,
      until,
      scan,
      retryAt,
      diagnostic: !!diagnosticId,
    })
  }
  if (!active) throw new ConvexError({ code: 'denied' })
  return result
}

async function spotifyAccess(ctx: ActionCtx, { grant, signal, id, until }: Reader) {
  governSearch(signal, {
    claim: () => ctx.runMutation(internal.searchBudget.claim, {}),
    block: (delayMs) => ctx.runMutation(internal.searchBudget.block, { delayMs }),
  })
  const token = await refresh(grant, signal)
  if (typeof token === 'string') throw new ConvexError({ code: token })
  if (token.refresh_token)
    await ctx.runMutation(internal.users.rotate, {
      id,
      until,
      grant: seal({ ...grant, refresh: token.refresh_token }),
    })
  return token
}

async function alternateCodes(ctx: ActionCtx, sources: Track[]) {
  const codes = [...new Set(sources.map(code).filter(Boolean))].slice(0, 500)
  const links = new Map<string, string[]>()
  for (let i = 0; i < codes.length; i += 50) {
    const hits = await ctx.runQuery(internal.catalog.alternateRecordings, { codes: codes.slice(i, i + 50) })
    for (const { isrc, recording } of hits) {
      const tracks = sources.filter((t) => code(t) === isrc)
      const entry = { recording, releases: [] }
      const hit = { isrc, fresh: true, ambiguous: false, entries: [entry] }
      if (tracks.length && tracks.every((t) => recordingEvidence(t, hit)))
        links.set(isrc, relatedCodes(tracks[0]!, entry))
    }
  }
  return links
}

type AccountAudit = Omit<Awaited<ReturnType<typeof auditApple>>, 'recovery'> & {
  coverageBreakdown?: GroupReport
  batchReason: string
  recovery: ReturnType<typeof playlistImpact>
}

const linkedAccount = (user: string) => createHash('sha256').update(user).digest('hex')
const day = 86400000
export const scan = action({
  args: {},
  handler: async (ctx): Promise<AccountAudit> =>
    readConnected(
      ctx,
      'plan',
      async ({ developer, grant, signal, id, until, credential, linked, keptEditions }) => {
        const kept = new Set(keptEditions)
        const editionKey = (song: string) =>
          createHash('sha256')
            .update(JSON.stringify([id, 'keep', song]))
            .digest('base64url')
        const ticket = randomUUID()
        let value: Doc<'users'>['cleanup']
        let coverageBreakdown: GroupReport | undefined
        const audit = await auditApple(
          developer,
          grant.user,
          null,
          signal,
          1000,
          (tracks) => alternateCodes(ctx, tracks),
          async (inv, proposals, reasons) => {
            const synced = new Set(linked.map((p) => p.apple))
            const inspection = {
              reasons,
              synced,
              protectedCopy: (song: string) => kept.has(editionKey(song)),
            }
            const batch = await proposeBatch(
              inv,
              proposals,
              'Delete These · ' + ticket.slice(0, 8).toUpperCase(),
              inspection,
            )
            coverageBreakdown = breakdown(inspection, batch)
            if (!batch) return
            value = {
              view: { ...batchPreview(batch, ticket), coverageBreakdown, kept: [] },
              editionKeys: batch.items.map(({ source }) => editionKey(source.id)),
              protectedLists: [...batch.affected.map((list) => list.id), ...(batch.shared ?? [])],
              box: seal({ batch, account: linkedAccount(grant.user) }),
              retryAt: 0,
              purgeAt: Date.now() + day,
            }
          },
        )
        await ctx.runMutation(internal.users.checkpointCleanup, {
          id,
          until,
          grant: credential,
          initial: true,
          summary: scanSummary(id, audit),
          value: value ?? null,
        })
        return {
          ...audit,
          coverageBreakdown,
          batchReason: value
            ? ''
            : 'No batch could be verified. Only exact matches with known playlist positions and private, editable playlists outside active syncs qualify.',
          recovery: playlistImpact(audit.recovery),
        }
      },
    ),
})

export const cleanup = action({
  args: {
    ticket: v.string(),
    selection: v.optional(v.array(v.number())),
    includeUnrated: v.optional(v.boolean()),
    step: v.union(v.literal('prepare'), v.literal('recheck'), v.literal('verify'), v.literal('dismiss')),
  },
  returns: v.null(),
  handler: async (ctx, { ticket, step, selection, includeUnrated }): Promise<null> => {
    if (!ticket) throw new ConvexError({ code: 'changed' })
    if (step === 'dismiss') return ctx.runMutation(internal.users.dismissCleanup, { ticket })
    return readConnected(
      ctx,
      'scan',
      async ({ id, until, grant, credential, saved, developer, signal, linked }) => {
        if (!saved) throw new ConvexError({ code: 'changed' })
        const { batch: original, account } = unseal(saved.box) as { batch: Batch; account: string }
        if (account !== linkedAccount(grant.user)) throw new ConvexError({ code: 'changed' })
        const selecting = step === 'prepare' && saved.view.phase === 'preview'
        if (!selecting && selection !== undefined) throw new ConvexError({ code: 'changed' })
        if (selecting && saved.view.kept?.some((i) => !selection || selection.includes(i)))
          throw new ConvexError({ code: 'changed' })
        const batch = selecting ? selectBatch(original, selection) : original
        if (selecting && batch.items.some((i) => i.unrated) && !includeUnrated)
          throw new ConvexError({ code: 'changed' })
        const protectedLists = () => [
          ...batch.affected.map((list) => list.id),
          ...(batch.shared ?? []),
          ...(batch.bin ? [batch.bin] : []),
        ]
        if (linked.some((pair) => protectedLists().includes(pair.apple)))
          throw new ConvexError({ code: 'linked' })
        const view = saved.view
        const prepare = step === 'prepare'
        if (
          view.phase === 'done' ||
          (prepare
            ? batch.staged ||
              !['preview', 'paused', 'preparing'].includes(view.phase) ||
              (view.phase === 'preview' && view.expires <= Date.now())
            : !batch.staged)
        )
          throw new ConvexError({ code: 'changed' })
        if (selecting)
          Object.assign(view, batchPreview(batch, ticket), { coverageBreakdown: undefined, kept: undefined })
        view.phase = prepare ? 'preparing' : 'checking'
        view.reason = ''
        view.expires = until
        const purgeAt = view.phase === 'preparing' ? Date.now() + 7 * day : saved.purgeAt
        let retryAt = 0
        async function checkpoint() {
          await ctx.runMutation(internal.users.checkpointCleanup, {
            id,
            until,
            grant: credential,
            initial: false,
            value: {
              view,
              box: seal({ batch, account }),
              protectedLists: protectedLists(),
              retryAt,
              purgeAt,
            },
          })
        }
        await checkpoint()
        const provider = cleanupProvider(developer, grant.user, signal, async () => {
          if (!prepare || until - Date.now() < 45000) throw new Error('Window closed')
          await checkpoint()
        })
        try {
          const remaining = await runCleanup(
            batch,
            prepare,
            cleanupReads(developer, grant.user, signal, batch),
            provider,
            checkpoint,
            new Set(linked.map((pair) => pair.apple)),
          )
          view.remaining = remaining
          view.phase = !remaining ? 'done' : remaining === batch.items.length ? 'ready' : 'partial'
          view.expires = Date.now() + 900000
        } catch (e) {
          if (e instanceof ConvexError) throw e
          if (e instanceof CleanupRateLimited || e instanceof AppleReadLimited)
            retryAt = Date.now() + e.retryAfterMs
          view.phase = batch.staged ? 'blocked' : 'paused'
          view.reason =
            e instanceof UnsafeBatch || e instanceof CleanupRateLimited || e instanceof AppleReadLimited
              ? e.message
              : 'Apple couldn’t confirm every step. Keep the originals and try again later.'
        }
        await checkpoint()
        return null
      },
      ticket,
    )
  },
})

const entry = v.object({
  id: v.string(),
  name: v.string(),
  sharedId: v.optional(v.string()),
  shareUrl: v.optional(v.string()),
  count: v.optional(v.number()),
  linked: v.boolean(),
})
type Item = {
  id: string
  name: string
  sharedId?: string
  shareUrl?: string
  count?: number
  linked: boolean
}
type Visibility = 'public' | 'private' | 'both'
function visibility(grant: Grant, scope?: string): Visibility {
  if (!scope) return grant.public ? 'public' : 'private'
  const scopes = scope.split(' ')
  const pub = scopes.includes('playlist-modify-public')
  const priv = scopes.includes('playlist-modify-private')
  if (!pub && !priv) throw new ConvexError({ code: 'permission' })
  return pub && priv ? 'both' : pub ? 'public' : 'private'
}
function readable(scope?: string): Visibility {
  return !scope || scope.split(' ').includes('playlist-read-private') ? 'both' : 'public'
}
export type PickerAccess = {
  token: string
  developer: string
  user: string
  owner: string
  signal: AbortSignal
  linked: { apple: string; spotify: string }[]
}
export async function readDirectory(data: PickerAccess, allowed: Visibility) {
  const session = createReadSession(data.signal)
  const [apple, spotify] = await Promise.all([
    applePlaylists(data.developer, data.user, session, false, true),
    spotifyPlaylists(data.token, session, { owner: data.owner, visibility: allowed }),
  ])
  function items(rows: typeof apple, side: 'apple' | 'spotify') {
    const linked = new Set(data.linked.map((pair) => pair[side]))
    return rows.map(({ id, name, count, sharedId, shareUrl }) => ({
      id,
      name,
      count,
      sharedId,
      shareUrl,
      linked: linked.has(id) || (!!sharedId && linked.has(sharedId)),
    }))
  }
  return { spotifyAccess: allowed, apple: items(apple, 'apple'), spotify: items(spotify, 'spotify') }
}
export const directoryResult = v.object({
  apple: v.array(entry),
  spotify: v.array(entry),
  spotifyAccess: v.union(v.literal('public'), v.literal('private'), v.literal('both')),
})
export const directory = action({
  args: { readOnly: v.optional(v.boolean()) },
  returns: directoryResult,
  handler: async (
    ctx,
    { readOnly },
  ): Promise<{ apple: Item[]; spotify: Item[]; spotifyAccess: Visibility }> =>
    readConnected(ctx, 'read', async (data) => {
      const token = await spotifyAccess(ctx, data)
      const allowed = readOnly ? readable(token.scope) : visibility(data.grant, token.scope)
      return readDirectory(
        { ...data, user: data.grant.user, owner: data.grant.owner, token: token.access_token },
        allowed,
      )
    }),
})
export const previewResult = v.object({
  ticket: v.string(),
  appleCount: v.number(),
  spotifyCount: v.number(),
  shared: v.number(),
  toApple: v.number(),
  toSpotify: v.number(),
  held: v.number(),
  deferred: v.number(),
  appleVisibility: v.string(),
  public: v.boolean(),
})
export async function inspectPair(
  data: PickerAccess,
  binding: z.infer<typeof pairBinding>,
  allowed: Visibility,
) {
  if (data.linked.some((p) => p.apple === binding.apple || p.spotify === binding.spotify))
    throw new ConvexError({ code: 'linked' })
  const provider = pairProviders(
    binding,
    { developer: data.developer, user: data.user, token: data.token },
    data.signal,
  )
  const actual = await provider.owners()
  if (actual.sharedId && data.linked.some((p) => p.apple === actual.sharedId))
    throw new ConvexError({ code: 'linked' })
  if (actual.owner !== data.owner || (allowed !== 'both' && (allowed === 'public') !== actual.public))
    throw new ConvexError({ code: 'permission' })
  const lists = await provider.read()
  const diff = pairDiff(lists)
  const ticket = randomUUID()
  return {
    actual,
    anchor: await anchorFor(lists),
    summary: {
      ticket,
      appleCount: lists.apple.length,
      spotifyCount: lists.spotify.length,
      shared: diff.shared,
      toApple: diff.toApple.eligible.length,
      toSpotify: diff.toSpotify.eligible.length,
      held: diff.toApple.held + diff.toSpotify.held,
      deferred: Math.max(0, diff.toApple.eligible.length + diff.toSpotify.eligible.length - pairBatchSize),
      appleVisibility: actual.appleVisibility,
      public: actual.public,
    },
  }
}
export const preview = action({
  args: { apple: v.string(), spotify: v.string(), appleName: v.string(), spotifyName: v.string() },
  returns: previewResult,
  handler: async (ctx, args): Promise<typeof previewResult.type> =>
    readConnected(ctx, 'read', async (data) => {
      const binding = pairBinding.parse(args)
      const { apple, spotify, appleName } = binding
      if (data.linked.some((p) => p.apple === apple || p.spotify === spotify))
        throw new ConvexError({ code: 'linked' })
      const token = await spotifyAccess(ctx, data)
      const { actual, anchor, summary } = await inspectPair(
        { ...data, user: data.grant.user, owner: data.grant.owner, token: token.access_token },
        binding,
        visibility(data.grant, token.scope),
      )
      const ticket = summary.ticket
      await ctx.runMutation(internal.users.remember, {
        id: data.id,
        until: data.until,
        apple,
        spotify,
        ticket,
        sharedId: actual.sharedId,
        label: appleName,
        anchor,
        grant: seal(approvalSchema.parse({ binding, ...actual })),
      })
      return summary
    }),
})

// Keep shared links in the browser. Compress the normalized library to fit Convex's
// 16 MiB response limit, including for libraries above the array length limit.
export const library = action({
  args: {},
  returns: v.object({ songs: v.bytes(), market: v.string(), skipped: v.number(), degraded: v.number() }),
  handler: async (ctx): Promise<{ songs: ArrayBuffer; market: string; skipped: number; degraded: number }> =>
    readConnected(ctx, 'scan', async ({ developer, grant, signal }) => {
      const session = createReadSession(signal)
      const library = await appleTracks(developer, grant.user, null, () => {}, session)
      const bytes = gzipSync(JSON.stringify(library.tracks))
      if (bytes.length > 10 * 1024 * 1024) throw new ConvexError({ code: 'tooLarge' })
      return {
        songs: Uint8Array.from(bytes).buffer,
        market: (await session.storefront) ?? '',
        skipped: library.skipped,
        degraded: library.degradedCatalog ?? 0,
      }
    }),
})

export const playlistDuplicates = action({
  args: { side: v.union(v.literal('spotify'), v.literal('apple')), id: v.string(), name: v.string() },
  handler: async (
    ctx,
    { side, id, name },
  ): Promise<{ count: number; rows: DuplicateReview[]; skipped: number; degraded: number }> =>
    readConnected(ctx, side === 'spotify' ? 'spotify' : 'read', async (data) => {
      const session = createReadSession(data.signal)
      const { developer, grant } = data
      const invalid = () => {
        throw new ConvexError({ code: 'changed' })
      }
      async function read() {
        if (side === 'apple') {
          if (!/^p\.[\w-]+$/.test(id)) return invalid()
          const playlists = await applePlaylists(developer, grant.user, session, false, true)
          if (!playlists.some((p) => p.id === id && p.name === name)) return invalid()
          return appleTracks(developer, grant.user, id, () => {}, session)
        }
        if (!/^[a-zA-Z0-9]{22}$/.test(id)) return invalid()
        const token = await spotifyAccess(ctx, data)
        const playlists = await spotifyPlaylists(token.access_token, session, {
          owner: grant.owner,
          visibility: readable(token.scope),
        })
        if (!playlists.some((p) => p.id === id && p.name === name)) return invalid()
        return spotifyTracks(token.access_token, id, () => {}, session)
      }
      const { tracks, skipped, degradedCatalog } = await read()
      return { count: tracks.length, rows: duplicateReview(tracks), skipped, degraded: degradedCatalog ?? 0 }
    }),
})

export const heldTracks = action({
  args: { id: v.id('playlistPairs'), checked: v.number() },
  returns: v.object({
    total: v.number(),
    rows: v.array(
      v.object({
        from: v.union(v.literal('apple'), v.literal('spotify')),
        position: v.number(),
        title: v.string(),
        artist: v.string(),
        album: v.string(),
        reason: v.string(),
      }),
    ),
  }),
  handler: async (ctx, { id, checked }): Promise<NonNullable<ReturnType<typeof holdExamples>>> =>
    readConnected(ctx, 'read', async (data) => {
      const row = await ctx.runMutation(internal.users.reserveReport, { id, checked, until: data.until })
      const approval = approvalSchema.parse(unseal(row.grant))
      if (
        approval.owner !== data.grant.owner ||
        approval.binding.apple !== row.apple ||
        approval.binding.spotify !== row.spotify
      )
        throw new ConvexError({ code: 'changed' })
      const token = await spotifyAccess(ctx, data)
      const provider = pairProviders(
        approval.binding,
        { developer: data.developer, user: data.grant.user, token: token.access_token },
        data.signal,
      )
      const owner = await provider.owners()
      if (
        owner.owner !== approval.owner ||
        owner.public !== approval.public ||
        owner.appleVisibility !== approval.appleVisibility
      )
        throw new ConvexError({ code: 'changed' })
      const lists = await provider.read()
      if ((await anchorFor(lists)).digest !== row.digest || (await matchingInputs(lists)) !== row.evidence)
        throw new ConvexError({ code: 'changed' })
      const report = holdExamples(lists, row.holds, row.catalog)
      if (!report || report.total !== row.held) throw new ConvexError({ code: 'changed' })
      return report
    }),
})

// Counts only. No track names, provider IDs, catalog searches on Spotify, or playlist writes.
export const diagnostics = internalAction({
  args: { id: v.id('playlistPairs'), scope: v.union(v.literal('pair'), v.literal('cleanup')) },
  handler: async (ctx, { id, scope }) => {
    if (scope === 'pair')
      return readConnected(
        ctx,
        'read',
        async (session) => {
          const { grant, developer, signal } = session
          const token = await spotifyAccess(ctx, session)
          const provider = pairProviders(
            grant.binding,
            { developer, user: grant.user, token: token.access_token },
            signal,
          )
          const owner = await provider.owners()
          if (
            owner.owner !== grant.owner ||
            owner.public !== grant.public ||
            (grant.appleVisibility !== undefined && grant.appleVisibility !== owner.appleVisibility)
          )
            throw new ConvexError({ code: 'changed' })
          return pairDiagnostics(await provider.read())
        },
        undefined,
        id,
      )
    return readConnected(
      ctx,
      'scan',
      async ({ grant, developer, signal, linked }) => {
        let groups: GroupReport | undefined
        const audit = await auditApple(
          developer,
          grant.user,
          null,
          signal,
          0,
          (tracks) => alternateCodes(ctx, tracks),
          async (inv, proposals, reasons) => {
            const inspection = { reasons, synced: new Set(linked.map((l) => l.apple)) }
            const batch = await proposeBatch(inv, proposals, 'Read-only comparison', inspection)
            groups = breakdown(inspection, batch)
          },
        )
        const {
          library,
          playlists,
          skipped,
          degraded,
          countMismatches,
          playlistSkips,
          playlistDegraded,
          duplicateGroups,
          recordingGroups,
          compilationEntries,
          unknownRatings,
          ambiguous,
          unresolved,
          alreadySaved,
          catalogMatches,
          suggestedGroups,
          suggestedReleases,
          search,
        } = audit
        return {
          library,
          playlists,
          skipped,
          degraded,
          countMismatches,
          playlistSkips,
          playlistDegraded,
          duplicateGroups,
          recordingGroups,
          compilationEntries,
          unknownRatings,
          ambiguous,
          unresolved,
          alreadySaved,
          catalogMatches,
          suggestedGroups,
          suggestedReleases,
          search,
          groups,
        }
      },
      undefined,
      id,
    )
  },
})
