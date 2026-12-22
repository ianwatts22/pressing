import { v, ConvexError } from 'convex/values'
import { env, internalMutation, internalQuery, query, mutation, type QueryCtx } from './_generated/server'
import { internal } from './_generated/api'
import { spotifyCooldown } from './searchBudget'
import { linkedPlaylists } from './users'
import { enrollPair } from './pairs'
import { spotifyReconnectUri } from '../engine/connections'

const minute = 60_000
const day = 24 * 60 * minute
const denied = (): never => {
  throw new ConvexError({ code: 'denied' })
}
const expired = (): never => {
  throw new ConvexError({ code: 'expired' })
}
const byToken = (ctx: QueryCtx, token: string) =>
  ctx.db
    .query('users')
    .withIndex('by_token', (q) => q.eq('tokenIdentifier', token))
    .unique()

// Operator only. No access by email, and never attach an existing personal pair.
export const allow = internalMutation({
  args: { subject: v.string(), client: v.string() },
  returns: v.null(),
  handler: async (ctx, { subject, client }) => {
    const issuer = env.CLERK_JWT_ISSUER_DOMAIN
    if (
      !issuer ||
      issuer === 'disabled' ||
      !/^user_[a-zA-Z0-9]+$/.test(subject) ||
      !/^[a-zA-Z0-9]{32}$/.test(client)
    )
      return denied()
    const user = await byToken(ctx, issuer + '|' + subject)
    if (
      !user ||
      user.syncs ||
      user.connectedTools ||
      user.cleanup ||
      (user.invitation && user.invitation.expires > Date.now())
    )
      return denied()
    const nonce = crypto.randomUUID(),
      expires = Date.now() + 7 * day
    await ctx.db.patch(user._id, { invitation: { client, nonce, expires, until: 0, retryAt: 0 } })
    await ctx.scheduler.runAt(expires, internal.invitations.purge, { user: user._id, expires })
    return null
  },
})
export const revoke = internalMutation({
  args: { subject: v.string() },
  returns: v.null(),
  handler: async (ctx, { subject }) => {
    const issuer = env.CLERK_JWT_ISSUER_DOMAIN
    if (!issuer || issuer === 'disabled' || !/^user_[a-zA-Z0-9]+$/.test(subject)) return denied()
    const user = await byToken(ctx, issuer + '|' + subject)
    if (!user?.invitation) return denied()
    await ctx.db.patch(user._id, { invitation: undefined })
    return null
  },
})
export const purge = internalMutation({
  args: { user: v.id('users'), expires: v.number() },
  returns: v.null(),
  handler: async (ctx, { user, expires }) => {
    const inv = (await ctx.db.get(user))?.invitation
    if (!inv || expires > Date.now()) return null
    if (inv.expires <= Date.now()) await ctx.db.patch(user, { invitation: undefined })
    else if (inv.session?.expires === expires)
      await ctx.db.patch(user, {
        invitation: { ...inv, session: undefined, preview: undefined, until: 0, nonce: crypto.randomUUID() },
      })
    return null
  },
})
async function current(ctx: QueryCtx) {
  const auth = await ctx.auth.getUserIdentity()
  if (!auth || process.env.SPOTIFY_RECONNECT_URI !== spotifyReconnectUri) return null
  const user = await byToken(ctx, auth.tokenIdentifier)
  const invite = user?.invitation
  if (!user || user.connectedTools || user.syncs || user.cleanup || !invite || invite.expires <= Date.now())
    return null
  return { user: user._id, invite }
}
export const status = query({
  args: {},
  returns: v.union(v.null(), v.object({ spotify: v.boolean(), apple: v.boolean(), expires: v.number() })),
  handler: async (ctx) => {
    const info = await current(ctx)
    if (!info) return null
    const { session, expires } = info.invite
    const active = !!session && session.expires > Date.now()
    return { spotify: active, apple: active && !!session.apple, expires: active ? session.expires : expires }
  },
})
export const cancel = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const { user, invite } = (await current(ctx)) ?? denied()
    await ctx.db.patch(user, {
      invitation: { ...invite, session: undefined, preview: undefined, until: 0, nonce: crypto.randomUUID() },
    })
    return null
  },
})
export const challenge = internalQuery({
  args: {},
  handler: async (ctx) => {
    const { invite, user } = (await current(ctx)) ?? denied()
    if (invite.until > Date.now()) throw new ConvexError({ code: 'busy' })
    return { user, client: invite.client, nonce: invite.nonce, expires: invite.expires }
  },
})
export const reserve = internalMutation({
  args: {},
  handler: async (ctx) => {
    const { invite, user } = (await current(ctx)) ?? denied()
    const now = Date.now()
    if (invite.until > now) throw new ConvexError({ code: 'busy' })
    if (invite.retryAt > now || (await spotifyCooldown(ctx))) throw new ConvexError({ code: 'cooldown' })
    const until = now + 120000
    await ctx.db.patch(user, { invitation: { ...invite, until } })
    return {
      user,
      client: invite.client,
      nonce: invite.nonce,
      expires: invite.expires,
      until,
      session: invite.session,
      linked: invite.session?.apple ? await linkedPlaylists(ctx) : [],
    }
  },
})
const preview = v.object({
  ticket: v.string(),
  sharedId: v.optional(v.string()),
  grant: v.string(),
  apple: v.string(),
  spotify: v.string(),
  label: v.string(),
  anchor: v.object({ apple: v.number(), spotify: v.number(), digest: v.string() }),
})
export const finish = internalMutation({
  args: {
    nonce: v.string(),
    until: v.number(),
    retryAt: v.optional(v.number()),
    result: v.optional(
      v.union(v.object({ spotify: v.string() }), v.object({ apple: v.string() }), v.object({ preview })),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { nonce, until, retryAt, result }) => {
    const { user, invite } = (await current(ctx)) ?? denied()
    const now = Date.now()
    if (invite.nonce !== nonce || invite.until !== until || until <= now) return expired()
    const next = { ...invite, until: 0, retryAt: Math.max(invite.retryAt, retryAt ?? 0) }
    if (result) {
      const session = invite.session
      if ('spotify' in result) {
        if (result.spotify.length > 30000) return expired()
        next.session = { spotify: result.spotify, expires: Math.min(now + 20 * minute, invite.expires) }
        next.nonce = crypto.randomUUID()
        next.preview = undefined
        await ctx.scheduler.runAt(next.session.expires, internal.invitations.purge, {
          user,
          expires: next.session.expires,
        })
      } else {
        if (!session || session.expires <= now) return expired()
        if ('apple' in result) {
          if (result.apple.length > 18000) return expired()
          next.session = { ...session, apple: result.apple }
          next.nonce = crypto.randomUUID()
          next.preview = undefined
        } else {
          if (!session.apple || result.preview.grant.length > 20000) return expired()
          next.preview = { ...result.preview, expires: Math.min(now + 10 * minute, session.expires) }
        }
      }
    }
    await ctx.db.patch(user, { invitation: next })
    return null
  },
})
export const confirm = mutation({
  args: { ticket: v.string() },
  returns: v.null(),
  handler: async (ctx, { ticket }) => {
    const { user, invite } = (await current(ctx)) ?? denied()
    const p = invite.preview
    if (!p || p.ticket !== ticket || p.expires <= Date.now() || !invite.session?.apple) return expired()
    if (invite.until > Date.now()) throw new ConvexError({ code: 'busy' })
    if (invite.retryAt > Date.now() || (await spotifyCooldown(ctx)))
      throw new ConvexError({ code: 'cooldown' })
    const daily = await ctx.db.query('dailySync').unique()
    if (daily && (daily.source === p.apple || p.sharedId === daily.source || daily.target === p.spotify))
      throw new ConvexError({ code: 'linked' })
    const { apple, spotify, label, grant, anchor } = p
    const pair = await enrollPair(ctx, {
      apple,
      spotify,
      label,
      grant,
      anchor,
      manager: user,
      cadence: 'daily',
    })
    await ctx.db.patch(user, {
      invitation: undefined,
      syncs: { pair, pairName: label, selfService: true },
      connectedTools: true,
    })
    return null
  },
})
