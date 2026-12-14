import { parseTracks } from '../engine/import.ts'
import { type Category, type Label, type GoldRow } from './gold.ts'

export type Format =
  | 'spotify-items'
  | 'spotify-legacy'
  | 'spotify-saved'
  | 'apple-catalog'
  | 'apple-library'
  | 'soundcloud'
  | 'youtube-playlist'
  | 'youtube-music-csv'
  | 'pressing-export'

export type Change = Partial<{
  title: string
  artist: string
  album: string | null
  albumArtist: string
  isrc: string | null
  ms: number | null
  explicit: boolean | null
  compilation: boolean
  available: boolean
  access: 'playable' | 'blocked' | 'preview' | null
  local: boolean
  restricted: boolean
  library: boolean
  inPlaylist: boolean
  omitCredit: boolean
}>
type Song = Change & { title: string; artist: string; id: string }

export type Scenario = [
  category: Category,
  label: Label,
  rationale: string,
  candidates: Change[],
  source?: Change,
  prior?: Change[],
]

const credits = (artists: string) => artists.split(';').map((name) => ({ name, type: 'artist' }))

function spotify(track: Song) {
  const local = track.local === true
  return {
    type: 'track',
    name: track.title,
    id: local ? null : track.id,
    uri: local
      ? 'spotify:local:' +
        [track.artist, track.album ?? '', track.title, '212'].map(encodeURIComponent).join(':')
      : 'spotify:track:' + track.id,
    artists: credits(track.artist),
    album:
      track.album == null
        ? undefined
        : {
            name: track.album,
            album_type: track.compilation ? 'compilation' : 'album',
            artists: credits(track.albumArtist ?? track.artist.split(';')[0]!),
          },
    duration_ms: track.ms ?? undefined,
    external_ids: !local && track.isrc ? { isrc: track.isrc } : undefined,
    explicit: track.explicit ?? undefined,
    is_local: local,
    is_playable: track.restricted ? undefined : track.available,
    restrictions: track.restricted ? { reason: 'market' } : undefined,
  }
}

function apple(track: Song, library: boolean, market: string) {
  const type = library ? 'library-songs' : 'songs'
  return {
    type,
    id: track.id,
    href: '/v1/' + (library ? 'me/library' : 'catalog/' + market.toLowerCase()) + '/songs/' + track.id,
    attributes: {
      name: track.title,
      artistName: track.artist,
      albumName: track.album ?? undefined,
      durationInMillis: track.ms ?? undefined,
      contentRating: track.explicit == null ? undefined : track.explicit ? 'explicit' : 'clean',
      isrc: library ? undefined : (track.isrc ?? undefined),
      playParams:
        track.available === false
          ? undefined
          : {
              id: track.id,
              kind: 'song',
              ...(library ? { isLibrary: true, catalogId: track.id.slice(2) } : {}),
            },
    },
  }
}

const csvCell = (value: string) => '"' + value.replaceAll('"', '""') + '"'

