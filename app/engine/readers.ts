import { searchTitle } from './compilationSearch'
import { beforeSearch, pauseSearch } from './searchGate'
import { cooldown, phaseOf, report, retryDelay } from './operations'
import { beginRequest, quotaExceeded, type Provider } from './syncDiagnostics'
import { editionRank } from './editions'
import { discSlot, parseTracks, releaseSlot } from './import'
import { albumCredit, code, eligibleForSuggestion, words } from './matcher'
import type { Track } from './types'

const spotify = 'https://api.spotify.com/v1/'
const apple = 'https://api.music.apple.com/v1/'
export type AppleSlot = { id: string; ref: string; track?: Track }
export type AppleInventory = { rows: Map<string, AppleSlot[]>; writable: Set<string>; only?: Set<string> }
export type Playlist = {
  id: string
  name: string
  sharedId?: string
  shareUrl?: string
  artwork?: string
  count?: number
}
type ReadResult = {
  skipReason?: string
  tracks: Track[]
  skipped: number
  degradedCatalog?: number
  skippedPositions?: number[]
}
type Progress = (n: number, total?: number, phase?: 'tracks' | 'catalog') => void
type RecordData = Record<string, unknown>

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

class TemporaryFailure extends Error {}
export class AppleReadLimited extends Error {
  constructor(readonly retryAfterMs: number) {
    super('Apple Music has temporarily limited requests. Try again later.')
  }
}

function provider(name: Provider, parallel: number, signal?: AbortSignal) {
  let free = parallel
  let blockedUntil = 0
  let exhausted = false
  let succeeded = false
  const queue: (() => void)[] = []
  async function request(url: URL, headers: HeadersInit) {
    signal?.throwIfAborted()
    const phase = phaseOf(url)
    const endpoint = url.pathname.endsWith('/search')
      ? 'search'
      : phase === 'authorize'
        ? 'profile'
        : phase === 'playlist'
          ? 'playlist'
          : 'catalog'
    if (free) free--
    else await new Promise<void>((resolve) => queue.push(resolve))
    try {
      let retriedAuth = false
      const failure = name + ' is temporarily unavailable. Try again later.'
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted()
        while (!exhausted) {
          const remaining = Math.max(blockedUntil - Date.now(), cooldown(name))
          if (remaining <= 0) break
          if (remaining > 30000) throw new TemporaryFailure(failure)
          await wait(remaining, signal)
          signal?.throwIfAborted()
        }
        if (exhausted && name === 'Apple Music')
          throw new AppleReadLimited(Math.max(1000, blockedUntil - Date.now()))
        if (exhausted) throw Error(name + ' has temporarily limited requests. Try again later.')
        if (signal && name === 'Spotify' && endpoint === 'search') await beforeSearch(signal)
        const timeout = AbortSignal.timeout(30000)
        const backoff = 500 * 2 ** attempt
        const incident = beginRequest(signal, name, endpoint)
        let response: Response
        try {
          response = await fetch(url, {
            method: 'GET',
            headers,
            redirect: 'error',
            cache: 'no-store',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          })
          if (response.status === 401 && name === 'Apple Music' && succeeded && !retriedAuth && attempt < 2) {
            incident?.(response, 'denied', backoff, true)
            report(name, phase, 'denied', backoff, true)
            retriedAuth = true
            await wait(backoff, signal)
            continue
          }
          if (response.status >= 500) {
            const ms = retryDelay(response, backoff)
            const retry = attempt < 2 && ms <= 30000
            incident?.(response, 'server', ms, retry)
            report(name, phase, 'server', ms, retry)
            blockedUntil = Math.max(blockedUntil, Date.now() + ms)
            if (!retry) throw new TemporaryFailure(failure)
            continue
          }
          if (response.status !== 429) {
            if (!response.ok) {
              const reason = response.status === 401 || response.status === 403 ? 'denied' : 'invalid'
              incident?.(response, reason)
              report(name, phase, reason)
            }
            const data = await readResponse(response, name)
            if (attempt) report(name, phase, 'recovered')
            succeeded = true
            return data
          }
        } catch (error) {
          signal?.throwIfAborted()
          if (!(
            error instanceof TypeError ||
            timeout.aborted ||
            (error instanceof Error && /failed to fetch|networkerror/i.test(error.message))
          ))
            throw error
          const delay = attempt < 2 ? backoff : 0
          incident?.(null, 'network', delay, attempt < 2)
          report(name, phase, 'network', delay, attempt < 2)
          if (attempt >= 2) throw new TemporaryFailure(failure)
          await wait(backoff, signal)
          continue
        }
        const quota = await quotaExceeded(response)
        const ms = retryDelay(response, 1000 * 2 ** (attempt + 1))
        blockedUntil = Math.max(blockedUntil, Date.now() + ms)
        exhausted = exhausted || quota || ms > 30000 || attempt >= 2
        const delay = quota ? Math.max(ms, 60000) : ms
        blockedUntil = Math.max(blockedUntil, Date.now() + delay)
        cooldown(name, delay)
        incident?.(response, quota ? 'quota' : 'rate_limit', delay, !exhausted)
        report(name, phase, quota ? 'quota' : 'rate_limit', delay, !exhausted)
        if (signal && name === 'Spotify' && delay > 0) await pauseSearch(signal, delay)
      }
    } finally {
      const next = queue.shift()
      if (next) next()
      else free++
    }
  }
  return {
    parallel,
    request,
    // The provider has asked this session to pause, or has answered with a server error.
    get slowed() {
      return blockedUntil > 0
    },
  }
}

