'use node'

import { createHash } from 'node:crypto'
import { ConvexError, v, type Infer } from 'convex/values'
import type { FunctionReturnType } from 'convex/server'
import { z } from 'zod'
import { challengeDuration, reconnectScopes, spotifyReconnectUri, type Service } from '../engine/connections'
import { retryDelay } from '../engine/operations'
import { publicGrantKey, seal, unseal } from '../engine/privateGrant'
import { applePlaylistOwner, spotifyPlaylistOwner } from '../engine/pairProviders'
import { AppleReadLimited } from '../engine/readers'
import { governSearch, pauseSearch } from '../engine/searchGate'
import { internal } from './_generated/api'
import { action, type ActionCtx } from './_generated/server'
import { signDeveloperToken } from './musicKit'
import { approvalSchema, grantSchema } from './pairRunner'

const service = v.union(v.literal('apple'), v.literal('spotify'))
const challenge = { spki: v.string(), issuedAt: v.number(), revision: v.string() }
export const challengeResult = v.union(
  v.object({ ...challenge, service: v.literal('apple'), developerToken: v.string() }),
  v.object({ ...challenge, service: v.literal('spotify'), client: v.string(), scopes: v.array(v.string()) }),
)
type Snapshot = FunctionReturnType<typeof internal.connectionData.load>
type Grant = z.infer<typeof grantSchema>

// Bind the one-time callback to this exact set of encrypted approvals, even if the browser switched accounts.
function revision(snapshot: Snapshot, provider: Service, time: number) {
  const binding = (row: Snapshot['root']) => [row.apple, row.spotify, row.grant]
  const parts = [
    snapshot.user,
    snapshot.id,
    snapshot.previouslyChecked,
    provider,
    time,
    binding(snapshot.root),
    snapshot.children.map(binding),
  ]
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url')
}

function credentials(snapshot: Snapshot) {
  const grant = grantSchema.parse(unseal(snapshot.root.grant))
  const approvals = [grant, ...snapshot.children.map((row) => approvalSchema.parse(unseal(row.grant)))]
  const bindings = [snapshot.root, ...snapshot.children]
  if (
    approvals.some(
      ({ binding, owner }, i) =>
        binding.apple !== bindings[i]!.apple ||
        binding.spotify !== bindings[i]!.spotify ||
        owner !== grant.owner,
    )
  )
    throw new ConvexError({ code: 'changed' })
  return { grant, scopes: reconnectScopes(approvals) }
}

function safeError(error: unknown) {
  return error instanceof ConvexError ? error : new ConvexError({ code: 'unavailable' })
}

export const start = action({
  args: { service },
  returns: challengeResult,
  handler: async (ctx, { service }): Promise<Infer<typeof challengeResult>> => {
    try {
      const snapshot = await ctx.runQuery(internal.connectionData.load, { service })
      const { grant, scopes } = credentials(snapshot)
      const issuedAt = Date.now()
      const challenge = { spki: publicGrantKey(), issuedAt, revision: revision(snapshot, service, issuedAt) }
      return service === 'apple'
        ? { ...challenge, service, developerToken: signDeveloperToken('web') }
        : { ...challenge, service, client: grant.client, scopes }
    } catch (error) {
      throw safeError(error)
    }
  },
})

export const packet = z.discriminatedUnion('service', [
  z.strictObject({
    service: z.literal('apple'),
    user: z.string().regex(/^[!-~]{8,8192}$/),
    revision: z.string(),
    issuedAt: z.number(),
  }),
  z.strictObject({
    service: z.literal('spotify'),
    code: z.string().min(1).max(4096),
    verifier: z.string().regex(/^[\w.~-]{43,128}$/),
    revision: z.string(),
    issuedAt: z.number(),
  }),
])
type Packet = z.infer<typeof packet>
async function verifyApple(grant: Grant, previouslyChecked: boolean, user: string, signal: AbortSignal) {
  const current = await applePlaylistOwner(grant.binding, signDeveloperToken(false), user, signal)
  if (previouslyChecked && grant.appleVisibility === undefined && current.appleVisibility === 'private')
    return { ...grant, user, appleVisibility: 'private' as const }
  if (current.appleVisibility !== grant.appleVisibility) throw new ConvexError({ code: 'changed' })
  return { ...grant, user }
}

