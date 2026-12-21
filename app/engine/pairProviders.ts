import { z } from 'zod'
import { appleCandidates, appleTracks, createReadSession, spotifyTracks } from './readers'
import { spotifyMatches } from './spotifySync'
import { pairBatchSize, WriteDeclined, planPair, type Lists, type Side } from './pairSync'
import { retryDelay } from './operations'
import { pauseSearch } from './searchGate'
import type { Track } from './types'

export const pairBinding = z.object({
  apple: z.string().regex(/^p\.[a-zA-Z0-9_-]+$/),
  spotify: z.string().regex(/^[a-zA-Z0-9]{22}$/),
  appleName: z.string().min(1).max(250),
  spotifyName: z.string().min(1).max(250),
})
export type Binding = z.infer<typeof pairBinding>
export type Access = { developer: string; user: string; token: string }

export function pairProviders(binding: Binding, access: Access, signal: AbortSignal) {
  const pair = pairBinding.parse(binding)
  const { developer, user, token } = access
  const appleHeaders = { Authorization: 'Bearer ' + developer, 'Music-User-Token': user }
  const spotifyHeaders = { Authorization: 'Bearer ' + token }
  const appleURL = 'https://api.music.apple.com/v1/me/library/playlists/' + pair.apple
  const spotifyURL = 'https://api.spotify.com/v1/playlists/' + pair.spotify
  async function owners() {
    const session = createReadSession(signal)
    const [a, s, me] = await Promise.all([
      session.apple.request(new URL(appleURL), appleHeaders),
      session.spotify.request(
        new URL(spotifyURL + '?fields=id,name,owner(id),public,collaborative'),
        spotifyHeaders,
      ),
      session.spotify.request(new URL('https://api.spotify.com/v1/me'), spotifyHeaders),
    ])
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
    const visible = attrs.data.data[0]!.attributes.isPublic
    return {
      sharedId: attrs.data.data[0]!.attributes.playParams?.globalId,
      owner: owned.data.owner.id,
      public: owned.data.public,
      appleVisibility: visible === undefined ? 'unknown' : visible ? 'public' : 'private',
    }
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
  async function plan(lists: Lists, skip = 0) {
    const session = createReadSession(signal)
    return planPair(
      lists,
      async (side, t) => {
        if (side === 'spotify') return spotifyMatches(token, t, signal, true, new Map(), true)
        const result = await appleCandidates(t, developer, user, session)
        return result.incomplete ? [] : result.tracks
      },
      pairBatchSize,
      skip,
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
    })
    if (!apple && response.status === 429) await pauseSearch(signal, retryDelay(response, 60000))
    if ([401, 403, 429].includes(response.status)) throw new WriteDeclined(response.status)
    if (!response.ok) throw Error('Unconfirmed append')
  }
  return { owners, read, plan, append }
}
