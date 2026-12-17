'use node'
import { v } from 'convex/values'
import { z } from 'zod'
import { internalAction } from './_generated/server'
import { publicGrantKey, seal, unseal } from '../engine/privateGrant'
import { api, failure, readSoundCloud } from '../engine/soundcloudReader'
import { soundCloudRedirect, type SoundCloudResult } from '../engine/soundcloud'

const pending = z.strictObject({
  code: z.string().min(1).max(4096),
  verifier: z.string().regex(/^[\w.~\-]{43,128}$/),
})
const session = z.strictObject({
  provider: z.literal('soundcloud'),
  token: z.string().min(1).max(8192),
  expires: z.number(),
})

function credentials() {
  const clientId = process.env.SOUNDCLOUD_CLIENT_ID
  const secret = process.env.SOUNDCLOUD_CLIENT_SECRET
  if (
    process.env.PASS_THE_SET_SOUNDCLOUD_APPROVED !== 'true' ||
    !clientId ||
    !secret ||
    !process.env.DIAL_ENCRYPTION_KEY
  )
    return null
  return { clientId, secret }
}

export const config = internalAction({
  args: {},
  returns: v.union(v.null(), v.object({ clientId: v.string(), key: v.string() })),
  handler: async () => {
    const settings = credentials()
    return settings ? { clientId: settings.clientId, key: publicGrantKey() } : null
  },
})

export const request = internalAction({
  args: {
    command: v.union(v.literal('connect'), v.literal('read'), v.literal('disconnect')),
    grant: v.string(),
    urn: v.optional(v.string()),
  },
  returns: v.object({
    grant: v.optional(v.string()),
    expires: v.optional(v.number()),
    rows: v.optional(
      v.array(
        v.object({
          urn: v.string(),
          title: v.string(),
          artist: v.optional(v.string()),
          count: v.optional(v.number()),
          uploader: v.optional(v.string()),
          duration: v.optional(v.number()),
          isrc: v.optional(v.string()),
          access: v.optional(v.string()),
        }),
      ),
    ),
    partial: v.optional(v.boolean()),
    error: v.optional(v.string()),
    retryAt: v.optional(v.number()),
    reconnect: v.optional(v.boolean()),
  }),
  handler: async (_, { command, grant, urn }): Promise<SoundCloudResult> => {
    const settings = credentials()
    if (!settings || grant.length > 20000) return { error: 'SoundCloud is disabled.' }
    try {
      if (command === 'connect') {
        const { code, verifier } = pending.parse(unseal(grant))
        const res = await fetch('https://secure.soundcloud.com/oauth/token', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
          headers: { Accept: 'application/json' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: settings.clientId,
            client_secret: settings.secret,
            redirect_uri: soundCloudRedirect,
            code_verifier: verifier,
            code,
          }),
        })
        if (!res.ok) return failure(res)
        const data = z
          .object({ access_token: z.string(), expires_in: z.number().positive() })
          .parse(await res.json())
        const expires = Date.now() + Math.min(3600, data.expires_in) * 1000
        return {
          expires,
          grant: seal(
            session.parse({
              provider: 'soundcloud',
              token: data.access_token,
              expires,
            }),
          ),
        }
      }
      const { token, expires } = session.parse(unseal(grant))
      if (Date.now() >= expires) return { error: 'Reconnect SoundCloud to continue.', reconnect: true }
      if (command === 'disconnect') {
        const res = await fetch(api + '/disconnect', {
          method: 'POST',
          headers: { Authorization: 'OAuth ' + token },
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
        })
        return res.status === 204 ? {} : failure(res)
      }
      return await readSoundCloud(
        (url, signal) =>
          fetch(url, {
            headers: { Authorization: 'OAuth ' + token, Accept: 'application/json' },
            redirect: 'error',
            signal,
          }),
        urn,
      )
    } catch {
      return { error: 'Couldn’t read SoundCloud. Reconnect and try again.' }
    }
  },
})
