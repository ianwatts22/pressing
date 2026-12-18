import { getAuthUserId } from '@convex-dev/auth/server'
import { v } from 'convex/values'
import { components } from './_generated/api'
import { env, internalMutation, query } from './_generated/server'

export const createUser = internalMutation({
  args: { method: v.object({ name: v.literal('usernamePasskey'), profile: v.object({}) }) },
  returns: v.id('users'),
  handler: async (ctx) => {
    // Registration stays closed until this deployment has its own passkey domain.
    if (!env.PASSKEY_ORIGIN || !env.PASSKEY_RP_ID) throw Error('Passkey registration is closed')
    return ctx.db.insert('users', {})
  },
})

export const current = query({
  args: {},
  returns: v.union(v.string(), v.null()),
  handler: async (ctx): Promise<string | null> => {
    const userId = await getAuthUserId(ctx)
    if (!userId || !(await ctx.db.get('users', userId))) return null
    return ctx.runQuery(components.authUsername.public.getUsername, { userId })
  },
})
