import { expect, it } from 'vitest'
import { parseTracks } from './import'

const song = { id: 'fake', title: 'Gold Powder', artist: 'Paper Clock' }
const spotify = {
  type: 'track',
  id: 'studio',
  name: song.title,
  artists: [{ name: song.artist }],
  duration_ms: 213140,
}
const cloud = {
  urn: 'soundcloud:tracks:99811',
  kind: 'track',
  metadata_artist: song.artist,
  title: song.title,
  duration: 215125,
  user: { username: 'Sample Uploader' },
}
const video = {
  kind: 'youtube#playlistItem',
  id: 'row-id',
  snippet: {
    title: 'Paper Clock - Gold Powder',
    videoOwnerChannelTitle: 'Sample Uploader',
    resourceId: { kind: 'youtube#video', videoId: 'video-id' },
  },
}

it.each([
  { items: [song], next: 'next' },
  { tracks: { items: [song], previous: 'previous' } },
  { items: { items: [song], total: 2 } },
  { items: [song], offset: 1 },
  { data: [song], next: '/v1/me/library/songs?offset=1' },
  { data: [song], href: '/v1/me/library/songs?limit=1&offset=1' },
  { data: [song], meta: { total: 2 } },
  { collection: [cloud], next_href: 'https://example.invalid/tracks?cursor=second' },
  { tracks: [cloud], track_count: 3 },
  { items: [video], nextPageToken: 'more' },
  { items: [video], prevPageToken: 'previous' },
  { items: [video], pageInfo: { totalResults: 2, resultsPerPage: 1 } },
])('rejects a partial result without following the cursor: %j', (body) => {
  expect(() => parseTracks(JSON.stringify(body))).toThrow('Incomplete export')
})

it('uses the current Spotify item and preserves availability and artist metadata', () => {
  const result = parseTracks(
    JSON.stringify({
      items: {
        items: [
          {
            item: {
              ...spotify,
              album: {
                album_type: 'compilation',
                name: 'Radio Collection',
                artists: [{ name: 'Various Artists' }],
              },
            },
            track: { ...spotify, id: 'stale' },
          },
          { item: { ...spotify, id: 'two', restrictions: { reason: 'market' } } },
          { is_local: true, item: { ...spotify, id: null, uri: 'spotify:local:sample' } },
          { item: { ...spotify, is_playable: false } },
        ],
      },
    }),
  )
  expect(result[0]).toMatchObject({
    id: 'studio',
    albumArtist: 'Various Artists',
    compilation: true,
    seconds: 213.14,
    explicit: null,
  })
  expect(result.slice(1).map((t) => t.available)).toEqual([false, false, false])
  expect(result[2]?.id).toBe('spotify:local:sample')
  expect(() => parseTracks('{"items":[{"item":null}]}')).toThrow('Unavailable item')
})

it('keeps Apple library IDs separate from catalog references and respects missing playback parameters', () => {
  const attributes = {
    name: song.title,
    artistName: song.artist,
    albumName: 'Studio Dial',
    durationInMillis: 101025,
  }
  const result = parseTracks(
    JSON.stringify({
      data: [
        {
          type: 'library-songs',
          id: 'i.abc',
          attributes: { ...attributes, playParams: { id: 'i.abc', catalogId: '999', isLibrary: true } },
        },
        { type: 'songs', id: '999', attributes: { ...attributes, contentRating: 'clean' } },
        {
          type: 'songs',
          id: '998',
          attributes: { ...attributes, contentRating: 'explicit', playParams: { id: '998' } },
        },
      ],
    }),
    'catalog',
  )
  expect(result[0]).toMatchObject({
    id: 'i.abc',
    library: true,
    isrc: '',
    explicit: null,
    seconds: 101.025,
    available: true,
  })
  expect(result[1]).toMatchObject({ id: '999', library: false, available: false, explicit: false })
  expect(result[2]).toMatchObject({ id: '998', available: true, explicit: true })
})

it('requires performer evidence and full access for a SoundCloud track', () => {
  const result = parseTracks(
    JSON.stringify({
      collection: ['playable', 'preview', 'blocked', undefined].map((access) => ({ ...cloud, access })),
    }),
  )
  expect(result.map((t) => t.available)).toEqual([true, false, false, false])
  expect(result[0]).toMatchObject({
    id: cloud.urn,
    artist: song.artist,
    title: song.title,
    album: '',
    seconds: 215.125,
    explicit: null,
  })
  expect(() => parseTracks(JSON.stringify({ tracks: [{ ...cloud, metadata_artist: null }] }))).toThrow(
    'artist credit',
  )
})

it('distinguishes a YouTube video from its playlist entry and owner channel', () => {
  const tracks = parseTracks(
    JSON.stringify({ kind: 'youtube#playlistItemListResponse', items: [video] }),
  )
  expect(tracks[0]).toMatchObject({
    id: 'video-id',
    artist: song.artist,
    title: song.title,
    library: false,
    isrc: '',
    album: '',
    seconds: null,
  })
  expect(() =>
    parseTracks(JSON.stringify({ items: [{ ...video, contentDetails: { videoId: 'conflict' } }] })),
  ).toThrow('Conflicting')
  for (const title of ['Deleted video', 'Private video', 'Standalone title']) {
    expect(() =>
      parseTracks(JSON.stringify({ items: [{ ...video, snippet: { ...video.snippet, title } }] })),
    ).toThrow()
  }
})

it('reads quoted YouTube Music library CSV with no invented duration, ISRC or rating', () => {
  const csv =
    '\ufeffVideo ID,Song Title,Album Title,Artist Name\r\nabc,"One, Two","Album ""2""",The Sample'
  expect(parseTracks(csv, 'catalog')[0]).toMatchObject({
    id: 'abc',
    title: 'One, Two',
    album: 'Album "2"',
    artist: 'The Sample',
    library: true,
    inPlaylist: false,
    seconds: null,
    isrc: '',
    explicit: null,
  })
})
