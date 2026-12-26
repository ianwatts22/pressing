import { sameTitle, type Song, type Track } from './game'

export type Source = { name: string; tracks: Track[] }
type DeezerTrack = {
  id: number
  title: string
  readable?: boolean
  preview?: string
  link?: string
  release_date?: string
  artist: { name: string }
  album?: { cover_medium?: string; cover_big?: string }
}
type DeezerList = { data?: DeezerTrack[]; error?: { message: string } }

const maxSongs = 300
const longestTrack = 15 * 60_000
/** Deezer's own editors keep one list per decade. */
const mixes = [620264073, 1470022445, 867825522, 878989033, 248297032, 14917741483, 13650084141]

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
const yearOf = (date?: string | null) => Number(date?.slice(0, 4)) || undefined

// Deezer's API sends no CORS headers, but it does offer JSONP.
let calls = 0
function deezer<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const name = `needledrop${calls++}`
    const script = document.createElement('script')
    const hooks = window as unknown as Record<string, unknown>
    const finish = (act: () => void) => {
      clearTimeout(timer)
      script.remove()
      // A reply can still arrive after the timeout, so leave something for it to call.
      hooks[name] = () => {}
      act()
    }
    const timer = setTimeout(() => finish(() => reject(Error('Deezer took too long'))), 12_000)
    hooks[name] = (reply: T) => finish(() => resolve(reply))
    script.onerror = () => finish(() => reject(Error('Could not reach Deezer')))
    script.src = `https://api.deezer.com/${path}?${new URLSearchParams({ ...params, output: 'jsonp', callback: name })}`
    document.head.append(script)
  })
}

const fromDeezer = (track: DeezerTrack): Track => ({
  id: 'deezer:' + track.id,
  from: 'deezer',
  title: track.title,
  artist: track.artist.name,
  by: [],
  art: track.album?.cover_big ?? track.album?.cover_medium,
  link: track.link ?? 'https://www.deezer.com/track/' + track.id,
})

async function deezerList(kind: string, id: string | number): Promise<Source> {
  const [about, first] = await Promise.all([
    deezer<{ title?: string }>(`${kind}/${id}`, { limit: '1' }),
    deezer<DeezerList>(`${kind}/${id}/tracks`, { limit: String(maxSongs) }),
  ])
  if (!first.data?.length) throw Error('That Deezer list is empty or private')
  return {
    name: about.title ?? 'Deezer list',
    tracks: first.data.filter((track) => track.readable !== false).map(fromDeezer),
  }
}

export async function hitsMix(): Promise<Source> {
  const lists = await Promise.all(mixes.map((id) => deezerList('playlist', id)))
  return { name: 'Hits, 1960s to now', tracks: lists.flatMap((list) => list.tracks) }
}

type Sound = {
  id: number
  title?: string
  duration?: number
  created_at?: string
  release_date?: string | null
  artwork_url?: string | null
  permalink_url?: string
  playable?: boolean
  user?: { username: string; avatar_url?: string }
  publisher_metadata?: { artist?: string } | null
}
export type Widget = {
  bind(event: string, listener: (progress?: { currentPosition: number }) => void): void
  getSounds(reply: (sounds: Sound[]) => void): void
  getDuration(reply: (ms: number) => void): void
  seekTo(ms: number): void
}
type WidgetApi = { Widget: (frame: HTMLIFrameElement) => Widget }

let widgetApi: Promise<WidgetApi> | undefined
export function soundcloudApi() {
  widgetApi ??= new Promise<WidgetApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://w.soundcloud.com/player/api.js'
    script.onload = () => resolve((window as unknown as { SC: WidgetApi }).SC)
    script.onerror = () => {
      widgetApi = undefined
      reject(Error('Could not reach SoundCloud'))
    }
    document.head.append(script)
  })
  return widgetApi
}

export const widgetUrl = (url: string) =>
  `https://w.soundcloud.com/player/?${new URLSearchParams({
    url,
    show_artwork: 'false',
    show_comments: 'false',
    hide_related: 'true',
    visual: 'false',
  })}`

function fromSoundcloud(sound: Sound): Track {
  // Uploads are often titled "Artist - Song" under a label's or fan's account.
  const [, credit, song] = sound.title!.match(/^(.+?)\s+[-–—]\s+(.+)$/) ?? []
  const released = yearOf(sound.release_date)
  return {
    id: 'soundcloud:' + sound.id,
    from: 'soundcloud',
    title: song ?? sound.title!,
    artist: credit ?? (sound.publisher_metadata?.artist || sound.user?.username || 'Unknown artist'),
    by: [],
    year: released ?? yearOf(sound.created_at),
    uploaded: !released,
    art: (sound.artwork_url ?? sound.user?.avatar_url)?.replace('-large.', '-t500x500.'),
    link: sound.permalink_url,
  }
}

async function soundcloudList(url: URL): Promise<Source> {
  const api = await soundcloudApi()
  const frame = document.createElement('iframe')
  frame.className = 'reader'
  frame.title = 'Reading SoundCloud playlist'
  frame.src = widgetUrl(`https://soundcloud.com${url.pathname}`)
  document.body.append(frame)
  try {
    const widget = api.Widget(frame)
    const ready = await Promise.race([
      new Promise<true>((done) => widget.bind('ready', () => done(true))),
      wait(15_000),
    ])
    if (!ready) throw Error('SoundCloud could not open that link. Is it public?')
    let sounds: Sound[] = []
    // The player fills in long playlists a batch at a time.
    for (let tries = 0; tries < 24; tries++) {
      sounds = await new Promise((reply) => widget.getSounds(reply))
      if (sounds.length && sounds.every((sound) => sound.title)) break
      await wait(500)
    }
    const tracks = sounds
      .filter((sound) => sound.title && sound.playable !== false && (sound.duration ?? 0) < longestTrack)
      .slice(0, maxSongs)
      .map(fromSoundcloud)
      .filter((track) => track.year)
    if (!tracks.length) throw Error('No playable songs in that SoundCloud link')
    const name = url.pathname.split('/').filter((part) => part && part !== 'sets' && !part.startsWith('s-'))
    return { name: name.at(-1)!.replaceAll('-', ' '), tracks }
  } finally {
    frame.remove()
  }
}

