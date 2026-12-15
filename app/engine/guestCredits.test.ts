import { expect, it, vi } from 'vitest'
import { eligibleForSuggestion, plan } from './matcher'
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

it('holds conflicting feature roles even if the combined artist sets agree', () => {
  const song = apple('Nova;Mira', 'Orbit (feat. Echo)')
  expect(choosePlaylistSync(song, [spotify(['Nova', 'Echo'], 'Orbit (feat. Mira)')])).toBeUndefined()
})

it('does not split a single structured guest artist into separate people', () => {
  const song = apple('Nova', 'Orbit (feat. Mira & Echo)')
  expect(choosePlaylistSync(song, [spotify(['Nova', 'Echo & Mira'], 'Orbit')])).toBeUndefined()
})

it('keeps co-leads in order when both sides name a featured guest', () => {
  const song = apple('Nova;Mira;Echo', 'Orbit (feat. Luna)')
  expect(choosePlaylistSync(song, [spotify(['Nova', 'Echo', 'Mira'], 'Orbit (feat. Luna)')])).toBeUndefined()
})

it('accepts the full set of title guests repeated in structured credits', () => {
  const song = apple('Nova', 'Orbit (feat. Mira & Echo)')
  const match = spotify(['Nova', 'Mira', 'Echo'], 'Orbit (feat. Mira & Echo)')
  expect(choosePlaylistSync(song, [match])).toBe(match)
})

it.each([
  [source, destination, 'present'],
  [apple('Nova', 'Orbit [ft. Mira]'), { ...destination, isrc: 'USAAA2600002' }, 'review'],
  [apple('Nova', 'Orbit (featuring Mira)'), { ...destination, isrc: 'USAAA2600002' }, 'review'],
  [
    apple('Nova', 'Orbit [ft. Mira] [Extended Mix]'),
    { ...destination, isrc: 'USAAA2600002', title: 'Orbit [Extended Mix]' },
    'review',
  ],
] as const)('checks $0.title against the playlist before searching', async (song, existing, status) => {
  const call = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected lookup'))
  try {
    const playlist = { id: 'list', ownerId: 'owner', name: 'test', skipped: 0, tracks: [existing] }
    const [change] = await matchNewTracks([song], playlist, 'demo', new AbortController().signal)
    expect(change?.status).toBe(status)
    if (status === 'review') expect(change?.reason).toBe('Possible existing edition')
    expect(call).not.toHaveBeenCalled()
  } finally {
    call.mockRestore()
  }
})

it('uses the same guest rules on rated editions and holds reversed collaboration roles', () => {
  const rated = (a: typeof source) => ({ ...a, explicit: false })
  const group = rated(apple('Nova', 'Orbit (feat. Mira & Echo)'))
  const match = spotify(['Nova', 'Echo', 'Mira'], 'Orbit')
  expect(choosePlaylistSync(group, [match])?.id).toBe(match.id)
  for (const wrong of [
    spotify(['Nova', 'Mira'], 'Orbit'),
    spotify(['Nova', 'Echo & Mira'], 'Orbit'),
    { ...match, version: 'remix' },
  ])
    expect(choosePlaylistSync(group, [wrong])).toBeUndefined()
  expect(
    choosePlaylistSync(rated(apple('Nova;Echo', 'Orbit (feat. Mira)')), [
      spotify(['Nova', 'Mira'], 'Orbit (feat. Echo)'),
    ]),
  ).toBeUndefined()
  expect(choosePlaylistSync(rated(apple('Nova;Mira;Echo', 'Orbit')), [match])).toBeUndefined()
})

it('recognizes a featured duo credited as one structured artist', () => {
  const title = 'Orbit (feat. Mira & Echo)'
  const rated = { ...apple('Nova', title), explicit: false }
  const duo = spotify(['Nova', 'Mira & Echo'], title)
  expect(choosePlaylistSync(rated, [duo])?.id).toBe(duo.id)
})

