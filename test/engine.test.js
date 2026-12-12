const test = require('node:test')
const assert = require('node:assert/strict')
const { plan, manifest, identity } = require('../src/matcher')
const { parseTracks, decodeFile } = require('../src/import')
const { apple, spotify } = require('../snapshot')
const s = require('../examples/source.json')[0]
const lib = require('../examples/destination.json')[0]
const catalog = { ...lib, id: 'cat', library: false }
const party = { ...catalog, id: 'party', album: 'Bar Mitzvah Party Hits' }
const scope = ['test', 'Spotify', 'Apple Music', 'US']
const match = (destination, choices = {}, user = scope) =>
  plan({ source: [s], destination, scope: user }, choices)[0]

test('reuse the preferred edition even when a compilation comes first', () => {
  const row = match([party, catalog, { ...lib, album: 'Epiphany Deluxe' }])
  assert.equal(row.state, 'reuse')
  assert.equal(row.track.id, lib.id)
})
for (const [name, fields] of Object.entries({
  compilation: party,
  various: { albumArtist: 'Various Artists' },
  clean: { explicit: false },
  live: { title: s.title + ' (Live)' },
  remix: { version: 'DJ edit' },
  mystery: { isrc: '' },
  badCode: { isrc: 'USZZZ0000000' },
  duration: { seconds: 232 },
  unavailable: { available: false },
  wrongArtist: { artist: 'A cover band' },
  noRating: { explicit: undefined },
  wrongAlbum: { album: 'Weekend collection' },
}))
  test('hold for review — ' + name, () =>
    assert.equal(match([{ ...catalog, ...fields }]).state, 'review'),
  )

test('tie, absent match and potential library duplicate stay unresolved', () => {
  for (const dest of [
    [catalog, { ...catalog, id: 'c2' }],
    [],
    [catalog, { ...lib, isrc: '' }],
    [catalog, { ...party, library: true }],
  ]) {
    assert.equal(match(dest).state, 'review')
  }
})
test('suppress repeated recordings across IDs and existing playlist copies', () => {
  assert.equal(match([lib, { ...party, inPlaylist: true }]).state, 'present')
  const source = [s, { ...s, id: 's02', album: 'Deluxe' }]
  const destination = [catalog, { ...catalog, album: 'Deluxe', id: 'deluxe' }]
  const rows = plan({ source, destination, scope })
  assert.deepEqual(manifest(rows, scope).append, ['cat'])
  assert.equal(rows[1].state, 'present')
})
test('saved decisions are specific to the user, market and immutable release metadata', () => {
  const key = match([party]).key
  const choices = { [key]: identity(party) }
  assert.equal(match([party], choices).state, 'add')
  for (const user of [
    ['other', ...scope.slice(1)],
    [...scope.slice(0, -1), 'CA'],
  ]) {
    assert.equal(match([party], choices, user).state, 'review')
  }
  for (const dest of [
    [catalog],
    [{ ...party, explicit: false }],
    [{ ...party, available: false }],
    [party, { ...catalog, inPlaylist: true }],
  ]) {
    assert.equal(match(dest, choices).state, 'review')
  }
  assert.equal(match([catalog], { [key]: 'skip' }).state, 'skip')
})
test('Spotify CSV, tab-delimited Apple export, and DJ chapters', async () => {
  const csv =
    'Track URI,Track Name,Artist Name(s),Album Name,Duration (ms),Explicit,ISRC\r\nspotify:track:9,"Hi, ""you""",Zoë;Test,Hello,92000,false,ZZABC1234567'
  const [song] = parseTracks(csv)
  assert.equal(song.title, 'Hi, "you"')
  assert.equal(song.seconds, 92)
  assert.equal(song.explicit, false)
  const tsv = Buffer.from('\ufeffName\tArtist\tAlbum\tTime\rHello\tZoë\tHello\t92', 'utf16le')
  assert.equal(parseTracks(await decodeFile(new Blob([tsv])), 'library')[0].library, true)
  const set = parseTracks('[01:23:45] Zoë – Hello\n04:32 Air - Moon')
  assert.equal(set[0].time, '01:23:45')
  assert.equal(set[1].artist, 'Air')
  assert.throws(() => parseTracks('https://example.com/set'))
  assert.throws(() => parseTracks(JSON.stringify([lib, lib]), 'catalog'))
})
const response = (data) => ({ ok: true, json: async () => data })
test('Spotify reads multiple pages and accepts item and legacy track fields', async () => {
  const item = {
    type: 'track',
    id: '1',
    name: s.title,
    artists: [{ name: s.artist }],
    external_ids: { isrc: s.isrc },
  }
  let calls = 0
  const result = await spotify('playlist', { SPOTIFY_ACCESS_TOKEN: 'mock' }, async (url, opts) => {
    assert.equal(opts.method, undefined)
    return response(
      calls++ ? { items: [{ track: item }] } : { items: [{ item }], next: url.pathname + '?offset=1' },
    )
  })
  assert.equal(result.length, 2)
  assert.equal(result[0].isrc, s.isrc)
})
test('Apple checks storefront, joins library and playlist IDs and groups ISRC lookups by 25', async () => {
  const env = { APPLE_MUSIC_DEVELOPER_TOKEN: 'mock', APPLE_MUSIC_USER_TOKEN: 'user' }
  const attributes = {
    name: s.title,
    artistName: s.artist,
    albumName: s.album,
    playParams: { catalogId: 'cat' },
    contentRating: 'explicit',
  }
  const personal = { id: 'i.abc', attributes, type: 'library-songs' }
  const lengths = []
  const source = [
    s,
    ...Array.from({ length: 25 }, (_, i) => ({ ...s, isrc: 'ZZZZZ' + String(i).padStart(7, '0') })),
  ]
  const result = await apple(source, 'p.abc', env, async (url, options) => {
    if (url.pathname.endsWith('storefront')) return response({ data: [{ id: 'us' }] })
    if (url.pathname.includes('library/')) return response({ data: [personal] })
    assert(!options.headers['Music-User-Token'])
    lengths.push(url.searchParams.get('filter[isrc]').split(',').length)
    return response({
      data: lengths.length === 1 ? [{ id: 'cat', attributes: { ...attributes, isrc: s.isrc } }] : [],
    })
  })
  assert.deepEqual(lengths, [25, 1])
  assert.equal(result.tracks.length, 1)
  assert.equal(result.tracks[0].libraryId, 'i.abc')
  assert.equal(match(result.tracks).state, 'present')
})
test('DJ sets suggest a playlist on two distinct confirmed neighbors only', () => {
  const { suggest } = require('../src/matcher')
  const rows = ['Intro', 'Track', 'Outro'].map((title, i) => ({
    track: { title, id: String(i), playlists: i === 1 ? [] : ['After dark'] },
  }))
  assert.deepEqual(suggest(rows, 1), { playlist: 'After dark', neighbors: ['Intro', 'Outro'] })
  assert.equal(suggest([rows[0], rows[1], rows[0]], 1), null)
  rows[1].track.playlists = ['After dark']
  assert.equal(suggest(rows, 1), null)
  assert.equal(parseTracks('1. [00:00] The Orb — Little Fluffy Clouds')[0].artist, 'The Orb')
})
