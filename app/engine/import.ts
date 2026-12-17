import type { Track } from './types'

type Role = 'source' | 'catalog' | 'library'
type Fields = Record<string, unknown>

function object(value: unknown): Fields | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : null
}

function clean(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string' ? value.trim() : ''
}

function table(text: string, separator: string): Fields[] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let endedQuote = false
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n'
    if (quoted) {
      if (ch !== '"') field += ch
      else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else {
        quoted = false
        endedQuote = true
      }
    } else if (ch === separator || ch === '\n' || ch === '\r') {
      row.push(field)
      field = ''
      endedQuote = false
      if (ch !== separator) {
        if (row.some(Boolean)) rows.push(row)
        row = []
      }
    } else if (endedQuote) {
      if (ch !== ' ') throw Error('Unexpected text after a closing quote in row ' + (rows.length + 1))
    } else if (ch === '"' && !field) quoted = true
    else field += ch
  }
  if (quoted) throw Error('An opening quote is missing its closing quote.')
  const headers = rows.shift()?.map((h) => h.trim()) ?? []
  if (new Set(headers).size !== headers.length) throw Error('Duplicate column names in the first row.')
  return rows.map((values, i) => {
    if (values.length > headers.length) throw Error('Too many columns at row ' + (i + 1))
    return Object.fromEntries(headers.map((h, j) => [h, values[j] ?? '']))
  })
}

function isPartial(page: Fields | null, count: number): boolean {
  if (!page) return false
  const total =
    page.total ?? page.track_count ?? object(page.pageInfo)?.totalResults ?? object(page.meta)?.total
  const offsetInHref = /[?&]offset=[1-9]\d*(?:&|$)/.test(clean(page.href))
  return !!(
    offsetInHref ||
    page.next ||
    page.previous ||
    page.next_href ||
    page.nextPageToken ||
    page.prevPageToken ||
    Number(page.offset) > 0 ||
    Number(total) > count
  )
}

