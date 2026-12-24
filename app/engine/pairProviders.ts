import { z } from 'zod'
import { appleCandidates, appleTracks, createReadSession, spotifyTracks } from './readers'
import { spotifyMatches } from './spotifySync'
import { pairBatchSize, WriteDeclined, planPair, type RetryContext, type Lists, type Side } from './pairSync'
import { retryDelay } from './operations'
import { pauseSearch } from './searchGate'
import { beginRequest, quotaExceeded } from './syncDiagnostics'
import type { Track } from './types'

export const pairBinding = z.object({
  apple: z.string().regex(/^p\.[a-zA-Z0-9_-]+$/),
  spotify: z.string().regex(/^[a-zA-Z0-9]{22}$/),
  appleName: z.string().min(1).max(250),
  spotifyName: z.string().min(1).max(250),
})
export type Binding = z.infer<typeof pairBinding>
export type Access = { developer: string; user: string; token: string }

function appleTarget(pair: Binding, developer: string, user: string) {
  return {
    appleURL: 'https://api.music.apple.com/v1/me/library/playlists/' + pair.apple,
    appleHeaders: { Authorization: 'Bearer ' + developer, 'Music-User-Token': user },
  }
}
function spotifyTarget(pair: Binding, token: string) {
  return {
    spotifyURL: 'https://api.spotify.com/v1/playlists/' + pair.spotify,
    spotifyHeaders: { Authorization: 'Bearer ' + token },
  }
}

export async function applePlaylistOwner(
  pair: Binding,
  developer: string,
  user: string,
  signal: AbortSignal,
) {
  const { appleURL, appleHeaders } = appleTarget(pairBinding.parse(pair), developer, user)
  const a = await createReadSession(signal).apple.request(new URL(appleURL), appleHeaders)
  const attrs = z
    .object({
      data: z
        .array(
          z.object({
            id: z.literal(pair.apple),
            attributes: z.object({
              name: z.literal(pair.appleName),
              playParams: z.object({ globalId: z.string().optional() }).nullish(),
              canEdit: z.literal(true),
              isPublic: z.boolean().optional(),
              isCollaborative: z.literal(false).optional(),
            }),
          }),
        )
        .length(1),
    })
    .safeParse(a)
  if (!attrs.success) throw Error('Apple Music did not confirm an editable personal playlist.')

  const visible = attrs.data.data[0]!.attributes.isPublic
  return {
    sharedId: attrs.data.data[0]!.attributes.playParams?.globalId,
    appleVisibility: visible === undefined ? 'unknown' : visible ? 'public' : 'private',
  }
}

export async function spotifyPlaylistOwner(pair: Binding, token: string, signal: AbortSignal) {
  const { spotifyURL, spotifyHeaders } = spotifyTarget(pairBinding.parse(pair), token)
  const session = createReadSession(signal)
  const [s, me] = await Promise.all([
    session.spotify.request(
      new URL(spotifyURL + '?fields=id,name,owner(id),public,collaborative'),
      spotifyHeaders,
    ),
    session.spotify.request(new URL('https://api.spotify.com/v1/me'), spotifyHeaders),
  ])
  const owned = z
    .object({
      id: z.literal(pair.spotify),
      name: z.literal(pair.spotifyName),
      owner: z.object({ id: z.string().min(1) }),
      public: z.boolean(),
      collaborative: z.literal(false),
    })
    .safeParse(s)
  if (!owned.success || owned.data.owner.id !== me.id)
    throw Error('Spotify did not confirm a playlist you own.')

  return { owner: owned.data.owner.id, public: owned.data.public }
}

export function pairProviders(binding: Binding, access: Access, signal: AbortSignal) {
  const pair = pairBinding.parse(binding)
  const { developer, user, token } = access
  const { appleURL, appleHeaders } = appleTarget(pair, developer, user)
  const { spotifyURL, spotifyHeaders } = spotifyTarget(pair, token)
  async function owners() {
    const [apple, spotify] = await Promise.all([
      applePlaylistOwner(pair, developer, user, signal),
      spotifyPlaylistOwner(pair, token, signal),
    ])
    return { ...apple, ...spotify }
  }
  async function read(): Promise<Lists> {
    const session = createReadSession(signal)
    const [apple, spotify] = await Promise.all([
      appleTracks(developer, user, pair.apple, () => {}, session),
      spotifyTracks(token, pair.spotify, () => {}, session),
    ])
    if (apple.skipped || spotify.skipped || apple.degradedCatalog) throw Error('Incomplete playlist')
    return { apple: apple.tracks, spotify: spotify.tracks }
  }
  async function plan(lists: Lists, skip = 0, retry?: RetryContext) {
    const session = createReadSession(signal)
    const searches = new Map<string, Track[]>()
    const find = (t: Track) => appleCandidates(t, developer, user, session, false, undefined, undefined, true)
    const early = new Map<Track, ReturnType<typeof find>>()
    // Fill the session's free request slots with the next songs. A lookup that fails
    // before its turn is repeated on its turn, so it only counts where it would have.
    async function readAhead(t: Track) {
      const result = find(t)
      early.set(t, result)
      const failed = await result.then(
        (r) => r.incomplete,
        () => true,
      )
      if (failed && session.apple.troubled()) early.delete(t)
    }
    return planPair(
      lists,
      async (side, t, next) => {
        if (side === 'spotify') return spotifyMatches(token, t, signal, true, searches, 'complete')
        const current = early.get(t) ?? find(t)
        for (const song of next.slice(0, session.apple.parallel - 1))
          if (!early.has(song) && !session.apple.troubled()) void readAhead(song)
        const result = await current
        return result.incomplete ? [] : result.tracks
      },
      pairBatchSize,
      skip,
      retry,
    )
  }
  async function append(side: Side, items: Track[]) {
    const apple = side === 'apple'
    if (
      !items.length ||
      items.length > pairBatchSize ||
      items.some((t) => !(apple ? /^\d+$/ : /^[a-zA-Z0-9]{22}$/).test(t.id))
    )
      throw Error('Invalid additions')
    const incident = beginRequest(signal, apple ? 'Apple Music' : 'Spotify', 'append')
    const response = await fetch(apple ? appleURL + '/tracks' : spotifyURL + '/items', {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: { ...(apple ? appleHeaders : spotifyHeaders), 'Content-Type': 'application/json' },
      body: JSON.stringify(
        apple
          ? { data: items.map((t) => ({ id: t.id, type: 'songs' })) }
          : { uris: items.map((t) => 'spotify:track:' + t.id) },
      ),
    }).catch((error) => {
      incident?.(null, 'network')
      throw error
    })
    if (response.ok) return
    if (response.status === 429) {
      const quota = await quotaExceeded(response)
      const delay = Math.max(quota ? 60000 : 1000, retryDelay(response, 60000))
      incident?.(response, quota ? 'quota' : 'rate_limit', delay)
      if (!apple) await pauseSearch(signal, delay)
      throw new WriteDeclined(response.status)
    }
    if (response.status === 401 || response.status === 403) {
      incident?.(response, 'denied')
      throw new WriteDeclined(response.status)
    }
    incident?.(response, response.status >= 500 ? 'server' : 'invalid')
    throw Error('Unconfirmed append')
  }
  return { owners, read, plan, append }
}
