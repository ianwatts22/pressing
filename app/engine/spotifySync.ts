import { gtin, barcodeCheck } from './barcode'
import { pauseSearch } from './searchGate'
import { checkWrite, writeResult, report, retryDelay } from './operations'
import { z } from 'zod'
import { rankReleases } from './releases'
import { parseTracks, releaseSlot } from './import'
import { code, words } from './matcher'
import { createReadSession, playlistDescription, spotifyTracks, type ReadSession } from './readers'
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
  publicId?: string
  description?: string
  image?: string
  tracks: Track[]
  skipReason?: string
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

const publicPlaylist = ownedPlaylist.extend({
  public: z.literal(true),
  name: z.string().trim(),
  description: z.string().nullable(),
  images: z.array(z.object({ url: z.string() })).nullable(),
})
export async function publicDetails(
  token: string,
  signal: AbortSignal,
  name: string,
  id: string,
  ownerId: string,
) {
  if (!/^[a-zA-Z0-9]{22}$/.test(id)) throw Error('Enter the exact Spotify playlist link.')
  const { get } = reads(token, signal)
  const data = publicPlaylist.safeParse(
    await get('playlists/' + id + '?fields=id,name,owner(id),public,collaborative,description,images'),
  )
  if (!data.success)
    throw Error(
      'Could not verify a public, non-collaborative playlist. Check Spotify field ' +
        data.error.issues[0]?.path.join('.') +
        '.',
    )
  const target = data.data
  if (target.id !== id || target.owner.id !== ownerId || target.name.toLowerCase() !== name.toLowerCase())
    throw Error(stale)
  return { description: playlistDescription(target.description), image: target.images?.[0]?.url ?? '' }
}