function readRows(text: string): unknown[] {
  if (/^(?:\{|\[\s*(?:\{|\]))/.test(text)) {
    const json: unknown = JSON.parse(text)
    const body = object(json)
    const page = object(body?.tracks) ?? object(body?.items)
    const data = page?.items ?? body?.tracks ?? body?.items ?? body?.data ?? body?.collection ?? json
    if (!Array.isArray(data)) throw Error('Expected a list of tracks.')
    if (isPartial(body, data.length) || isPartial(page, data.length))
      throw Error('Incomplete export. Include the remaining pages before comparing.')
    return data
  }

  const header = text.split(/[\r\n]/, 1)[0] ?? ''
  if (header.includes('\t')) return table(text, '\t')
  if (
    /(?:^|,)\s*"?(?:name|song title|track name|artist|artist name\(s\)|title|id)"?\s*(?:,|$)/i.test(
      header,
    )
  ) {
    return table(text, ',')
  }
  return text
    .split(/[\r\n]+/)
    .filter((line) => line.trim())
    .map((line, i) => {
      const match = line
        .trim()
        .replace(/^\d+\.\s+(?=\[?\d+:)/, '')
        .match(/^(?:\[?(\d{1,3}:\d\d(?::\d\d)?)\]?\s*[-–—]?\s*)?(.+?)\s+[-–—]\s+(.+)$/)
      if (!match || /^https?:\/\//i.test(line.trim())) {
        throw Error('Use “Artist - Title” on line ' + (i + 1) + '. Timestamps are optional.')
      }
      return { artist: match[2], title: match[3], time: match[1] }
    })
}

function flag(value: unknown, row: number) {
  if (value == null || value === '') return null
  if (typeof value === 'boolean') return value
  if (/^(1|true|yes|explicit)$/i.test(clean(value))) return true
  if (/^(0|false|no|clean)$/i.test(clean(value))) return false
  throw Error('Expected true or false at row ' + row)
}

function duration(a: Fields, row: number) {
  const raw = clean(a.seconds) || clean(a.Time)
  const ms = clean(a.duration_ms ?? a.durationInMillis ?? a['Duration (ms)'])
  if (!raw && !ms) return null
  const value = !raw
    ? Number(ms) / 1000
    : /^\d{1,3}:[0-5]\d(?::[0-5]\d)?$/.test(raw)
      ? raw.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
      : Number(raw)
  if (!Number.isFinite(value) || value < 0) throw Error('Invalid duration at row ' + row)
  return value || null
}

function credits(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value
    .map((credit) => clean(object(credit)?.name ?? credit))
    .filter(Boolean)
    .join(';')
}

// Channels and uploaders are not artist credits. Require an explicit credit or a labeled title.
function splitTitle(value: unknown, row: number) {
  const match = clean(value).match(/^(.+?)\s+[-–—]\s+(.+)$/)
  if (!match)
    throw Error('Missing artist credit at row ' + row + '. Supply an Artist - Title tracklist.')
  return { artist: match[1], title: match[2] }
}

function providerFields(track: Fields, row: number): Fields {
  if (track.kind === 'youtube#playlistItem') {
    const snippet = object(track.snippet)
    const resourceId = object(snippet?.resourceId)?.videoId
    const contentId = object(track.contentDetails)?.videoId
    if (resourceId && contentId && resourceId !== contentId)
      throw Error('Conflicting YouTube video IDs at row ' + row)
    const videoId = resourceId ?? contentId
    if (!clean(videoId) || ['Private video', 'Deleted video'].includes(clean(snippet?.title)))
      throw Error('Unavailable YouTube video at row ' + row)
    return { id: videoId, ...splitTitle(snippet?.title, row) }
  }
  if ('Video ID' in track && 'Song Title' in track && 'Artist Name' in track) {
    return {
      id: track['Video ID'],
      title: track['Song Title'],
      album: track['Album Title'],
      artist: track['Artist Name'],
      library: true,
    }
  }
  if (
    clean(track.urn).startsWith('soundcloud:tracks:') ||
    (track.kind === 'track' && ('metadata_artist' in track || 'access' in track || 'user' in track))
  ) {
    const artist = clean(track.metadata_artist)
    const credit = artist ? { artist, title: track.title } : splitTitle(track.title, row)
    return {
      id: track.urn ?? track.id,
      ...credit,
      duration_ms: track.duration,
      isrc: track.isrc,
      available: track.access === 'playable',
    }
  }
  const attributes = object(track.attributes)
  if (attributes && (track.type === 'songs' || track.type === 'library-songs')) {
    return {
      ...attributes,
      id: track.id,
      library: track.type === 'library-songs',
      available: !!clean(object(attributes.playParams)?.id),
    }
  }
  if (track.type === 'track' && (track.is_local || object(track.restrictions)?.reason)) {
    return { ...track, available: false }
  }
  return attributes ? { ...attributes, id: track.id } : track
}

export function discSlot(disc: unknown, track: unknown) {
  if (typeof disc !== 'number' || !Number.isSafeInteger(disc) || disc < 1) return
  if (typeof track !== 'number' || !Number.isSafeInteger(track) || track < 1) return
  return [disc, track].join('/')
}

export function releaseSlot(date: unknown, disc: unknown, track: unknown) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return
  const slot = discSlot(disc, track)
  if (slot) return date + '/' + slot
}

export function normalizeTrack(item: unknown, row: number, role: Role): Track {
  const outer = object(item)
  if (outer && ('item' in outer || 'track' in outer) && outer.item == null && outer.track == null)
    throw Error('Unavailable item at row ' + row)
  const track = object(outer?.item ?? outer?.track ?? item)
  if (!track) throw Error('Missing track at row ' + row)
  const a = providerFields(track, row)
  const album = object(a.album)
  const artist =
    clean(a.artist ?? a.artistName ?? a.ArtistName ?? a.Artist ?? a['Artist Name(s)']) ||
    credits(a.artists)
  const title = clean(a.title ?? a.name ?? a.Name ?? a['Track Name'] ?? a.trackName)
  if (!title || !artist) throw Error('Missing title or artist at row ' + row)
  const id = a.id ?? a.uri ?? a['Track URI'] ?? a.trackUri ?? a['Persistent ID']
  if (typeof id === 'number' && !Number.isSafeInteger(id)) throw Error('Use a string ID at row ' + row)
  const inPlaylist = !!flag(a.inPlaylist, row)
  const names: unknown[] = Array.isArray(a.playlists) ? a.playlists : clean(a.playlists).split('|')
  return {
    id: clean(id) || 'local-row-' + row,
    title,
    artist,
    album: clean(album?.name ?? a.albumName ?? a.Album ?? a['Album Name'] ?? a.album),
    ...(album?.album_type === 'album' || album?.album_type === 'single'
      ? { isSingle: album.album_type === 'single' }
      : {}),
    albumArtist: clean(a.albumArtist ?? a['Album Artist']) || credits(album?.artists),
    version: clean(a.version),
    isrc: clean(a.isrc ?? a.ISRC ?? object(a.external_ids)?.isrc),
    time: clean(a.time ?? a.timestamp),
    seconds: duration(a, row),
    explicit: flag(a.explicit ?? a.Explicit ?? a.contentRating, row),
    compilation: !!flag(a.compilation ?? a.Compilation, row) || album?.album_type === 'compilation',
    available: !outer?.is_local && (flag(a.available ?? a.is_playable, row) ?? true),
    inPlaylist,
    library: role === 'library' || inPlaylist || !!flag(a.library, row),
    playlists: [...new Set(names.map(clean).filter(Boolean))],
  }
}

export function parseTracks(raw: string, role: Role = 'source'): Track[] {
  const text = raw.trim()
  if (!text) throw Error('Choose a nonempty file or paste tracks.')
  const records = readRows(text)
  if (!records.length) throw Error('Expected a list of tracks.')
  const ids = new Set<string>()
  return records.map((item, index) => {
    const track = normalizeTrack(item, index + 1, role)
    if (role !== 'source' && ids.has(track.id))
      throw Error('Duplicate destination ID at row ' + (index + 1))
    ids.add(track.id)
    return track
  })
}

export async function decodeFile(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255
        ? 'utf-16be'
        : 'utf-8'
  return new TextDecoder(encoding, { fatal: true }).decode(bytes)
}