function response(format: Format, tracks: Song[], market: string): string {
  switch (format) {
    case 'spotify-items':
    case 'spotify-legacy':
    case 'spotify-saved': {
      const page = {
        offset: 0,
        total: tracks.length,
        next: null,
        previous: null,
        items: tracks.map((t) => ({
          ...(format !== 'spotify-saved' && { is_local: !!t.local }),
          [format === 'spotify-items' ? 'item' : 'track']: spotify(t),
        })),
      }
      return JSON.stringify(format === 'spotify-legacy' ? { tracks: page } : page)
    }
    case 'apple-catalog':
    case 'apple-library':
      return JSON.stringify({ data: tracks.map((t) => apple(t, format === 'apple-library', market)) })
    case 'soundcloud':
      return JSON.stringify({
        collection: tracks.map((t) => ({
          kind: 'track',
          urn: t.id,
          user: { username: 'Synthetic distributor' },
          title: t.omitCredit ? t.artist + ' - ' + t.title : t.title,
          metadata_artist: t.omitCredit ? null : t.artist,
          duration: t.ms ?? undefined,
          isrc: t.isrc,
          access: t.access === null ? undefined : (t.access ?? 'playable'),
        })),
      })
    case 'youtube-playlist':
      return JSON.stringify({
        kind: 'youtube#playlistItemListResponse',
        pageInfo: { totalResults: tracks.length, resultsPerPage: 50 },
        items: tracks.map((t, i) => ({
          kind: 'youtube#playlistItem',
          id: 'playlist-entry-' + i,
          snippet: {
            title: t.artist + ' — ' + t.title,
            videoOwnerChannelTitle: 'Synthetic distributor',
            position: i,
            resourceId: { kind: 'youtube#video', videoId: t.id },
          },
          contentDetails: { videoId: t.id },
          status: { privacyStatus: 'public' },
        })),
      })
    case 'youtube-music-csv':
      return (
        'Video ID,Song Title,Album Title,Artist Name\r\n' +
        tracks.map((t) => [t.id, t.title, t.album ?? '', t.artist].map(csvCell).join(',')).join('\r\n')
      )
    case 'pressing-export':
      return JSON.stringify(
        tracks.map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album,
          albumArtist: t.albumArtist,
          isrc: t.isrc,
          seconds: t.ms == null ? null : t.ms / 1000,
          explicit: t.explicit,
          compilation: t.compilation,
          available: t.available,
          library: t.library,
          inPlaylist: t.inPlaylist,
        })),
      )
  }
}

function providerId(format: Format, number: string) {
  if (format === 'soundcloud') return 'soundcloud:tracks:' + number
  if (format === 'apple-library') return 'i.' + number
  if (format.startsWith('spotify')) return 'Synthetic' + number.padStart(13, '0')
  if (format.startsWith('youtube')) return 'syn' + number.padStart(8, '0')
  return number
}

export function family(
  n: number,
  market: string,
  from: Format,
  to: Format,
  title: string,
  artist: string,
  album: string,
  examples: Scenario[],
) {
  return examples.map(([category, label, rationale, destinations, source = {}, prior = []], i) => {
    const id = 'pr2-' + n + '-' + (i + 1)
    const base = {
      title,
      artist,
      album,
      ms: 212500,
      isrc: 'ZZSYN26' + String(n).padStart(5, '0'),
      explicit: from.startsWith('spotify') || to.startsWith('spotify') ? false : null,
    }
    const sourceRows = [...prior, source].map((changes, j) => ({
      ...base,
      ...changes,
      id: providerId(from, '7' + n + i + j),
    }))
    const targets = destinations.map((changes, j) => ({
      ...base,
      ...changes,
      id: providerId(to, '8' + n + i + j),
    }))
    function chosen(position: number | null) {
      if (position === null) return null
      const target = targets[position - 1]
      if (!target) throw Error('Missing labeled candidate for ' + id)
      return target.id
    }
    const rawSource = response(from, sourceRows, market)
    const rawDestination = response(to, targets, market)
    const songs = parseTracks(rawSource)
    const candidates = parseTracks(rawDestination, to === 'spotify-saved' ? 'library' : 'catalog')
    const row = {
      id,
      input: { source: songs.at(-1)!, prior: songs.slice(0, -1), candidates },
      expected: {
        state: label.state,
        targetId: chosen(label.target),
        append: label.state === 'add' || label.state === 'reuse',
        recommendationId: chosen(label.recommendation),
      },
      metadata: {
        dataset: 'pressing-releases-v2',
        synthetic: true,
        reviewed: false,
        reviewStatus: 'unreviewed',
        category,
        split: n % 3 === 0 ? 'holdout' : 'development',
        family: 'recording-' + n,
        rationale,
        sourceFormat: from,
        destinationFormat: to,
        storefront: market,
        responses: { source: rawSource, destination: rawDestination },
      },
    } as const
    return row satisfies GoldRow
  })
}