export async function spotifySnapshot(
  token: string,
  signal: AbortSignal,
  name: string,
  publicId?: string,
): Promise<SpotifySnapshot> {
  if (!name.trim() || name.trim() !== name || name.length > 100) throw Error('Enter a playlist name.')
  const { get, session } = reads(token, signal)
  const { id: ownerId } = await get('me')
  if (typeof ownerId !== 'string' || !ownerId.trim()) throw Error('Reconnect Spotify to verify your account.')
  if (publicId) {
    const details = await publicDetails(token, signal, name, publicId, ownerId)
    return {
      id: publicId,
      publicId,
      name,
      ownerId,
      ...details,
      ...(await spotifyTracks(token, publicId, () => {}, session)),
    }
  }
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
              throw Error(
                'Spotify lists this playlist as public. Reload and enter its link to exit private mode.',
              )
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

function readCandidate(raw: unknown) {
  const parsed = searchTrack.safeParse(raw)
  if (!parsed.success) return
  const [track] = parseTracks(JSON.stringify([parsed.data]))
  if (!track) return
  const slot = releaseSlot(parsed.data.album?.release_date, parsed.data.disc_number, parsed.data.track_number)
  if (slot) track.releaseSlot = slot
  return track
}

export async function linkedRecording(
  token: string,
  signal: AbortSignal,
  albumId: string,
  disc: number,
  position: number,
  expectedBarcode?: string,
) {
  if (!/^[a-zA-Z0-9]{22}$/.test(albumId)) return
  const { get } = reads(token, signal)
  const album = await get('albums/' + albumId)
  if (album.id !== albumId || (!expectedBarcode && album.album_type === 'compilation')) return
  if (expectedBarcode) {
    const ids = z
      .object({ upc: z.string().optional(), ean: z.string().optional() })
      .safeParse(album.external_ids)
    if (
      !ids.success ||
      !gtin(expectedBarcode) ||
      gtin(ids.data.upc || ids.data.ean) !== gtin(expectedBarcode)
    )
      return
  }
  const tracks = z
    .object({
      items: z.array(z.object({ id: z.string(), disc_number: z.number(), track_number: z.number() })),
    })
    .safeParse(album.tracks)
  if (!tracks.success) return
  const matches = tracks.data.items.filter((t) => t.disc_number === disc && t.track_number === position)
  if (matches.length !== 1 || !/^[a-zA-Z0-9]{22}$/.test(matches[0]!.id)) return
  const id = matches[0]!.id
  const raw = await get('tracks/' + id)
  const checked = searchTrack.safeParse(raw)
  if (
    !checked.success ||
    checked.data.id !== id ||
    checked.data.album?.id !== albumId ||
    checked.data.disc_number !== disc ||
    checked.data.track_number !== position
  )
    return
  const t = readCandidate(raw)
  if (t && expectedBarcode) {
    t.barcode = expectedBarcode
    t.barcodeSlot = disc + '/' + position
    if (album.album_type === 'compilation') t.compilation = true
  }
  return t
}

export async function byBarcode(
  token: string,
  source: Track,
  signal: AbortSignal,
  albums: Map<string, string[] | null>,
) {
  const upc = source.barcode
  const [disc, position] = source.barcodeSlot?.split('/') ?? []
  const key = gtin(upc)
  if (!upc || !key || !disc || !position) return { status: 'missing barcode or slot' }
  const { get } = reads(token, signal)
  if (!albums.has(key)) {
    const data = await get('search?' + new URLSearchParams({ q: 'upc:' + upc, type: 'album', limit: '10' }))
    const page = z
      .object({
        items: z.array(z.object({ id: spotifyId })),
        next: z.string().nullable().optional(),
      })
      .safeParse(data.albums)
    if (!page.success) throw Error('Spotify returned incomplete album search results.')
    const ids = [...new Set(page.data.items.map((row) => row.id))]
    albums.set(key, page.data.next || ids.length > 3 ? null : ids)
  }
  const matches = albums.get(key)
  if (matches === null) return { status: 'ambiguous barcode' }
  if (!matches?.length) return { status: 'no album' }
  const rows: Track[] = []
  for (const id of matches) {
    const track = await linkedRecording(token, signal, id, Number(disc), Number(position), upc)
    if (track) rows.push(track)
  }
  const conflict = rows.find((t) => code(t) === code(source) && t.explicit !== (source.explicit ?? false))
  if (conflict) return { status: 'rating conflict', track: conflict }
  if (!rows.length) return { status: 'unverified album' }
  const verified = rows.filter((t) => barcodeCheck(source, t) === 'verified')
  if (verified.length > 1) {
    if (verified.some((t) => !t.releaseSlot)) return { status: 'ambiguous editions' }
    const signature = (t: Track) =>
      JSON.stringify([
        t.title,
        t.artist,
        t.album,
        t.albumArtist,
        t.seconds,
        t.version,
        t.compilation,
        t.releaseSlot,
        t.isSingle,
      ])
    if (new Set(verified.map(signature)).size !== 1) return { status: 'ambiguous editions' }
  }
  if (!verified.length && matches.length > 1) return { status: 'ambiguous editions' }
  const track = verified.sort((a, b) => a.id.localeCompare(b.id))[0] ?? rows[0]!
  return { status: barcodeCheck(source, track), track }
}

export async function spotifyMatches(
  token: string,
  source: Track,
  signal: AbortSignal,
  conserve = false,
  searches = new Map<string, Track[]>(),
  recordingOnly: boolean | 'complete' = false,
  alternatives?: { codes: string[]; found: number; aligned: number },
): Promise<Track[]> {
  const { get } = reads(token, signal)
  const candidates = new Map<string, Track>()
  const isrc = code(source)
  let incomplete = false
  async function lookup(q: string) {
    const key = recordingOnly === 'complete' ? 'complete:' + q : q
    const cached = searches.get(key)
    if (cached) return cached
    const found: Track[] = []
    const params = new URLSearchParams({ q, type: 'track', limit: '10' })
    const result = await get('search?' + params)
    const tracks = searchResults.safeParse(result.tracks)
    if (!tracks.success) throw Error('Spotify returned incomplete search results.')
    if (recordingOnly === 'complete' && q.startsWith('isrc:')) {
      const page = z
        .object({ next: z.string().nullish(), total: z.number().optional() })
        .safeParse(result.tracks)
      if (
        !page.success ||
        page.data.next ||
        (page.data.total !== undefined && page.data.total !== tracks.data.items.length)
      ) {
        incomplete = true
        return []
      }
    }
    for (const raw of tracks.data.items) {
      const track = readCandidate(raw)
      if (
        recordingOnly === 'complete' &&
        (!track ||
          !/^[a-zA-Z0-9]{22}$/.test(track.id) ||
          found.some((t) => t.id === track.id) ||
          (q.startsWith('isrc:') && code(track) !== isrc))
      ) {
        incomplete = true
        return []
      }
      if (track) found.push(track)
    }
    searches.set(key, found)
    return found
  }
  async function search(q: string) {
    const results = await lookup(q)
    // A cached title search can serve multiple recordings. Validate each against this source.
    if (
      recordingOnly === 'complete' &&
      results.some(
        (track) =>
          code(track) === isrc &&
          (track.explicit === null || !track.seconds || !track.album || !track.albumArtist),
      )
    ) {
      incomplete = true
      return
    }
    for (const track of results) {
      if (candidates.has(track.id)) continue
      if (
        !track.available &&
        recordingOnly !== 'complete' &&
        !(source.explicit === null && track.explicit === true && code(track) === isrc)
      )
        continue
      candidates.set(track.id, track)
    }
  }
  if (isrc) await search('isrc:' + isrc)
  if (incomplete) return []
  const title = words(source.title).slice(0, 150)
  const artist = words(source.artist.split(/;|\s+(?:feat(?:uring)?|ft)\.?\s+/i)[0]!).slice(0, 80)
  if (recordingOnly) {
    const sameRecording = () => [...candidates.values()].filter((t) => isrc && code(t) === isrc)
    if (isrc && !sameRecording().length && title && artist)
      await search('track:' + title + ' artist:' + artist)
    if (incomplete) return []
    if (alternatives) {
      const ep = /\s[-–—]\sEP$/i
      if (ep.test(source.album) && /\bremix$/.test(title) && sameRecording().length) {
        const lead = words(source.artist.split(/;|\s+&\s+|,\s+/)[0]!).slice(0, 70)
        const album = words(source.album.replace(ep, '')).slice(0, 70)
        const query = 'track:' + title + ' artist:' + lead + ' album:' + album
        if (
          lead &&
          album &&
          query.length <= 250 &&
          sameRecording().every((t) => words(t.album.replace(ep, '')) !== album)
        )
          await search(query)
      }
      for (const alt of alternatives.codes) {
        if (sameRecording().length) break
        await search('isrc:' + alt)
      }
      for (const t of candidates.values()) {
        if (!code(t) || code(t) === isrc) continue
        if (words(t.title) !== words(source.title) || words(t.artist) !== words(source.artist)) continue
        alternatives.found++
        if (
          t.seconds &&
          source.seconds &&
          Math.abs(t.seconds - source.seconds) <= 1 &&
          t.explicit === (source.explicit ?? false)
        )
          alternatives.aligned++
      }
    }
    return sameRecording()
  }
  const exact = rankReleases(
    source,
    [...candidates.values()],
    { library: new Set(), playlist: new Set() },
    true,
  ).some(
    (r) =>
      r.canChoose && r.sameCode && r.recording && (r.tier === 0 || (r.album && r.tier === 1) || conserve),
  )
  // A supplemental title search cannot resolve a missing Apple rating.
  if (source.explicit !== null && !exact && title && artist)
    await search('track:' + title + ' artist:' + artist)
  return [...candidates.values()]
}

async function shareWritePause(signal: AbortSignal, response: Response) {
  const delay = retryDelay(response, 30000)
  if (delay <= 0) return
  try {
    await pauseSearch(signal, delay)
  } catch {
    // Keep the original write failure and the cooldown already recorded in this tab.
    report('Local', 'write', 'invalid')
  }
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
  if (response.status === 401) throw Error('Spotify session expired. Reconnect and preview again.')
  if (response.status === 403) {
    const reason = (await response.json().catch(() => null))?.error?.message
    if (typeof reason === 'string' && /scope/i.test(reason))
      throw Error('Spotify denied the playlist permission. Reconnect and preview again.')
    throw Error('Spotify refused this playlist write (403). Check account access and playlist permissions.')
  }
  if (response.status === 429) {
    await shareWritePause(signal, response)
    throw Error('Spotify limited writes. Wait and refresh the playlist before trying again.')
  }
  if (!response.ok) throw Error(uncertain)
  return response
}

export function checkAdditions(before: Track[], add: Pick<Track, 'isrc' | 'available' | 'id'>[]) {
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

export type PlaylistEdits = { description?: string; jpeg?: string }

async function publishDetails(
  token: string,
  target: SpotifySnapshot,
  edits: PlaylistEdits,
  signal: AbortSignal,
) {
  const { publicId, name, ownerId } = target
  if (!publicId || publicId !== target.id || !ownerId) throw Error(stale)
  if (
    edits.description !== undefined &&
    (!playlistDescription(edits.description) || edits.description.length > 300)
  )
    throw Error('Choose a nonempty description up to 300 characters.')
  if (edits.jpeg !== undefined && (!edits.jpeg.startsWith('/9j/') || edits.jpeg.length > 256000))
    throw Error('Invalid Spotify cover.')
  const read = () => publicDetails(token, signal, name, publicId, ownerId)
  async function write(cover: boolean, body: string) {
    signal.throwIfAborted()
    checkWrite('Spotify')
    const failure = 'Could not confirm playlist details. Check Spotify before previewing again.'
    const response = await fetch(api + 'playlists/' + publicId + (cover ? '/images' : ''), {
      method: 'PUT',
      body,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': cover ? 'image/jpeg' : 'application/json',
      },
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    }).catch(() => {
      report('Spotify', 'verify', 'unconfirmed')
      throw Error(failure)
    })
    writeResult('Spotify', response)
    if (response.status === 429) await shareWritePause(signal, response)
    if (!response.ok) throw Error(failure)
  }
  if (edits.description) {
    const current = await read()
    if (edits.jpeg && current.image !== target.image) throw Error('Spotify cover changed. Preview again.')
    if (current.description !== edits.description) {
      if (target.description !== current.description) throw Error(stale)
      await write(false, JSON.stringify({ description: edits.description }))
      if ((await read()).description !== edits.description) {
        report('Spotify', 'verify', 'unconfirmed')
        throw Error('Spotify did not confirm the description. Check before trying again.')
      }
    }
  }
  if (edits.jpeg) {
    if ((await read()).image !== target.image) throw Error('Spotify cover changed. Preview again.')
    await write(true, edits.jpeg)
  }
}

export async function appendPlaylistSync(
  token: string,
  expected: SpotifySnapshot,
  add: Track[],
  signal: AbortSignal,
  edits?: PlaylistEdits,
): Promise<string> {
  if (expected.publicId && (expected.id !== expected.publicId || !expected.ownerId)) throw Error(stale)
  if (expected.skipped || (!expected.id && expected.tracks.length)) throw Error(stale)
  if (!expected.id && !add.length) throw Error('No confirmed tracks to add.')
  checkAdditions(expected.tracks, add)
  let id = expected.id
  let owner = expected.ownerId
  const ids = expected.tracks.map((track) => track.id)
  const additions = add.map((track) => track.id)

  if (!navigator.locks) throw Error('Use a browser with Web Locks to prevent simultaneous playlist syncs.')

  async function verify(previousLength?: number) {
    const snapshot = () => spotifySnapshot(token, signal, expected.name, expected.publicId)
    let current = await snapshot()
    // Spotify may briefly serve the pre-append snapshot. Retry only that exact read.
    if (
      previousLength !== undefined &&
      current.id === id &&
      current.ownerId === owner &&
      !current.skipped &&
      current.tracks.length === previousLength &&
      current.tracks.every((t, i) => t.id === ids[i])
    ) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      signal.throwIfAborted()
      current = await snapshot()
    }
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
    const marker =
      'pts.pending.' +
      (await digest(
        expected.publicId ? [owner, 'public', expected.publicId] : [owner, expected.name.toLowerCase()],
      ))
    const pending = localStorage.getItem(marker)
    if (pending) {
      if (!id || (pending !== 'creating' && pending !== (await digest([id, ...ids]))))
        throw Error('An earlier write is unconfirmed. Check Spotify before continuing.')
      localStorage.removeItem(marker)
    }
    try {
      if (edits) {
        await publishDetails(token, expected, edits, signal)
        await verify()
      }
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
        const previousLength = ids.length
        ids.push(...batch)
        await verify(previousLength)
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