// One account pair per audit. Discard the session after each run.
export function createReadSession(signal?: AbortSignal, inventory?: AppleInventory) {
  return {
    inventory,
    spotify: provider('Spotify', 3, signal),
    apple: provider('Apple Music', 4, signal),
    storefront: undefined as Promise<string> | undefined,
    catalog: new Map<string, Promise<Track | undefined>>(),
    failedCatalogIds: new Set<string>(),
  }
}

export type ReadSession = ReturnType<typeof createReadSession>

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

async function readResponse(response: Response, service: string): Promise<RecordData> {
  if (response.status === 401) throw Error('Reconnect ' + service + ' to continue.')
  if (response.status === 403 || response.status === 404)
    throw Error(service + ' could not open this collection. Check access or choose another playlist.')
  if (!response.ok) throw Error(service + ' could not finish reading your music. Try again later.')
  const data = object(await response.json())
  if (data.errors) throw Error(service + ' returned an incomplete result.')
  return data
}

async function* pages(start: string, headers: HeadersInit, session: ReadSession) {
  const first = new URL(start)
  const isSpotify = start.startsWith(spotify)
  const service = isSpotify ? session.spotify : session.apple
  const limit = Number(first.searchParams.get('limit'))
  let urls = [first]
  let total: number | undefined
  let count = 0
  const visited = new Set<string>()
  const incomplete = 'The collection changed or a page was incomplete. Run the audit again.'
  function validate(url: URL) {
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
  }
  while (urls.length) {
    const batch = urls
    urls = []
    for (const url of batch) {
      validate(url)
      visited.add(url.href)
    }
    const responses = await Promise.all(batch.map((url) => service.request(url, headers)))
    for (const [i, body] of responses.entries()) {
      const url = batch[i]!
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
      if (total !== undefined && (count > total || (body.next == null) !== (count === total)))
        throw Error(incomplete)
      yield { rows: rows as unknown[], total }
      if (body.next == null) {
        if (i !== batch.length - 1) throw Error(incomplete)
        return
      }
      if (typeof body.next !== 'string' || !body.next || !rows.length) throw Error(incomplete)
      const next = new URL(body.next, url)
      const params = next.searchParams
      const offset = params.get('offset')
      const numeric = offset !== null && /^\d+$/.test(offset)
      if (numeric && Number(offset) !== count) throw Error(incomplete)
      const plain =
        numeric &&
        params.getAll('offset').length === 1 &&
        [...params.keys()].every((k) => k === 'offset' || k === 'limit')
      // Apple often omits the requested page size from its next link, reverting to 25.
      if (!isSpotify && limit > 0 && plain && !params.has('limit')) params.set('limit', String(limit))
      const predicted = batch[i + 1]
      if (predicted) {
        if (next.href !== predicted.href) throw Error(incomplete)
        continue
      }
      urls.push(next)
      if (plain && total !== undefined && rows.length === limit && Number(params.get('limit')) === limit) {
        for (let n = count + limit; n < total && urls.length < service.parallel; n += limit) {
          const ahead = new URL(next)
          ahead.searchParams.set('offset', String(n))
          urls.push(ahead)
        }
      }
    }
  }
}