function readLink(url: URL): Promise<Source> {
  const host = url.hostname.replace(/^(www|m)\./, '')
  if (host === 'soundcloud.com') return soundcloudList(url)
  if (host === 'deezer.com') {
    const [, kind, id] = url.pathname.match(/\/(playlist|album)\/(\d+)/) ?? []
    if (kind && id) return deezerList(kind, id)
  }
  if (host === 'on.soundcloud.com' || host === 'link.deezer.com') {
    throw Error('Open that short link in a browser first, then copy the full address')
  }
  if (host.endsWith('spotify.com') || host.endsWith('apple.com')) {
    throw Error(
      'Spotify and Apple Music links don’t work here yet. Paste the songs as “Artist - Title” lines',
    )
  }
  throw Error('Use a SoundCloud or Deezer playlist link')
}

const link = /^(https?:\/\/|(www\.|m\.|on\.)?(soundcloud|deezer)\.com\/)/i

/** Reads whatever was pasted: playlist links, or one “Artist - Title” per line. */
export async function readPaste(text: string): Promise<Source[]> {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const links = lines.filter((line) => link.test(line))
  const songs = lines
    .filter((line) => !link.test(line))
    .slice(0, maxSongs)
    .map((line) => line.replace(/^\d+[.)]\s+/, '').match(/^(.+?)(?:\t|\s+[-–—]\s+)(.+)$/))
    .filter((match) => match !== null)
    .map(([, artist, title]) => ({
      id: `text:${artist}:${title}`,
      from: 'text' as const,
      artist: artist!.trim(),
      title: title!.trim(),
      by: [],
    }))
  if (!links.length && !songs.length) throw Error('Paste a playlist link, or songs as “Artist - Title”')
  const sources = await Promise.all(
    links.map((line) => readLink(new URL(/^https?:/i.test(line) ? line : 'https://' + line))),
  )
  if (songs.length) sources.push({ name: 'Pasted songs', tracks: songs })
  return sources
}

// MusicBrainz allows one request a second.
let nextTurn = 0
function musicbrainzTurn() {
  const at = Math.max(Date.now(), nextTurn)
  nextTurn = at + 1100
  return wait(at - Date.now())
}

type Recording = { title: string; 'first-release-date'?: string }

/** Streaming services date remasters and compilations by the reissue. MusicBrainz knows the original. */
async function firstRelease(artist: string, title: string): Promise<number | undefined> {
  const quote = (text: string) => `"${text.replace(/["\\]/g, ' ')}"`
  const song = title.replace(/\s*[([].*?[)\]]| - .*/g, '') || title
  const query = new URLSearchParams({
    query: `recording:${quote(song)} AND artist:${quote(artist)}`,
    fmt: 'json',
    limit: '100',
  })
  for (let tries = 0; tries < 4; tries++) {
    await musicbrainzTurn()
    try {
      const reply = await fetch(`https://musicbrainz.org/ws/2/recording?${query}`, {
        signal: AbortSignal.timeout(5000),
      })
      if (reply.ok) {
        const { recordings } = (await reply.json()) as { recordings: Recording[] }
        const years = recordings
          .filter((recording) => sameTitle(recording.title, song))
          .flatMap((recording) => yearOf(recording['first-release-date']) ?? [])
        return years.length ? Math.min(...years) : undefined
      }
    } catch {
      // The store's own date still works, and players can correct it at the reveal.
    }
  }
}

async function load(track: Track): Promise<Song | undefined> {
  if (track.from === 'soundcloud') {
    return track.year
      ? { ...track, year: track.year, unsure: track.uploaded ? 'upload' : undefined }
      : undefined
  }
  let id = track.id.split(':')[1]
  if (track.from === 'text') {
    const found = await deezer<DeezerList>('search', {
      q: `artist:"${track.artist}" track:"${track.title}"`,
      limit: '1',
    })
    if (!found.data?.[0]) return
    id = String(found.data[0].id)
  }
  const full = await deezer<DeezerTrack>('track/' + id)
  if (!full.preview) return
  const first = await firstRelease(full.artist.name, full.title)
  const years = [first, yearOf(full.release_date)].filter((year) => year !== undefined)
  if (!years.length) return
  return {
    ...fromDeezer(full),
    by: track.by,
    year: Math.min(...years),
    preview: full.preview,
    unsure: first ? undefined : 'reissue',
  }
}

const loading = new Map<string, Promise<Song | undefined>>()
export function loadSong(track: Track) {
  const known = loading.get(track.id)
  if (known) return known
  const song = load(track).catch(() => undefined)
  loading.set(track.id, song)
  return song
}

/** Draws from the top of the deck, passing over songs that no longer play. */
export async function draw(deck: Track[]): Promise<{ card?: Song; used: number }> {
  for (const [i, track] of deck.slice(0, 12).entries()) {
    const card = await loadSong(track)
    if (card) return { card, used: i + 1 }
  }
  return { used: deck.length }
}

/** Preview addresses expire after about fifteen minutes. */
export async function freshPreview(song: Song) {
  const full = await deezer<DeezerTrack>('track/' + song.id.split(':')[1])
  return full.preview
}
