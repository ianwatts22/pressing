import { checkWrite, writeResult, report } from './operations'
import { z } from 'zod'
import { rankReleases } from './releases'
import { parseTracks } from './import'
import { code, words } from './matcher'
import { createReadSession, spotifyTracks, type ReadSession } from './readers'
import type { Track } from './types'

const api = 'https://api.spotify.com/v1/'
const spotifyId = z.string().regex(/^[a-zA-Z0-9]+$/)
const sessions = new WeakMap<AbortSignal, ReadSession>()
const incomplete = 'Spotify could not verify all your playlists. Refresh before continuing.'
const stale =
  'The Spotify playlist or the connected account changed. Check the playlist again before syncing.'

export type SpotifySnapshot = {
  name: string
  id: string | null
  ownerId?: string
  tracks: Track[]
  skipped: number
}

function reads(token: string, signal: AbortSignal) {
  if (!token) throw Error('Connect Spotify first.')
  let session = sessions.get(signal)
  if (!session) {
    session = createReadSession(signal)
    sessions.set(signal, session)
  }
  const provider = session.spotify
  const get = (path: string) => provider.request(new URL(api + path), { Authorization: 'Bearer ' + token })
  return { get, session }
}

const playlistPage = z.object({
  offset: z.int().nonnegative(),
  total: z.int().nonnegative(),
  next: z.string().min(1).nullish(),
  items: z.array(
    z.looseObject({
      id: z.string().trim().min(1),
      name: z.string().trim(),
    }),
  ),
})
const ownedPlaylist = z.object({
  id: spotifyId,
  owner: z.object({ id: z.string() }),
  public: z.literal(false),
  collaborative: z.literal(false),
})

export async function spotifySnapshot(
  token: string,
  signal: AbortSignal,
  name: string,
): Promise<SpotifySnapshot> {
  if (!name.trim() || name.trim() !== name || name.length > 100) throw Error('Enter a playlist name.')
  const { get, session } = reads(token, signal)
  const { id: ownerId } = await get('me')
  if (typeof ownerId !== 'string' || !ownerId.trim()) throw Error('Reconnect Spotify to verify your account.')
  async function directory() {
    let id: string | null = null
    const seen = new Map<string, string>()
    const rows: string[] = []
    let total: number | undefined
    do {
      const parsed = playlistPage.safeParse(await get('me/playlists?limit=50&offset=' + rows.length))
      if (!parsed.success)
        throw Error(incomplete + ' Invalid field ' + parsed.error.issues[0]?.path.join('.') + '.')
      const page = parsed.data
      if ((total !== undefined && total !== page.total) || page.offset !== rows.length)
        throw Error(incomplete + ' Collection changed.')
      total = page.total
      for (const item of page.items) {
        const key = JSON.stringify([
          item.id,
          item.name,
          (item.owner as { id?: string } | null)?.id,
          item.public,
          item.collaborative,
        ])
        rows.push(key)
        if (seen.has(item.id)) {
          if (seen.get(item.id) !== key) throw Error(incomplete + ' Inconsistent repeated entry.')
          continue
        }
        seen.set(item.id, key)
        if (item.name.toLowerCase() !== name.toLowerCase()) continue
        if (id) throw Error('More than one Spotify playlist has that name. Choose a unique name first.')
        const match = ownedPlaylist.safeParse(item)
        if (!match.success || match.data.owner.id !== ownerId) {
          if (!spotifyId.safeParse(item.id).success) throw Error(incomplete + ' Invalid playlist ID.')
          const full = await get('playlists/' + item.id + '?fields=id,name,owner(id),public,collaborative')
          if (
            full.public === true ||
            item.public === true ||
            full.collaborative === true ||
            item.collaborative === true
          ) {
            report('Spotify', 'directory', 'denied')
            if (full.public !== item.public || full.collaborative !== item.collaborative)
              throw Error(
                'Spotify returned conflicting privacy settings. Could not verify a private playlist.',
              )
            if (full.public === true)
              throw Error('Spotify lists this playlist as public. Sync requires a private destination.')
            throw Error(
              'Spotify lists this playlist as collaborative. Sync requires a non-collaborative destination.',
            )
          }
          const verified = ownedPlaylist.extend({ name: z.string().trim() }).safeParse(full)
          if (!verified.success)
            throw Error(
              'Could not confirm a private destination. Check Spotify field ' +
                verified.error.issues[0]?.path.join('.') +
                '.',
            )
          if (verified.data.owner.id !== ownerId)
            throw Error('The Spotify playlist belongs to a different account.')
          if (verified.data.id !== item.id || verified.data.name !== item.name) throw Error(stale)
        }
        id = item.id
      }
      if (
        rows.length > total ||
        (page.next == null) !== (rows.length === total) ||
        (page.next && !page.items.length)
      )
        throw Error(incomplete + ' Read ' + rows.length + ' of ' + total + '.')
    } while (rows.length < total)
    return { id, rows, repeated: rows.length !== seen.size }
  }
  const { id, rows, repeated } = await directory()
  if (repeated && JSON.stringify(rows) !== JSON.stringify((await directory()).rows))
    throw Error(incomplete + ' The playlist order changed between reads.')
  if (!id) return { id, name, ownerId, tracks: [], skipped: 0 }
  return { id, name, ownerId, ...(await spotifyTracks(token, id, () => {}, session)) }
}

const searchResults = z.object({ items: z.array(z.unknown()) })
const searchTrack = z.looseObject({
  type: z.literal('track'),
  id: spotifyId,
  is_local: z.literal(false).optional(),
  name: z.string().trim().min(1),
  artists: z.array(z.object({ name: z.string().trim().min(1) })).min(1),
  album: z.looseObject({ album_type: z.string().optional() }).optional(),
})

