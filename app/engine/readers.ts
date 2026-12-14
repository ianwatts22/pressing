import { parseTracks } from './import'
import type { Track } from './types'

const spotify = 'https://api.spotify.com/v1/'
const apple = 'https://api.music.apple.com/v1/'
type Playlist = { id: string; name: string }
type ReadResult = { tracks: Track[]; skipped: number }
type Progress = (n: number) => void
type RecordData = Record<string, unknown>

function object(value: unknown): RecordData {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordData) : {}
}

function id(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) ? value : ''
}

function playlist(idValue: string) {
  if (!id(idValue)) throw Error('Choose a valid playlist.')
  return idValue
}

function auth(token: string, user?: string) {
  if (!token || user === '') throw Error('Connect your music account first.')
  const headers = { Authorization: 'Bearer ' + token }
  return user ? { ...headers, 'Music-User-Token': user } : headers
}

async function get(url: URL, headers: HeadersInit): Promise<RecordData> {
  const service = url.origin === new URL(spotify).origin ? 'Spotify' : 'Apple Music'
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(30000),
    })
    if (response.status === 429) {
      const body = await response.json().catch(() => null)
      const retry = response.headers.get('Retry-After')
      const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : 2 ** (attempt + 1)
      if (object(object(body).error).reason === 'QUOTA_EXCEEDED' || seconds > 30 || attempt >= 2)
        throw Error(service + ' has temporarily limited requests. Try again later.')
      await new Promise((resolve) => setTimeout(resolve, 1000 * seconds))
      continue
    }
    if (response.status === 401) throw Error('Reconnect ' + service + ' to continue.')
    if (response.status === 403 || response.status === 404)
      throw Error(service + ' could not open this collection. Check access or choose another playlist.')
    if (!response.ok) throw Error(service + ' could not finish reading your music. Try again later.')
    const data = object(await response.json())
    if (data.errors) throw Error(service + ' returned an incomplete result.')
    return data
  }
}

async function* pages(start: string, headers: HeadersInit) {
  const first = new URL(start)
  const isSpotify = start.startsWith(spotify)
  let url = first
  let total: number | undefined
  let count = 0
  const visited = new Set<string>()
  const incomplete = 'The collection changed or a page was incomplete. Run the audit again.'
  for (;;) {
    if (
      url.origin !== first.origin ||
      url.pathname !== first.pathname ||
      url.username ||
      url.password ||
      url.hash ||
      visited.has(url.href) ||
      visited.size >= 5000
    )
      throw Error(incomplete)
    visited.add(url.href)
    const body = await get(url, headers)
    const rows: unknown = isSpotify ? body.items : body.data
    const expected = isSpotify ? body.total : object(body.meta).total
    if (!Array.isArray(rows) || (isSpotify && body.offset !== count)) throw Error(incomplete)
    if (isSpotify || expected != null) {
      if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0)
        throw Error(incomplete)
      if (total !== undefined && total !== expected) throw Error(incomplete)
      total = expected
    }
    count += rows.length
    if (total !== undefined && (count > total || (body.next == null && count !== total)))
      throw Error(incomplete)
    yield rows as unknown[]
    if (body.next == null) return
    if (typeof body.next !== 'string' || !body.next || !rows.length) throw Error(incomplete)
    url = new URL(body.next, url)
    const offset = url.searchParams.get('offset')
    if (offset !== null && /^\d+$/.test(offset) && Number(offset) !== count) throw Error(incomplete)
  }
}

async function playlists(start: string, headers: HeadersInit): Promise<Playlist[]> {
  const result: Playlist[] = []
  for await (const page of pages(start, headers)) {
    for (const row of page) {
      const entry = object(row)
      const name = entry.name ?? object(entry.attributes).name
      const key = id(entry.id)
      if (key && typeof name === 'string' && name.trim()) result.push({ id: key, name })
    }
  }
  return result
}

export function spotifyPlaylists(token: string) {
  return playlists(spotify + 'me/playlists?limit=50', auth(token))
}