type PlaylistAccess = { owner: string; visibility: 'public' | 'private' | 'both' }
async function playlists(
  start: string,
  headers: HeadersInit,
  session: ReadSession,
  strict = false,
  editable?: PlaylistAccess | true,
): Promise<Playlist[]> {
  const result: Playlist[] = []
  for await (const { rows: page } of pages(start, headers, session)) {
    for (const row of page) {
      const entry = object(row)
      if (
        typeof editable === 'object' &&
        (object(entry.owner).id !== editable.owner ||
          entry.collaborative === true ||
          typeof entry.public !== 'boolean' ||
          (editable.visibility !== 'both' && entry.public !== (editable.visibility === 'public')))
      )
        continue
      if (
        editable === true &&
        (object(entry.attributes).canEdit === false || object(entry.attributes).isCollaborative === true)
      )
        continue
      const name = entry.name ?? object(entry.attributes).name
      const key = id(entry.id)
      if (key && typeof name === 'string' && name.trim()) {
        const url = object(object(entry.attributes).artwork).url
        const count =
          object(entry.items).total ??
          object(entry.tracks).total ??
          object(object(object(entry.relationships).tracks).meta).total
        const item: Playlist = { id: key, name }
        const attrs = object(entry.attributes)
        if (
          session.inventory &&
          start.startsWith(apple) &&
          entry.type === 'library-playlists' &&
          attrs.canEdit === true &&
          attrs.isPublic === false &&
          attrs.isCollaborative !== true
        )
          session.inventory.writable.add(key)
        const sharedId = id(object(object(entry.attributes).playParams).globalId)
        if (sharedId) item.sharedId = sharedId
        if (typeof editable === 'object' && entry.public === true && /^[a-zA-Z0-9]{22}$/.test(key))
          item.shareUrl = 'https://open.spotify.com/playlist/' + key
        if (
          editable === true &&
          object(entry.attributes).isPublic === true &&
          /^pl\.[a-zA-Z0-9_-]+$/.test(sharedId)
        )
          item.shareUrl = 'https://music.apple.com/playlist/' + sharedId
        if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) item.count = count
        if (strict && typeof url === 'string') item.artwork = url
        result.push(item)
      } else if (strict) throw Error('Could not verify every playlist in this account.')
    }
  }
  return result
}

export function spotifyPlaylists(token: string, session = createReadSession(), access?: PlaylistAccess) {
  return playlists(spotify + 'me/playlists?limit=50', auth(token), session, true, access)
}

export function applePlaylists(
  developer: string,
  user: string,
  session = createReadSession(),
  strict = false,
  editable?: true,
) {
  return playlists(apple + 'me/library/playlists?limit=100', auth(developer, user), session, strict, editable)
}

export function playlistDescription(value: unknown) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return /^(null|undefined)$/i.test(text) ? '' : text
}