export async function spotifyMatches(token: string, source: Track, signal: AbortSignal): Promise<Track[]> {
  const { get } = reads(token, signal)
  const candidates = new Map<string, Track>()
  const isrc = code(source)
  async function search(q: string) {
    const params = new URLSearchParams({ q, type: 'track', limit: '10' })
    const result = await get('search?' + params)
    const tracks = searchResults.safeParse(result.tracks)
    if (!tracks.success) throw Error('Spotify returned incomplete search results.')
    for (const raw of tracks.data.items) {
      const parsed = searchTrack.safeParse(raw)
      if (!parsed.success || candidates.has(parsed.data.id)) continue
      const [track] = parseTracks(JSON.stringify([parsed.data]))
      if (
        !track ||
        (!track.available && !(source.explicit === null && track.explicit === true && code(track) === isrc))
      )
        continue
      const format = parsed.data.album?.album_type
      if (format === 'album' || format === 'single') track.isSingle = format === 'single'
      candidates.set(track.id, track)
    }
  }
  if (isrc) await search('isrc:' + isrc)
  const title = words(source.title).slice(0, 150)
  const artist = words(source.artist.split(/;|\s+(?:feat(?:uring)?|ft)\.?\s+/i)[0]!).slice(0, 80)
  const exact = rankReleases(
    source,
    [...candidates.values()],
    { library: new Set(), playlist: new Set() },
    true,
  ).some((r) => r.canChoose && r.tier === 0 && r.recording)
  // A supplemental title search cannot resolve a missing Apple rating.
  if (source.explicit !== null && !exact && title && artist)
    await search('track:' + title + ' artist:' + artist)
  return [...candidates.values()]
}

// POSTs cannot be safely retried. A timeout may leave an already-committed change.
async function post(
  token: string,
  path: string,
  body: object,
  signal: AbortSignal,
  marker: string,
  pending: string,
) {
  signal.throwIfAborted()
  const uncertain = 'Spotify could not confirm the write. Refresh the playlist before trying again.'
  checkWrite('Spotify')
  localStorage.setItem(marker, pending)
  const response = await fetch(api + path, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
  }).catch(() => {
    throw Error(uncertain)
  })
  writeResult('Spotify', response)
  if ([401, 403, 429].includes(response.status)) localStorage.removeItem(marker)
  if (response.status === 401 || response.status === 403)
    throw Error(
      'Reconnect Spotify and allow private playlist changes. Refresh the playlist before continuing.',
    )
  if (response.status === 429)
    throw Error('Spotify limited writes. Wait and refresh the playlist before trying again.')
  if (!response.ok) throw Error(uncertain)
  return response
}

function checkAdditions(before: Track[], add: Track[]) {
  const ids = new Set(before.map((t) => t.id))
  const codes = new Set(before.map(code).filter(Boolean))
  for (const track of add) {
    const isrc = code(track)
    if (!spotifyId.safeParse(track.id).success || !track.available)
      throw Error('An unavailable Spotify track cannot be added.')
    if (ids.has(track.id) || codes.has(isrc))
      throw Error('Duplicate recording detected. Refresh the playlist.')
    ids.add(track.id)
    if (isrc) codes.add(isrc)
  }
}

export async function appendPlaylistSync(
  token: string,
  expected: SpotifySnapshot,
  add: Track[],
  signal: AbortSignal,
): Promise<string> {
  if (expected.skipped || (!expected.id && expected.tracks.length)) throw Error(stale)
  if (!expected.id && !add.length) throw Error('No confirmed tracks to add.')
  checkAdditions(expected.tracks, add)
  let id = expected.id
  let owner = expected.ownerId
  const ids = expected.tracks.map((track) => track.id)
  const additions = add.map((track) => track.id)

  if (!navigator.locks) throw Error('Use a browser with Web Locks to prevent simultaneous playlist syncs.')

  async function verify() {
    const current = await spotifySnapshot(token, signal, expected.name)
    owner ??= current.ownerId
    if (
      current.ownerId !== owner ||
      current.id !== id ||
      current.skipped ||
      current.tracks.length !== ids.length ||
      current.tracks.some((track, i) => track.id !== ids[i])
    )
      throw Error(stale)
  }

  return navigator.locks.request('pass-the-set:spotify:append', { signal }, async () => {
    await verify()
    const marker = 'pts.pending.' + (await digest([owner, expected.name.toLowerCase()]))
    const pending = localStorage.getItem(marker)
    if (pending) {
      if (!id || (pending !== 'creating' && pending !== (await digest([id, ...ids]))))
        throw Error('An earlier write is unconfirmed. Check Spotify before continuing.')
      localStorage.removeItem(marker)
    }
    try {
      if (!id) {
        const created = await post(
          token,
          'me/playlists',
          { name: expected.name, public: false, collaborative: false },
          signal,
          marker,
          'creating',
        )
        const result = z.object({ id: spotifyId }).safeParse(await created.json().catch(() => null))
        if (!result.success)
          throw Error('Could not confirm playlist creation. Refresh Spotify before continuing.')
        id = result.data.id
        await verify()
        localStorage.removeItem(marker)
      }
      for (let i = 0; i < additions.length; i += 100) {
        const batch = additions.slice(i, i + 100)
        await post(
          token,
          'playlists/' + id + '/items',
          { uris: batch.map((entry) => 'spotify:track:' + entry) },
          signal,
          marker,
          await digest([id, ...ids, ...batch]),
        )
        ids.push(...batch)
        await verify()
        localStorage.removeItem(marker)
      }
      return id
    } catch (error) {
      if (localStorage.getItem(marker)) report('Spotify', 'verify', 'unconfirmed')
      throw error
    }
  })
}

async function digest(value: unknown) {
  const data = new TextEncoder().encode(JSON.stringify(value))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
}
