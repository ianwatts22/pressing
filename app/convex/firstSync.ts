'use node'
import { createHash } from 'node:crypto'
import { ConvexError, v, type Infer } from 'convex/values'
import type { FunctionReturnType, FunctionArgs } from 'convex/server'
import { z } from 'zod'
import { internal } from './_generated/api'
import { action, type ActionCtx } from './_generated/server'
import { packet, challengeResult, spotifyCode } from './connections'
import {
  grantSchema,
  directoryResult,
  inspectPair,
  previewResult,
  readDirectory,
  type PickerAccess,
} from './pairRunner'
import { challengeDuration, reconnectScopes, type Service } from '../engine/connections'
import { publicGrantKey, seal, unseal } from '../engine/privateGrant'
import { AppleReadLimited, createReadSession, getMarket } from '../engine/readers'
import { pairBinding } from '../engine/pairProviders'
import { governSearch } from '../engine/searchGate'
import { signDeveloperToken } from './musicKit'

type Lease = FunctionReturnType<typeof internal.invitations.reserve>
type Result = FunctionArgs<typeof internal.invitations.finish>['result']
const service = v.union(v.literal('apple'), v.literal('spotify'))
const scopes = reconnectScopes([{ public: false }, { public: true }])
const expired = (): never => {
  throw new ConvexError({ code: 'expired' })
}
const pendingSpotify = z.object({
  access: z.string().min(1),
  refresh: z.string().min(1),
  owner: z.string().min(1),
})
const pendingApple = z.object({ user: z.string().min(1) })
const revision = (lease: Pick<Lease, 'nonce' | 'user' | 'client'>, service: Service, time: number) =>
  createHash('sha256')
    .update(JSON.stringify([lease.nonce, lease.user, lease.client, service, time]))
    .digest('base64url')

export const start = action({
  args: { service },
  returns: challengeResult,
  handler: async (ctx, { service }): Promise<Infer<typeof challengeResult>> => {
    const info = await ctx.runQuery(internal.invitations.challenge, {})
    const issuedAt = Date.now()
    const state = { spki: publicGrantKey(), issuedAt, revision: revision(info, service, issuedAt) }
    return service === 'apple'
      ? { ...state, service, developerToken: signDeveloperToken('web') }
      : { ...state, service, client: info.client, scopes }
  },
})

async function duringSetup<T>(
  ctx: ActionCtx,
  work: (lease: Lease, signal: AbortSignal) => Promise<{ value: T; result?: Result }>,
): Promise<T> {
  const lease = await ctx.runMutation(internal.invitations.reserve, {})
  const signal = AbortSignal.timeout(90_000)
  governSearch(signal, {
    claim: () => ctx.runMutation(internal.searchBudget.claim, {}),
    block: (delayMs) => ctx.runMutation(internal.searchBudget.block, { delayMs }),
  })
  let retryAt: number | undefined
  let result: Result
  try {
    const response = await work(lease, signal)
    result = response.result
    return response.value
  } catch (e) {
    if (e instanceof ConvexError) throw e
    if (e instanceof AppleReadLimited) {
      retryAt = Date.now() + e.retryAfterMs
      throw new ConvexError({ code: 'cooldown' })
    }
    throw new ConvexError({ code: 'unavailable' })
  } finally {
    await ctx.runMutation(internal.invitations.finish, {
      nonce: lease.nonce,
      until: lease.until,
      retryAt,
      result,
    })
  }
}
export const finish = action({
  args: { service, box: v.string() },
  returns: v.null(),
  handler: async (ctx, { service, box }): Promise<null> =>
    duringSetup(ctx, async (lease, signal) => {
      if (box.length > 20000) return expired()
      const data = packet.parse(unseal(box))
      const elapsed = Date.now() - data.issuedAt
      if (
        data.service !== service ||
        elapsed < 0 ||
        elapsed > challengeDuration ||
        data.revision !== revision(lease, service, data.issuedAt)
      )
        return expired()
      const session = createReadSession(signal)
      if (data.service === 'spotify') {
        const token = await spotifyCode(ctx, data, lease.client, scopes, signal)
        const profile = await session.spotify.request(new URL('https://api.spotify.com/v1/me'), {
          Authorization: 'Bearer ' + token.access_token,
        })
        const owner = z.string().min(1).parse(profile.id)
        return {
          value: null,
          result: { spotify: seal({ owner, refresh: token.refresh_token, access: token.access_token }) },
        }
      }
      if (!lease.session || lease.session.expires <= Date.now()) return expired()
      await getMarket(
        { Authorization: 'Bearer ' + signDeveloperToken(false), 'Music-User-Token': data.user },
        session,
      )
      return { value: null, result: { apple: seal({ user: data.user }) } }
    }),
})

function accounts(lease: Lease, signal: AbortSignal) {
  const pending = lease.session
  if (!pending?.apple || pending.expires <= Date.now()) return expired()
  const { owner, access, refresh } = pendingSpotify.parse(unseal(pending.spotify))
  const { user } = pendingApple.parse(unseal(pending.apple))
  const picker: PickerAccess = {
    user,
    owner,
    developer: signDeveloperToken(false),
    token: access,
    signal,
    linked: lease.linked,
  }
  return { refresh, picker }
}

export const directory = action({
  args: {},
  returns: directoryResult,
  handler: async (ctx): Promise<Awaited<ReturnType<typeof readDirectory>>> =>
    duringSetup(ctx, async (lease, signal) => {
      const { picker } = accounts(lease, signal)
      return { value: await readDirectory(picker, 'both') }
    }),
})
export const preview = action({
  args: { apple: v.string(), spotify: v.string(), appleName: v.string(), spotifyName: v.string() },
  returns: previewResult,
  handler: async (ctx, args): Promise<Infer<typeof previewResult>> =>
    duringSetup(ctx, async (lease, signal) => {
      const { picker, refresh } = accounts(lease, signal)
      const binding = pairBinding.parse(args)
      const { actual, summary, anchor } = await inspectPair(picker, binding, 'both')
      const grant = seal(
        grantSchema.parse({ ...actual, binding, client: lease.client, refresh, user: picker.user }),
      )
      return {
        value: summary,
        result: {
          preview: {
            ticket: summary.ticket,
            sharedId: actual.sharedId,
            grant,
            anchor,
            apple: binding.apple,
            spotify: binding.spotify,
            label: binding.appleName,
          },
        },
      }
    }),
})