it('keeps the provider album type for title tracks', () => {
  const album = spotify(['Nova'], 'Low Light')
  expect(album.isSingle).toBe(false)
  const original = { ...album, id: '1' }
  const wrong = { ...album, id: '2', album: 'Summer Selection (Deluxe)' }
  expect(choosePlaylistSync(album, [original, wrong])?.id).toBe(original.id)
})

it.each(['Orbit - feat. Mira', 'Orbit – ft. Mira', 'Orbit — featuring Mira'])(
  'aligns explicit trailing guest credits on %s without relaxing the edition checks',
  (title) => {
    for (const explicit of [null, false]) {
      const song = { ...apple('Nova', title), explicit }
      expect(choosePlaylistSync(song, [destination])?.id).toBe(destination.id)
      for (const wrong of [
        spotify(['Mira', 'Nova'], 'Orbit'),
        spotify(['Nova', 'Echo'], 'Orbit'),
        { ...destination, compilation: true },
        { ...destination, title: 'Orbit (Extended Mix)' },
        { ...destination, isrc: 'USAAA2600002' },
      ]) {
        expect(choosePlaylistSync(song, [wrong])).toBeUndefined()
      }
    }
  },
)
it.each([
  'Orbit - feat. Mira (Radio Edit)',
  'Orbit - feat. Mira - Dub',
  'Orbit - feat. Mira Remix',
  'Orbit - with Mira',
  'Orbit - Mira',
  'Orbit - feat. Mira [VIP]',
])('preserves qualifiers or ambiguous role in %s', (title) => {
  expect(choosePlaylistSync(apple('Nova', title), [destination])).toBeUndefined()
})
it.each([
  [['Nova', 'Luna'], 'Orbit (feat. Mira)', 'Collaborator credits differ'],
  [['Echo', 'Mira'], 'Orbit', 'Lead artist differs'],
  [['Nova', 'Echo'], 'Orbit', 'Featured artist credits differ'],
  [['Nova', 'Mira'], 'Another', 'Title and track credits differ'],
] as const)('names the credit conflict without storing artist names for %j', async (names, title, reason) => {
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    Response.json({
      tracks: {
        items: [
          {
            id: 'candidate',
            type: 'track',
            name: title,
            artists: names.map((name) => ({ name })),
            duration_ms: 204000,
            external_ids: { isrc },
            explicit: false,
            album: { name: 'Low Light', artists: [{ name: 'Nova' }], album_type: 'album' },
          },
        ],
      },
    }),
  )
  try {
    const [change] = await matchNewTracks(
      [source],
      { id: 'test', name: 'test', tracks: [], skipped: 0 },
      'demo',
      new AbortController().signal,
    )
    expect(change).toMatchObject({ status: 'review', reason })
  } finally {
    request.mockRestore()
  }
})

it.each(['Orbit - feat. Mira', 'Orbit (feat. Mira)'])(
  'never auto-suggests a missing guest on %s',
  (title) => {
    const song = { ...apple('Nova', title), explicit: false }
    const missing = spotify(['Nova'], 'Orbit')
    for (const [a, b] of [
      [song, missing],
      [missing, song],
    ] as const) {
      expect(eligibleForSuggestion(a, b)).toBe(false)
      expect(
        plan({
          scope: ['demo', 'Apple Music', 'Spotify', 'US'],
          name: 'night',
          source: [a],
          destination: [b],
        })[0]?.state,
      ).toBe('review')
    }
    expect(eligibleForSuggestion(song, destination)).toBe(true)
  },
)

it('explains a different mix with the same guest as a version conflict', () => {
  const a = { ...source, explicit: false }
  const b = { ...a, id: 'live', title: 'Orbit (feat. Mira) [Live]' }
  const row = plan({
    scope: ['demo', 'Apple Music', 'Spotify', 'US'],
    name: 'night',
    source: [a],
    destination: [b],
  })[0]
  expect(row).toMatchObject({ state: 'review', reason: 'Title or version differs' })
})