export async function appleDetails(
  developer: string,
  user: string,
  playlistId: string,
  name: string,
  session: ReadSession,
) {
  const data = await session.apple.request(
    new URL(apple + 'me/library/playlists/' + playlist(playlistId)),
    auth(developer, user),
  )
  const row = object(Array.isArray(data.data) && data.data.length === 1 ? data.data[0] : null)
  const attrs = object(row.attributes)
  if (row.id !== playlistId || attrs.name !== name) throw Error('Apple playlist changed. Preview again.')
  const text = typeof attrs.description === 'string' ? attrs.description : object(attrs.description).standard
  const url = object(attrs.artwork).url
  return {
    sharedId: id(object(attrs.playParams).globalId),
    description: playlistDescription(text) || undefined,
    artwork: typeof url === 'string' && url ? url : undefined,
  }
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

function spotifyEntry(song: RecordData, wrapper: RecordData): Track | string {
  if (wrapper.is_local || song.is_local) return 'local file'
  if (!Object.keys(song).length) return 'unavailable item'
  const uriId =
    typeof song.uri === 'string' ? /^spotify:track:([A-Za-z0-9]{22})$/.exec(song.uri)?.[1] : undefined
  if (song.type !== 'track' && !(song.type == null && uriId && song.id === uriId))
    return 'unsupported media type'
  if (!id(song.id)) return 'missing track ID'
  if (!song.name) return 'missing title'
  if (!Array.isArray(song.artists) || !song.artists.some((artist) => object(artist).name))
    return 'missing artists'
  // Playlist track objects can carry a boolean track flag. Only pass actual track fields to the importer.
  const { name, artists, album, explicit, external_ids, duration_ms, is_playable, restrictions } = song
  const track = normalize({
    id: song.id,
    type: 'track',
    name,
    artists,
    album,
    explicit,
    external_ids,
    duration_ms,
    is_playable,
    restrictions,
  })
  if (!track) return 'invalid track fields'
  const slot = releaseSlot(object(album).release_date, song.disc_number, song.track_number)
  if (slot) track.releaseSlot = slot
  return track
}

export async function spotifyTracks(
  token: string,
  playlistId: string | null,
  progress: Progress,
  session = createReadSession(),
): Promise<ReadResult> {
  const path = playlistId === null ? 'me/tracks' : 'playlists/' + playlist(playlistId) + '/items'
  const tracks: Track[] = []
  let skipped = 0
  let skipReason: string | undefined
  for await (const { rows: page, total } of pages(spotify + path + '?limit=50', auth(token), session)) {
    for (const item of page) {
      const wrapper = object(item)
      const song = object('item' in wrapper ? wrapper.item : wrapper.track)
      const parsed = spotifyEntry(song, wrapper)
      if (typeof parsed === 'string') {
        skipped++
        skipReason ??= parsed
      } else
        tracks.push({
          ...parsed,
          library: playlistId === null,
          inPlaylist: playlistId !== null,
        })
    }
    progress(tracks.length + skipped, total, 'tracks')
  }
  return { tracks, skipped, skipReason }
}

export async function getMarket(headers: HeadersInit, session: ReadSession) {
  const storefront = await session.apple.request(new URL(apple + 'me/storefront'), headers)
  const market = Array.isArray(storefront.data) ? id(object(storefront.data[0]).id) : ''
  if (!/^[a-z]{2}$/.test(market)) throw Error('Apple Music did not return a storefront.')
  return market
}

// Keep artwork out of exported tracks and shared sync payloads.
const artwork = new WeakMap<Track, string>()
export function catalogArt(track: Track | undefined) {
  return track && artwork.get(track)
}
export function thumbnail(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 1024 || !/^https:\/\/[a-zA-Z0-9.-]+\.mzstatic\.com\//.test(raw))
    return
  const url = raw
    .replaceAll('{w}', '160')
    .replaceAll('{h}', '160')
    .replaceAll('{f}', 'jpg')
    .replaceAll('{c}', 'bb')
  if (/[{}]/.test(url)) return
  return url
}
function catalogTrack(entry: unknown) {
  const song = object(entry)
  const track = song.type === 'songs' ? normalize(song) : undefined
  if (!track || !/^\d+$/.test(track.id)) return
  const albums = object(object(song.relationships).albums).data
  const album = object(object(Array.isArray(albums) ? albums[0] : null).attributes)
  if (typeof album.upc === 'string' && /^\d{8,14}$/.test(album.upc)) track.barcode = album.upc
  if (typeof album.artistName === 'string') track.albumArtist = album.artistName
  if (typeof album.isSingle === 'boolean') track.isSingle = album.isSingle
  const attrs = object(song.attributes)
  const art = thumbnail(object(attrs.artwork).url) ?? thumbnail(object(album.artwork).url)
  if (art) artwork.set(track, art)
  if (track.barcode) track.barcodeSlot = discSlot(attrs.discNumber, attrs.trackNumber)
  const slot = releaseSlot(album.releaseDate, attrs.discNumber, attrs.trackNumber)
  if (slot) track.releaseSlot = slot
  track.compilation ||= album.isCompilation === true
  return track
}

export async function catalogBatch(batch: string[], market: string, developer: string, session: ReadSession) {
  const details = new Map<string, Track>()
  const url = new URL(apple + 'catalog/' + market + '/songs')
  url.searchParams.set('ids', batch.join(','))
  url.searchParams.set('include', 'albums')
  const page = await session.apple.request(url, auth(developer)).catch((error) => {
    if (!(error instanceof TemporaryFailure)) throw error
    for (const key of batch) session.failedCatalogIds.add(key)
    return null
  })
  if (!page) return details
  if (!Array.isArray(page.data) || page.next) throw Error('Apple Music returned incomplete catalog details.')
  for (const entry of page.data) {
    const track = catalogTrack(entry)
    if (track && batch.includes(track.id)) details.set(track.id, track)
  }
  return details
}

async function enrichApple(
  tracks: Track[],
  developer: string,
  headers: HeadersInit,
  session: ReadSession,
  progress: Progress,
) {
  const ids = [...new Set(tracks.map((track) => track.id).filter((key) => /^\d+$/.test(key)))]
  if (!ids.length) return 0
  progress(0, ids.length, 'catalog')
  session.storefront ??= getMarket(headers, session)
  const market = await session.storefront
  const details = new Map<string, Track>()
  const width = session.apple.parallel * 100
  for (let start = 0; start < ids.length; start += width) {
    const window = ids.slice(start, start + width)
    const missing = window.filter((key) => !session.catalog.has(key))
    for (let i = 0; i < missing.length; i += 100) {
      const batch = missing.slice(i, i + 100)
      const result = catalogBatch(batch, market, developer, session)
      for (const key of batch)
        session.catalog.set(
          key,
          result.then((map) => map.get(key)),
        )
    }
    const songs = await Promise.all(window.map((key) => session.catalog.get(key)))
    for (const song of songs) if (song) details.set(song.id, song)
    progress(start + window.length, ids.length, 'catalog')
  }
  for (const track of tracks) {
    if (session.failedCatalogIds.has(track.id)) track.isrc = ''
    const info = details.get(track.id)
    if (!info) continue
    track.isrc ||= info.isrc
    track.isSingle ??= info.isSingle
    if (info.barcode) {
      track.barcode = info.barcode
      track.barcodeSlot = info.barcodeSlot
    }
    if (info.releaseSlot) track.releaseSlot = info.releaseSlot
    track.album ||= info.album
    track.albumArtist ||= info.albumArtist
    track.compilation ||= info.compilation
    track.explicit ??= info.explicit
    track.seconds ??= info.seconds
  }
  return ids.filter((key) => session.failedCatalogIds.has(key)).length
}

export async function appleCandidates(
  source: Track,
  developer: string,
  user: string,
  session: ReadSession,
  preferEditions = false,
  related?: () => Promise<string[]>,
  savedIds?: ReadonlySet<string>,
  pairLookup = false,
): Promise<{ market: string; tracks: Track[]; incomplete: boolean }> {
  const headers = auth(developer, user)
  session.storefront ??= getMarket(headers, session).catch((error) => {
    session.storefront = undefined
    throw error
  })
  const market = await session.storefront
  const base = apple + 'catalog/' + market
  const catalog = auth(developer)
  const tracks = new Map<string, Track>()
  let incomplete = false

  // Keep claims for conflict detection only. Never assemble a candidate from different responses.
  const claims = new Map<string, Map<string, string | boolean>>()
  const name = (raw: string) => words(raw) || raw.trim()
  function verify(track: Track, authoritative = false) {
    const seen = claims.get(track.id) ?? new Map<string, string | boolean>()
    claims.set(track.id, seen)
    const artist = albumCredit(track)
    const fields = {
      isrc: code(track),
      explicit: track.explicit,
      title: name(track.title),
      artist: name(track.artist),
      album: name(track.album),
      albumArtist: artist || track.albumArtist.trim(),
      compilation: artist ? track.compilation : null,
    }
    for (const [key, value] of Object.entries(fields)) {
      if (value === null || value === '') {
        if (authoritative && seen.has(key)) incomplete = true
        continue
      }
      if (seen.has(key) && seen.get(key) !== value) incomplete = true
      seen.set(key, value)
    }
  }

  function collect(data: unknown, expectedCode?: string) {
    if (!Array.isArray(data)) throw Error('Apple Music returned incomplete catalog results.')
    for (const entry of data) {
      const track = catalogTrack(entry)
      if (!track || (expectedCode && code(track) !== expectedCode)) {
        incomplete = true
        continue
      }
      verify(track)
      if (!tracks.has(track.id)) tracks.set(track.id, track)
    }
  }

  const isrc = code(source)
  async function collectCode(key: string) {
    const url = new URL(base + '/songs')
    url.searchParams.set('filter[isrc]', key)
    url.searchParams.set('include', 'albums')
    try {
      for await (const { rows } of pages(url.href, catalog, session)) collect(rows, key)
    } catch (e) {
      if (!tracks.size || (e instanceof Error && e.name === 'AbortError')) throw e
      incomplete = true
    }
  }
  if (isrc) await collectCode(isrc)
  const additional = related && isrc && !incomplete && tracks.size ? related() : Promise.resolve([])

  const artist = source.artist.split(/;|\s+(?:feat(?:uring)?|ft)\.?\s+/i)[0]!.trim()
  const credit = albumCredit(source) || words(artist)
  const hasOriginal = [...tracks.values()].some(
    (t) =>
      words(t.album) === words(source.album) && albumCredit(t) === credit && eligibleForSuggestion(source, t),
  )
  async function supplement() {
    if (
      !hasOriginal ||
      (preferEditions &&
        (source.explicit === false ||
          ![...tracks.values()].some((t) => editionRank(t) === 0 && eligibleForSuggestion(source, t))))
    ) {
      // Search is a supplemental shortlist. Its next page is not a failed recording-code lookup.
      const url = new URL(base + '/search')
      url.searchParams.set('term', artist + ' ' + source.title)
      url.searchParams.set('types', 'songs')
      url.searchParams.set('limit', '25')
      try {
        const page = await session.apple.request(url, catalog)
        if (!page.results || typeof page.results !== 'object' || Array.isArray(page.results))
          throw Error('Apple Music returned incomplete search results.')
        const songs = object(page.results).songs
        if (songs !== undefined) collect(object(songs).data)
      } catch (e) {
        if (!tracks.size || (e instanceof Error && e.name === 'AbortError')) throw e
        incomplete = true
      }
    }
  }
  const [aliases] = await Promise.all([additional, supplement()])
  for (const alias of aliases) await collectCode(alias)

  // An ID lookup is authoritative for the entire catalog row. Never combine
  // the search result's old rating or ISRC with a different release's credits.
  const pending = new Set(
    [...tracks.values()].filter((t) => !albumCredit(t) || !t.album.trim()).map((t) => t.id),
  )
  // Search can omit a saved release. Recheck its catalog ID before considering it.
  for (const id of savedIds ?? []) {
    if (!isrc || !/^\d+$/.test(id)) continue
    const current = tracks.get(id)
    if (!current || !code(current)) pending.add(id)
    else if (code(current) !== isrc) incomplete = true
  }
  const missing = [...pending]
  for (let start = 0; start < missing.length; start += 100) {
    const batch = missing.slice(start, start + 100)
    const details = await catalogBatch(batch, market, developer, session)
    for (const id of batch) {
      const fresh = details.get(id)
      if (
        !fresh ||
        (!albumCredit(fresh) &&
          (!pairLookup || fresh.explicit === null || !fresh.seconds || !isrc || code(fresh) !== isrc)) ||
        !fresh.album.trim() ||
        (savedIds?.has(id) && code(fresh) !== isrc)
      ) {
        incomplete = true
        continue
      }
      verify(fresh, true)
      tracks.set(id, fresh)
      session.failedCatalogIds.delete(id)
    }
  }
  return { market, tracks: [...tracks.values()], incomplete }
}

async function appleRows(
  developer: string,
  user: string,
  playlistId: string | null,
  progress: Progress,
  session: ReadSession,
): Promise<ReadResult> {
  const path = playlistId === null ? 'songs' : 'playlists/' + playlist(playlistId) + '/tracks'
  const headers = auth(developer, user)
  const slots: AppleSlot[] = []
  session.inventory?.rows.set(playlistId ?? '', slots)
  const tracks: Track[] = []
  const skippedPositions: number[] = []
  let skipped = 0
  for await (const { rows: page, total } of pages(
    apple + 'me/library/' + path + '?limit=100',
    headers,
    session,
  )) {
    for (const item of page) {
      const song = object(item)
      const params = object(object(song.attributes).playParams)
      const catalogId = id(params.catalogId)
      const ref = song.type === 'library-songs' ? id(song.id) : ''
      const key = song.type === 'songs' ? id(song.id) : catalogId
      const slot: AppleSlot = { ref, id: /^\d+$/.test(key) ? key : '' }
      if (session.inventory) {
        if (song.type === 'music-videos' || song.type === 'library-music-videos') {
          slot.ref = id(song.id) ? 'video:' + id(song.id) : ''
          slot.id = ''
        }
        slots.push(slot)
        const only = session.inventory.only
        if (only && !only.has(slot.id) && !only.has(slot.ref)) continue
      }
      const track = song.type === 'library-songs' || song.type === 'songs' ? normalize(song) : undefined
      if (!track) {
        skippedPositions.push(tracks.length + skipped + 1)
        skipped++
        continue
      }
      slot.track = track
      if (song.type === 'library-songs') track.libraryId = track.id
      if (/^\d+$/.test(catalogId)) track.id = catalogId
      track.library = playlistId === null
      track.inPlaylist = playlistId !== null
      tracks.push(track)
    }
    progress(tracks.length + skipped, total, 'tracks')
  }
  return { tracks, skipped, skippedPositions }
}

export async function appleTracks(
  developer: string,
  user: string,
  playlistId: string | null,
  progress: Progress,
  session = createReadSession(),
): Promise<ReadResult> {
  const result = await appleRows(developer, user, playlistId, progress, session)
  const degradedCatalog = await enrichApple(
    result.tracks,
    developer,
    auth(developer, user),
    session,
    progress,
  )
  return { ...result, degradedCatalog }
}

// Fill the session's Apple request slots with whole playlists. Results keep the order given.
export async function readEach<P, T>(
  playlists: P[],
  session: ReadSession,
  read: (playlist: P) => Promise<T>,
) {
  const results: T[] = []
  let next = 0
  async function reader(_: unknown, n: number) {
    // Once Apple asks for a pause, finish with two readers. More would only collect more refusals.
    while (next < playlists.length && (n < 2 || !session.apple.slowed)) {
      const i = next++
      try {
        results[i] = await read(playlists[i]!)
      } catch (e) {
        next = playlists.length
        throw e
      }
    }
  }
  await Promise.all(Array.from({ length: session.apple.parallel }, reader))
  return results
}

// Most playlists hold only a few songs the library read didn't already look up. Collect them
// across playlists so they fill whole catalog requests.
export async function applePlaylistTracks(
  ids: string[],
  developer: string,
  user: string,
  session: ReadSession,
): Promise<ReadResult[]> {
  const headers = auth(developer, user)
  const lists = await readEach(ids, session, (id) => appleRows(developer, user, id, () => {}, session))
  await enrichApple(
    lists.flatMap((list) => list.tracks),
    developer,
    headers,
    session,
    () => {},
  )
  // Every ID is now in the session, so this only counts each playlist's failed lookups.
  for (const list of lists)
    list.degradedCatalog = await enrichApple(list.tracks, developer, headers, session, () => {})
  return lists
}

// A shared playlist only needs a developer token. Never send the listener's token off device.
export async function sharedTracks(developer: string, market: string, sharedId: string, signal: AbortSignal) {
  if (!/^[a-z]{2}$/.test(market) || !/^pl\.[\w-]+$/.test(sharedId)) throw Error('Invalid Apple playlist')
  const session = createReadSession(signal)
  session.storefront = Promise.resolve(market)
  const tracks: Track[] = []
  const path = apple + 'catalog/' + market + '/playlists/' + sharedId + '/tracks?limit=100'
  for await (const { rows } of pages(path, auth(developer), session)) {
    for (const row of rows) {
      const track = catalogTrack(row)
      if (!track || tracks.length >= 5000) throw Error('Unsupported Apple playlist entry')
      tracks.push(track)
    }
  }
  return tracks
}

export async function enrichSharedTracks(
  tracks: Track[],
  developer: string,
  market: string,
  signal: AbortSignal,
) {
  const session = createReadSession(signal)
  session.storefront = Promise.resolve(market)
  const missing = await enrichApple(tracks, developer, auth(developer), session, () => {})
  if (missing) throw Error('Missing Apple metadata')
}

// Batch recording lookups for a read-only review. Only keep complete album credits.
export async function appleReleases(keys: string[], developer: string, session: ReadSession) {
  if (!keys.length) return []
  const market = await session.storefront
  if (!market) throw Error('Read the Apple library before looking up artist releases.')
  const tracks: Track[] = []
  for (let i = 0; i < keys.length; i += 20) {
    const batch = keys.slice(i, i + 20)
    const url = new URL(apple + 'catalog/' + market + '/songs')
    url.searchParams.set('filter[isrc]', batch.join(','))
    url.searchParams.set('include', 'albums')
    for await (const { rows } of pages(url.href, auth(developer), session)) {
      for (const row of rows) {
        const t = catalogTrack(row)
        if (t && batch.includes(code(t)) && albumCredit(t)) tracks.push(t)
      }
    }
  }
  return tracks
}

// Search results omit album credits. Re-fetch shortlisted IDs with their album relationship.
export async function searchAppleReleases(
  sources: Track[],
  developer: string,
  session: ReadSession,
  deadline: number,
  signal: AbortSignal,
) {
  if (!sources.length) return { tracks: [] as Track[], checked: 0, terms: 0, incomplete: false }
  const market = await session.storefront
  if (!market) throw Error('Missing Apple storefront')
  const terms = new Map<string, Track[]>()
  for (const t of sources) {
    const term = (t.artist + ' ' + t.title).trim().slice(0, 220)
    const group = terms.get(term) ?? []
    group.push(t)
    terms.set(term, group)
  }
  const queue = [...terms].slice(0, 450)
  const ids = new Set<string>()
  let checked = 0
  let stopped = false
  const searchUntil = deadline - Math.min(30000, Math.max(0, deadline - Date.now()) / 4)
  async function worker() {
    while (!stopped && queue.length && Date.now() < searchUntil) {
      const [term, group] = queue.shift()!
      const url = new URL(apple + 'catalog/' + market + '/search')
      url.searchParams.set('term', term)
      url.searchParams.set('types', 'songs')
      url.searchParams.set('limit', '25')
      try {
        const page = await session.apple.request(url, auth(developer))
        if (!page.results || typeof page.results !== 'object' || Array.isArray(page.results))
          throw Error('Missing results')
        const songs = object(page.results).songs
        const data = songs === undefined ? [] : object(songs).data
        if (!Array.isArray(data)) throw Error('Incomplete song search')
        for (const item of data) {
          const t = catalogTrack(item)
          if (
            t &&
            group.some(
              (s) =>
                s.seconds &&
                t.seconds &&
                Math.abs(s.seconds - t.seconds) <= 3 &&
                (code(t) === code(s) || words(searchTitle(t.title)) === words(searchTitle(s.title))),
            )
          )
            ids.add(t.id)
        }
        checked++
      } catch {
        signal.throwIfAborted()
        stopped = true
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, session.apple.parallel) }, worker))
  const pending = [...ids].sort()
  const tracks: Track[] = []
  for (let i = 0; i < pending.length && Date.now() < deadline; i += 100) {
    try {
      const batch = await catalogBatch(pending.slice(i, i + 100), market, developer, session)
      tracks.push(...batch.values())
    } catch {
      signal.throwIfAborted()
      stopped = true
      break
    }
  }
  return {
    tracks,
    checked,
    terms: terms.size,
    incomplete: stopped || terms.size !== checked || tracks.length !== ids.size,
  }
}