export function applePlaylists(developer: string, user: string) {
  return playlists(apple + 'me/library/playlists?limit=100', auth(developer, user))
}

function normalize(song: RecordData) {
  if (!id(song.id)) return
  try {
    return parseTracks(JSON.stringify([song]))[0]
  } catch {
    // Some uploads and unavailable songs lack title or artist credits.
    return
  }
}

export async function spotifyTracks(
  token: string,
  playlistId: string | null,
  progress: Progress,
): Promise<ReadResult> {
  const path = playlistId === null ? 'me/tracks' : 'playlists/' + playlist(playlistId) + '/items'
  const tracks: Track[] = []
  let skipped = 0
  for await (const page of pages(spotify + path + '?limit=50', auth(token))) {
    for (const item of page) {
      const wrapper = object(item)
      const song = object('item' in wrapper ? wrapper.item : wrapper.track)
      const track = song.type === 'track' && !wrapper.is_local && !song.is_local ? normalize(song) : undefined
      if (!track) skipped++
      else tracks.push({ ...track, library: playlistId === null, inPlaylist: playlistId !== null })
    }
    progress(tracks.length + skipped)
  }
  return { tracks, skipped }
}

async function enrichApple(tracks: Track[], developer: string, headers: HeadersInit) {
  const ids = [...new Set(tracks.map((track) => track.id).filter((key) => /^\d+$/.test(key)))]
  if (!ids.length) return
  const storefront = await get(new URL(apple + 'me/storefront'), headers)
  const market = Array.isArray(storefront.data) ? id(object(storefront.data[0]).id) : ''
  if (!/^[a-z]{2}$/.test(market)) throw Error('Apple Music did not return a storefront.')
  const details = new Map<string, Track>()
  for (let start = 0; start < ids.length; start += 100) {
    const batch = ids.slice(start, start + 100)
    const url = new URL(apple + 'catalog/' + market + '/songs')
    url.searchParams.set('ids', batch.join(','))
    url.searchParams.set('include', 'albums')
    const page = await get(url, auth(developer))
    if (!Array.isArray(page.data) || page.next)
      throw Error('Apple Music returned incomplete catalog details.')
    for (const entry of page.data) {
      const song = object(entry)
      const track = song.type === 'songs' ? normalize(song) : undefined
      if (!track || !batch.includes(track.id)) continue
      const albums = object(object(song.relationships).albums).data
      const album = object(object(Array.isArray(albums) ? albums[0] : null).attributes)
      if (typeof album.artistName === 'string') track.albumArtist = album.artistName
      track.compilation ||= album.isCompilation === true
      details.set(track.id, track)
    }
  }
  for (const track of tracks) {
    const info = details.get(track.id)
    if (!info) continue
    track.isrc ||= info.isrc
    track.album ||= info.album
    track.albumArtist ||= info.albumArtist
    track.compilation ||= info.compilation
    track.explicit ??= info.explicit
    track.seconds ??= info.seconds
  }
}

export async function appleTracks(
  developer: string,
  user: string,
  playlistId: string | null,
  progress: Progress,
): Promise<ReadResult> {
  const path = playlistId === null ? 'songs' : 'playlists/' + playlist(playlistId) + '/tracks'
  const headers = auth(developer, user)
  const tracks: Track[] = []
  let skipped = 0
  for await (const page of pages(apple + 'me/library/' + path + '?limit=100', headers)) {
    for (const item of page) {
      const song = object(item)
      const track = song.type === 'library-songs' || song.type === 'songs' ? normalize(song) : undefined
      if (!track) {
        skipped++
        continue
      }
      const params = object(object(song.attributes).playParams)
      const catalogId = id(params.catalogId)
      if (/^\d+$/.test(catalogId)) track.id = catalogId
      track.library = playlistId === null
      track.inPlaylist = playlistId !== null
      tracks.push(track)
    }
    progress(tracks.length + skipped)
  }
  await enrichApple(tracks, developer, headers)
  return { tracks, skipped }
}
