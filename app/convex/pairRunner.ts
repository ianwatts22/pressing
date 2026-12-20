'use node'
import { v } from 'convex/values'
import { z } from 'zod'
import { internalAction } from './_generated/server'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { pairBinding, pairProviders } from '../engine/pairProviders'
import { anchorFor, applyPair, pairDiff, WriteDeclined } from '../engine/pairSync'
import { seal, unseal } from '../engine/privateGrant'
import { governSearch, pauseSearch } from '../engine/searchGate'
import { retryDelay } from '../engine/operations'
import { auditApple } from '../engine/appleCleanup'
import { signDeveloperToken } from './musicKit'

const grantSchema = z.object({
  binding: pairBinding,
  client: z.string().min(1),
  refresh: z.string().min(1),
  user: z.string().min(1),
  owner: z.string().min(1),
  public: z.boolean(),
  appleVisibility: z.enum(['public', 'private', 'unknown']).optional(),
})
export const run = internalAction({
  args: { id: v.id('playlistPairs'), generation: v.number(), incremental: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { incremental, ...ticket }): Promise<null> => {
    const row: Doc<'playlistPairs'> | null = await ctx.runQuery(internal.pairs.load, ticket)
    if (!row) return null
    const signal = AbortSignal.timeout(240000)
    governSearch(signal, {
      claim: () => ctx.runMutation(internal.searchBudget.claim, {}),
      block: (delayMs) => ctx.runMutation(internal.searchBudget.block, { delayMs }),
    })
    const result = {
      addedApple: 0,
      addedSpotify: 0,
      held: row.held,
      deferred: row.deferred,
      cursor: row.cursor ?? 0,
      anchor: row.anchor,
    }
    async function execute(row: Doc<'playlistPairs'>) {
      const grant = grantSchema.parse(unseal(row.grant))
      if (grant.binding.apple !== row.apple || grant.binding.spotify !== row.spotify) return 'changed'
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
        await pauseSearch(signal, retryDelay(response, 60000))
        return 'cooldown'
      }
      if (!response.ok) return response.status >= 500 ? 'failed' : 'reconnect'
      const token = z
        .object({
          access_token: z.string().min(1),
          refresh_token: z.string().min(1).optional(),
          scope: z.string().optional(),
        })
        .parse(await response.json())
      if (token.refresh_token)
        await ctx.runMutation(internal.pairs.checkpoint, {
          ...ticket,
          grant: seal({ ...grant, refresh: token.refresh_token }),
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
      const prefix = await anchorFor({
        apple: lists.apple.slice(0, previous.apple),
        spotify: lists.spotify.slice(0, previous.spotify),
      })
      if (prefix.digest !== previous.digest) return 'changed'
      if (
        !row.checked &&
        (lists.apple.length !== previous.apple || lists.spotify.length !== previous.spotify)
      )
        return 'changed'
      if (incremental && lists.apple.length === previous.apple && lists.spotify.length === previous.spotify)
        return 'unchanged'
      const unchanged = lists.apple.length === previous.apple && lists.spotify.length === previous.spotify
      const plan = await provider.plan(lists, unchanged ? (row.cursor ?? 0) : 0)
      const after = await applyPair(lists, plan.additions, {
        read: provider.read,
        confirmed: async (side, current) => {
          result.anchor = await anchorFor(current)
          if (side === 'apple') result.addedApple = plan.additions.apple.length
          else result.addedSpotify = plan.additions.spotify.length
          result.cursor = 0
          result.deferred =
            plan.deferred + (plan.backlog ?? 0) + (side === 'apple' ? plan.additions.spotify.length : 0)
          await ctx.runMutation(internal.pairs.checkpoint, { ...ticket, pending: false })
        },
        append: async (side, items) => {
          await check()
          await ctx.runMutation(internal.pairs.checkpoint, { ...ticket, pending: true })
          await provider.append(side, items)
        },
      })
      result.deferred = plan.deferred + (plan.backlog ?? 0)
      result.cursor = plan.cursor ?? 0
      const diff = pairDiff(after)
      result.held = Math.max(
        0,
        diff.toApple.held +
          diff.toApple.eligible.length +
          diff.toSpotify.held +
          diff.toSpotify.eligible.length -
          result.deferred,
      )
      result.anchor = await anchorFor(after)
      result.addedApple = plan.additions.apple.length
      result.addedSpotify = plan.additions.spotify.length
      return 'verified'
    }
    const phase = await execute(row).catch((e) =>
      e instanceof WriteDeclined ? (e.status === 429 ? 'cooldown' : 'reconnect') : 'failed',
    )
    await ctx.runMutation(internal.pairs.finish, { ...ticket, ...result, phase })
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
    return auditApple(
      signDeveloperToken(false),
      grant.user,
      transferName,
      AbortSignal.timeout(510000),
      detailLimit,
    )
  },
})
