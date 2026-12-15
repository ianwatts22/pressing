'use node'
import { v } from 'convex/values'
import { z } from 'zod'
import { internalAction } from './_generated/server'
import { publicGrantKey, seal, unseal } from '../engine/privateGrant'
import { retryAfterMs } from '../engine/operations'
import { soundCloudRedirect, type SoundCloudResult, type SoundCloudRow } from '../engine/soundcloud'

const api = 'https://api.soundcloud.com'
const playlist = /^soundcloud:playlists:\d+$/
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

function failure(response: Response): SoundCloudResult {
  if (response.status === 429)
    return { error: 'SoundCloud asked us to wait.', retryAt: Date.now() + (retryAfterMs(response) ?? 60000) }
  if ([400, 401].includes(response.status))
    return { error: 'Reconnect SoundCloud to continue.', reconnect: true }
  if (response.status === 403) return { error: 'SoundCloud declined access.' }
  return { error: 'SoundCloud didn’t respond as expected. Try again later.' }
}

const item = z.object({
  urn: z.string(),
  title: z.string().trim().min(1),
  track_count: z.number().int().nonnegative().nullish(),
  metadata_artist: z.string().nullish(),
  user: z.object({ username: z.string().nullish() }).nullish(),
})
const page = z.object({ collection: z.array(z.unknown()), next_href: z.string().nullish() })

async function read(token: string, urn?: string): Promise<SoundCloudResult> {
  if (urn !== undefined && !playlist.test(urn)) return { error: 'Choose a SoundCloud playlist.' }
  const path = urn ? '/playlists/' + urn + '/tracks' : '/me/playlists'
  let url = new URL(path, api)
  url.searchParams.set('linked_partitioning', 'true')
  if (!urn) {
    url.searchParams.set('show_tracks', 'false')
    url.searchParams.set('limit', '200')
  }
  const rows: SoundCloudRow[] = []
  const seen = new Set<string>()
  const signal = AbortSignal.timeout(25000)
  let partial = false
  while (seen.size < 5 && !seen.has(url.href)) {
    if (url.origin !== api || decodeURIComponent(url.pathname) !== path || url.username || url.password)
      return { error: 'SoundCloud sent an unexpected page.' }
    seen.add(url.href)
    const res = await fetch(url, {
      headers: { Authorization: 'OAuth ' + token, Accept: 'application/json' },
      redirect: 'error',
      signal,
    })
    if (!res.ok) return failure(res)
    const data = page.parse(await res.json())
    for (const entry of data.collection) {
      const row = item.safeParse(entry).data
      if (!row || !(urn ? /^soundcloud:tracks:\d+$/ : playlist).test(row.urn)) {
        partial = true
        continue
      }
      const { title } = row
      const artist = row.metadata_artist?.trim() || row.user?.username?.trim()
      rows.push({
        urn: row.urn,
        title,
        ...(urn && artist ? { artist } : {}),
        ...(!urn && row.track_count != null ? { count: row.track_count } : {}),
      })
    }
    if (!data.next_href) return { rows, partial }
    url = new URL(data.next_href, api)
  }
  return { rows, partial: true }
}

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
      return await read(token, urn)
    } catch {
      return { error: 'Couldn’t read SoundCloud. Reconnect and try again.' }
    }
  },
})
