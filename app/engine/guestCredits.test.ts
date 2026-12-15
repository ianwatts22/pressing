import { expect, it, vi } from 'vitest'
import { parseTracks } from './import'
import { choosePlaylistSync, matchNewTracks } from './sync'

const isrc = 'USAAA2600001'
const apple = (artistName: string, name: string) =>
  parseTracks(
    JSON.stringify([
      {
        type: 'songs',
        id: '101',
        attributes: {
          artistName,
          name,
          isrc,
          albumName: 'Low Light',
          albumArtist: 'Nova',
          durationInMillis: 204000,
          playParams: { id: '101' },
        },
      },
    ]),
  )[0]!
const spotify = (names: string[], name: string) =>
  parseTracks(
    JSON.stringify([
      {
        type: 'track',
        id: 'track-id',
        name,
        artists: names.map((name) => ({ name })),
        album: { name: 'Low Light', album_type: 'album', artists: [{ name: 'Nova' }] },
        external_ids: { isrc },
        explicit: false,
        duration_ms: 204500,
      },
    ]),
  )[0]!
const source = apple('Nova', 'Orbit (feat. Mira)')
const destination = spotify(['Nova', 'Mira'], 'Orbit')

it.each([
  ['Nova', 'Orbit (feat. Mira)', ['Nova', 'Mira'], 'Orbit'],
  ['Nova', 'Orbit [ft. Mira]', ['Nova', 'Mira'], 'Orbit'],
  ['Nova', 'Orbit (featuring Mira)', ['Nova', 'Mira'], 'Orbit'],
  ['Nova feat. Mira', 'Orbit', ['Nova', 'Mira'], 'Orbit'],
  ['Nova', 'Orbit (feat. Mira)', ['Nova', 'Mira'], 'Orbit (feat. Mira)'],
  ['Nova', 'Orbit (feat. Mira & Echo)', ['Nova', 'Echo', 'Mira'], 'Orbit'],
  ['Nova', 'Orbit (feat. Mira, Echo)', ['Nova', 'Mira', 'Echo'], 'Orbit'],
  ['Nova', 'Orbit (feat. Mira) [Extended Mix]', ['Nova', 'Mira'], 'Orbit [Extended Mix]'],
] as const)('aligns equivalent credits for %s / %s', (artist, title, names, otherTitle) => {
  const song = apple(artist, title)
  const match = spotify([...names], otherTitle)
  expect(choosePlaylistSync(song, [match])).toBe(match)
})

it.each([
  ['changed guest', { artist: 'Nova;Echo' }],
  ['missing guest', { artist: 'Nova' }],
  ['extra guest', { artist: 'Nova;Mira;Echo' }],
  ['swapped lead', { artist: 'Mira;Nova' }],
  ['new title credit', { title: 'Orbit (feat. Echo)' }],
  ['other title', { title: 'Orbits' }],
  ['remix', { title: 'Orbit (Mira Remix)' }],
  ['clean edit', { version: 'Clean' }],
  ['another album', { album: 'Low Light (Deluxe)' }],
  ['unknown album artist', { albumArtist: '' }],
  ['another album artist', { albumArtist: 'Echo' }],
  ['compilation', { compilation: true }],
  ['different ISRC', { isrc: 'USAAA2600002' }],
  ['longer recording', { seconds: 206 }],
  ['explicit target', { explicit: true }],
  ['unrated target', { explicit: null }],
  ['unavailable', { available: false }],
] as const)('holds a %s for review', (_, change) => {
  expect(choosePlaylistSync(source, [{ ...destination, ...change }])).toBeUndefined()
})

it('preserves ambiguity, edition markers and co-lead order', () => {
  expect(choosePlaylistSync(source, [destination, { ...destination, id: 'another' }])).toBeUndefined()
  expect(
    choosePlaylistSync(source, [destination, { ...destination, id: 'other', explicit: true }]),
  ).toBeUndefined()
  expect(choosePlaylistSync(apple('Nova', 'Orbit (feat. Mira) [VIP]'), [destination])).toBeUndefined()
  expect(
    choosePlaylistSync(apple('Nova, Mira, Echo', 'Orbit'), [spotify(['Nova', 'Echo', 'Mira'], 'Orbit')]),
  ).toBeUndefined()
  expect(
    choosePlaylistSync(apple('Nova & Mira', 'Orbit'), [spotify(['Mira', 'Nova'], 'Orbit')]),
  ).toBeUndefined()
})

it('recognizes the destination copy before spending a Spotify search', async () => {
  const call = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected lookup'))
  try {
    const playlist = { id: 'list', ownerId: 'owner', name: 'test', skipped: 0, tracks: [destination] }
    const result = await matchNewTracks([source], playlist, 'demo', new AbortController().signal)
    expect(result[0]?.status).toBe('present')
    expect(call).not.toHaveBeenCalled()
  } finally {
    call.mockRestore()
  }
})

it('holds conflicting feature roles even if the combined artist sets agree', () => {
  const song = apple('Nova;Mira', 'Orbit (feat. Echo)')
  expect(choosePlaylistSync(song, [spotify(['Nova', 'Echo'], 'Orbit (feat. Mira)')])).toBeUndefined()
})

it('does not split a single structured guest artist into separate people', () => {
  const song = apple('Nova', 'Orbit (feat. Mira & Echo)')
  expect(choosePlaylistSync(song, [spotify(['Nova', 'Echo & Mira'], 'Orbit')])).toBeUndefined()
})

it.each(['Orbit [ft. Mira]', 'Orbit (featuring Mira)'])(
  'checks for older editions before searching for %s',
  async (title) => {
    const call = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected lookup'))
    try {
      const playlist = {
        id: 'list',
        ownerId: 'owner',
        name: 'test',
        skipped: 0,
        tracks: [{ ...destination, isrc: 'USAAA2600002' }],
      }
      const result = await matchNewTracks(
        [apple('Nova', title)],
        playlist,
        'demo',
        new AbortController().signal,
      )
      expect(result[0]).toMatchObject({ status: 'review', reason: 'Possible existing edition' })
      expect(call).not.toHaveBeenCalled()
    } finally {
      call.mockRestore()
    }
  },
)