export async function spotifyCode(
  ctx: ActionCtx,
  data: Extract<Packet, { service: 'spotify' }>,
  client: string,
  scopes: string[],
  signal: AbortSignal,
) {
  governSearch(signal, {
    claim: () => ctx.runMutation(internal.searchBudget.claim, {}),
    block: (delayMs) => ctx.runMutation(internal.searchBudget.block, { delayMs }),
  })
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    redirect: 'error',
    signal,
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client,
      redirect_uri: spotifyReconnectUri,
      code: data.code,
      code_verifier: data.verifier,
    }),
  })
  if (response.status === 429) {
    await pauseSearch(signal, retryDelay(response, 60_000))
    throw new ConvexError({ code: 'cooldown' })
  }
  if (!response.ok) throw new ConvexError({ code: 'expired' })
  const token = z
    .object({ access_token: z.string().min(1), refresh_token: z.string().min(1), scope: z.string() })
    .parse(await response.json())
  const allowed = new Set(token.scope.split(' '))
  if (scopes.some((scope) => !allowed.has(scope)) || allowed.size !== scopes.length)
    throw new ConvexError({ code: 'permissions' })
  return token
}

async function verifySpotify(
  ctx: ActionCtx,
  data: Extract<Packet, { service: 'spotify' }>,
  grant: Grant,
  scopes: string[],
  signal: AbortSignal,
) {
  const token = await spotifyCode(ctx, data, grant.client, scopes, signal)
  const current = await spotifyPlaylistOwner(grant.binding, token.access_token, signal)
  if (current.owner !== grant.owner || current.public !== grant.public)
    throw new ConvexError({ code: 'changed' })
  return { ...grant, refresh: token.refresh_token }
}

export const finish = action({
  args: { service, box: v.string() },
  returns: v.null(),
  handler: async (ctx, { service, box }): Promise<null> => {
    try {
      if (box.length > 20_000) throw new ConvexError({ code: 'expired' })
      const previous: Snapshot = await ctx.runQuery(internal.connectionData.load, { service })
      const data = packet.parse(unseal(box))
      const elapsed = Date.now() - data.issuedAt
      if (
        data.service !== service ||
        elapsed < 0 ||
        elapsed > challengeDuration ||
        data.revision !== revision(previous, service, data.issuedAt)
      )
        throw new ConvexError({ code: 'expired' })
      const { grant, scopes } = credentials(previous)
      const lease = await ctx.runMutation(internal.users.beginRead, {
        scan: false,
        spotifyOnly: service === 'spotify',
      })
      let retryAt: number | undefined
      try {
        if (lease.id !== previous.id || lease.grant !== previous.root.grant)
          throw new ConvexError({ code: 'changed' })
        const signal = AbortSignal.timeout(60_000)
        const next =
          data.service === 'spotify'
            ? await verifySpotify(ctx, data, grant, scopes, signal)
            : await verifyApple(grant, previous.previouslyChecked, data.user, signal)
        await ctx.runMutation(internal.connectionData.commit, {
          service,
          until: lease.until,
          previous,
          grant: seal(next),
        })
      } catch (error) {
        if (error instanceof AppleReadLimited) {
          retryAt = Date.now() + error.retryAfterMs
          throw new ConvexError({ code: 'cooldown' })
        }
        throw error
      } finally {
        await ctx.runMutation(internal.users.endRead, {
          id: lease.id,
          until: lease.until,
          scan: false,
          retryAt,
        })
      }
      return null
    } catch (error) {
      throw safeError(error)
    }
  },
})
