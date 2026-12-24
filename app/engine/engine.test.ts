import { describe, expect, it } from 'vitest'
import {
  code,
  decodeFile,
  demo,
  eligibleForSuggestion,
  identity,
  manifest,
  parseTracks,
  plan,
  planner,
  suggest,
} from './index'
import type { Batch, Scope, Track } from './index'

const sample = demo()
const source = sample.source[0]!
const saved = sample.destination[0]!
const album = { ...saved, id: 'album', library: false }
const collection = { ...album, id: 'party', album: 'Bar Mitzvah Party Hits' }

function one(destination: Track[], song = source, choices = {}, scope = sample.scope) {
  return plan({ name: 'Preview', scope, source: [song], destination }, choices)[0]!
}

describe('recording and release matching', () => {
  it('preserves the demo and exports only confirmed additions', () => {
    const rows = plan(sample)
    expect(rows.map((r) => r.state)).toEqual([
      'reuse',
      'add',
      'reuse',
      'present',
      'review',
      'reuse',
      'reuse',
      'add',
      'review',
      'reuse',
      'reuse',
      'add',
    ])
    expect(rows[0]?.track?.id).toBe('a0')
    expect(manifest(rows, sample.scope)).toMatchObject({
      mode: 'preview',
      complete: false,
      append: ['a0', 'a1', 'a2', 'a5', 'a6', 'a7', 'a9', 'a10', 'a11'],
    })
    for (const value of [sample, rows, manifest(rows, sample.scope)]) {
      expect(JSON.parse(JSON.stringify(value))).toStrictEqual(value)
    }
  })

  it('chooses a safe library edition over a catalog copy and compilation, independent of input order', () => {
    const tracks = [collection, album, { ...saved, album: 'Epiphany Deluxe' }]
    const row = one(tracks)
    expect(row).toEqual(one([...tracks].reverse()))
    expect(row).toMatchObject({ state: 'reuse', track: { id: saved.id } })
    expect(one([collection, album])).toMatchObject({ state: 'add', track: { id: 'album' } })
  })

  it.each([
    ['compilation', collection],
    ['compilation flag', { compilation: true }],
    ['Various Artists credit', { albumArtist: 'Various Artists' }],
    ['clean recording', { explicit: false }],
    ['unconfirmed rating', { explicit: null }],
    ['live recording', { title: source.title + ' (Live)' }],
    ['remaster', { album: 'Epiphany (2025 Remaster)', library: true }],
    ['edit', { version: 'radio edit' }],
    ['unmatched recording code', { isrc: 'USZZZ0000000' }],
    ['malformed recording code', { isrc: 'invalid' }],
    ['wrong duration', { seconds: 231 }],
    ['unavailable', { available: false }],
    ['wrong artist', { artist: 'Another singer' }],
    ['unconfirmed album', { album: 'Weekend fun' }],
    ['missing album', { album: '', library: true }],
  ] satisfies [string, Partial<Track>][])('holds %s for review', (_, changes) => {
    expect(one([{ ...album, ...changes }]).state).toBe('review')
  })

  it('normalizes codes and letter casing but does not conflate featured artists', () => {
    const song = { ...source, artist: 'Zoë;Sam', isrc: 'us-abc-23-12345' }
    const variant = {
      ...album,
      title: source.title + ' (feat. Sam)',
      artist: 'Zoe',
      isrc: 'USABC2312345',
    }
    expect(code(song)).toBe('USABC2312345')
    expect(one([variant], song).state).toBe('add')
    expect(one([variant], { ...song, artist: 'Zoë;Taylor' }).state).toBe('review')
  })

  it('allows suggestions for ambiguous releases without overriding hard conflicts', () => {
    expect(eligibleForSuggestion(source, { ...album, isrc: '', album: 'Another release' })).toBe(true)
    for (const blocked of [
      collection,
      { ...album, album: '' },
      { ...album, explicit: false },
      { ...album, version: 'Remix' },
      { ...album, available: false },
      { ...album, isrc: 'USZZZ0000000' },
    ]) {
      expect(eligibleForSuggestion(source, blocked)).toBe(false)
    }
  })

  it('shares identity only within the same service and never relies on generated row IDs', () => {
    const track = { ...source, isrc: '' }
    const sameService: Scope = ['local', 'Spotify', 'Spotify', 'GB']
    expect(one([track], track).state).toBe('review')
    expect(one([track], track, {}, sameService).state).toBe('add')
    const generated = { ...track, id: 'local-row-1' }
    expect(one([generated], generated, {}, sameService).state).toBe('review')
  })

  it('holds unlabeled off-album copies unless an artist credit or known edition confirms the release', () => {
    const surprise = { ...saved, album: 'Big Day Dances' }
    expect(one([surprise, album]).state).toBe('review')
    expect(one([{ ...surprise, albumArtist: source.artist }, album]).state).toBe('reuse')
    expect(one([{ ...saved, album: 'Epiphany Deluxe Edition' }, album]).state).toBe('reuse')
  })
  it('holds distinct remasters even if both releases report the same recording code', () => {
    expect(
      one([{ ...saved, album: 'Epiphany (2025 Remastered)', albumArtist: source.artist }], {
        ...source,
        album: 'Epiphany (2014 Remastered)',
      }).state,
    ).toBe('review')
  })
  it('holds ties, missing candidates and potential duplicates', () => {
    for (const tracks of [
      [],
      [album, { ...album, id: 'other' }],
      [album, { ...saved, isrc: '' }],
      [album, { ...collection, library: true }],
    ]) {
      expect(one(tracks).state).toBe('review')
    }
  })

  it('never re-adds a recording already on the playlist, even on a different release', () => {
    expect(one([saved, { ...collection, inPlaylist: true, library: true }]).state).toBe('present')
  })

  it('deduplicates multiple source entries across editions and replays idempotently', () => {
    const batch: Batch = {
      ...sample,
      source: [source, { ...source, id: 's2', album: 'Deluxe' }, source],
      destination: [album, { ...album, id: 'deluxe', album: 'Deluxe' }],
    }
    const rows = plan(batch)
    expect(rows.map((r) => r.state)).toEqual(['add', 'present', 'present'])
    expect(manifest(rows, batch.scope).append).toEqual(['album'])
    const after = plan({
      ...batch,
      destination: batch.destination.map((t) => ({ ...t, inPlaylist: true, library: true })),
    })
    expect(manifest(after, batch.scope).append).toEqual([])
  })
})

describe('remembered decisions', () => {
  const key = one([collection]).key
  const choices = { [key]: identity(collection) }
  it('replays exact choices and skips on the same user, service pair and storefront only', () => {
    expect(one([collection], source, choices)).toMatchObject({ state: 'add', remembered: true })
    expect(one([album], source, { [key]: 'skip' }).state).toBe('skip')
    for (const scope of [
      ['other', 'Spotify', 'Apple Music', 'US'],
      ['sample', 'Spotify', 'Apple Music', 'FR'],
      ['sample', 'Apple Music', 'Spotify', 'US'],
    ] satisfies Scope[]) {
      expect(one([collection], source, choices, scope)).toMatchObject({
        state: 'review',
        remembered: false,
      })
    }
    expect(one([collection], { ...source, version: 'Radio Edit' }, choices).remembered).toBe(false)
  })
  it('holds deleted, unavailable, changed and conflicting releases', () => {
    for (const dest of [
      [album],
      [{ ...collection, available: false }],
      [{ ...collection, explicit: false }],
      [collection, { ...album, inPlaylist: true, library: true }],
    ]) {
      expect(one(dest, source, choices)).toMatchObject({ state: 'review', remembered: true })
    }
  })
  it('reuses a previously confirmed release when it joins the library', () => {
    expect(one([{ ...collection, library: true }], source, choices).state).toBe('reuse')
  })
})

describe('deciding again without matching again', () => {
  const other = { ...album, id: 'other', album: 'Epiphany Deluxe' }
  // The first two songs are one recording, the third is only on a compilation and the fourth isn't there.
  const batch: Batch = {
    ...sample,
    source: [
      source,
      { ...source, id: 's-again', album: 'Epiphany Deluxe' },
      sample.source[1]!,
      sample.source[2]!,
      sample.source[3]!,
    ],
    destination: [
      album,
      other,
      { ...sample.destination[1]!, id: 'comp', compilation: true },
      sample.destination[3]!,
    ],
  }
  const [first = '', again = '', held = '', missing = '', listed = ''] = plan(batch).map((row) => row.key)
  const comp = identity(batch.destination[2]!)
  const steps: [string, Record<string, string>, string[]][] = [
    ['no choices', {}, ['add', 'present', 'review', 'review', 'present']],
    ['skip the first copy', { [first]: 'skip' }, ['skip', 'add', 'review', 'review', 'present']],
    [
      'skip both copies',
      { [first]: 'skip', [again]: 'skip' },
      ['skip', 'skip', 'review', 'review', 'present'],
    ],
    ['skip the second copy', { [again]: 'skip' }, ['add', 'skip', 'review', 'review', 'present']],
    [
      'choose another edition',
      { [first]: identity(other) },
      ['add', 'present', 'review', 'review', 'present'],
    ],
    ['choose a held release', { [held]: comp }, ['add', 'present', 'add', 'review', 'present']],
    ['skip a listed song', { [listed]: 'skip' }, ['add', 'present', 'review', 'review', 'skip']],
    [
      'choose releases that are gone',
      { [first]: 'gone', [missing]: 'gone', unrelated: 'skip' },
      ['review', 'add', 'review', 'review', 'present'],
    ],
    ['reset', {}, ['add', 'present', 'review', 'review', 'present']],
  ]

  it('gives the same rows as a fresh plan after every choice, in any order', () => {
    const before = structuredClone(batch)
    const decide = planner(batch)
    for (const [name, choices, states] of [...steps, ...steps.toReversed()]) {
      const rows = decide(choices)
      expect(rows, name).toStrictEqual(plan(batch, choices))
      expect(
        rows.map((row) => row.state),
        name,
      ).toEqual(states)
      expect(
        rows.map((row) => row.remembered),
        name,
      ).toEqual(rows.map((row) => row.key in choices))
      expect(manifest(rows, batch.scope), name).toStrictEqual(manifest(plan(batch, choices), batch.scope))
    }
    expect(batch).toStrictEqual(before)
  })

  it('explains repeats and lost releases from the latest choices only', () => {
    const decide = planner(batch)
    expect(decide({})[1]).toMatchObject({ reason: 'Repeated in source', track: { id: 'other' } })
    expect(decide({ [first]: 'skip' })[1]).toMatchObject({ reason: 'Recording and album match' })
    expect(decide({ [first]: 'gone' })[0]).toMatchObject({ reason: 'Saved release changed or disappeared' })
    expect(decide({ [held]: comp })[2]).toMatchObject({
      reason: 'Your saved choice',
      remembered: true,
      track: { id: 'comp' },
    })
    expect(decide({})[2]).toMatchObject({ state: 'review', remembered: false })
    expect(decide({})[2]).not.toHaveProperty('track')
  })
})

describe('file imports and chapter suggestions', () => {
  it('reads quoted CSV, escapes, CRLF, and multiline fields', () => {
    const csv =
      'Track URI,Track Name,Artist Name(s),Album Name,Duration (ms),Explicit,ISRC\r\nspotify:track:9,"Hi, ""you""",Zoë;Test,"Hello\nthere",92000,false,ZZABC1234567'
    expect(parseTracks(csv)[0]).toMatchObject({
      title: 'Hi, "you"',
      id: 'spotify:track:9',
      seconds: 92,
      album: 'Hello\nthere',
      explicit: false,
    })
  })
  it('handles UTF-16 desktop exports and time strings', async () => {
    const text = '\ufeffName\tArtist\tAlbum\tTime\rHello\tZoë\tHello\t1:32'
    const file = new Blob([new Uint16Array([...text].map((c) => c.charCodeAt(0)))])
    expect(parseTracks(await decodeFile(file), 'library')[0]).toMatchObject({
      artist: 'Zoë',
      seconds: 92,
      library: true,
    })
  })
  it('reads nested playlist, catalog and recognition result envelopes', () => {
    const item = {
      id: 'a',
      name: 'Song',
      album: { name: 'Comp', album_type: 'compilation' },
      artists: [{ name: 'A' }],
      external_ids: { isrc: source.isrc },
    }
    const result = parseTracks(JSON.stringify({ tracks: { items: [{ item }, { track: item }] } }))
    expect(result[0]).toStrictEqual(result[1])
    expect(result[0]).toMatchObject({
      title: 'Song',
      album: 'Comp',
      compilation: true,
      isrc: source.isrc,
    })
    const apple = {
      id: 'b',
      attributes: {
        name: 'Song',
        artistName: 'A',
        albumName: 'Album',
        durationInMillis: 92000,
        contentRating: 'clean',
      },
    }
    expect(parseTracks(JSON.stringify({ data: [apple] }), 'library')[0]).toMatchObject({
      id: 'b',
      library: true,
      seconds: 92,
      explicit: false,
    })
    const recognized = {
      tracks: [{ title: 'Song', artist: 'A', time: '1:23:45', score: 95, hits: 2 }],
      windows: [],
    }
    expect(parseTracks(JSON.stringify(recognized))[0]).toMatchObject({ time: '1:23:45', seconds: null })
  })
  it('rejects truncated responses, malformed durations, bad flags and duplicate destination IDs', () => {
    for (const raw of [
      '',
      'https://example.org/set',
      'title,artist\n"abc,A',
      'title,artist\nSong,Artist,Extra',
      JSON.stringify({ items: [source], next: 'page2' }),
      JSON.stringify([{ ...source, seconds: 'NaN' }]),
      JSON.stringify([{ ...source, explicit: 'maybe' }]),
      JSON.stringify([source, source]),
    ]) {
      expect(() => parseTracks(raw, 'catalog')).toThrow()
    }
  })
  it('accepts numbered tracklists and suggests from two distinct nearby releases only', () => {
    const tracks = parseTracks(
      '1. [00:00] The Orb — Little Fluffy Clouds\n04:12 Zoë – Hello\n09:05 Air - All I Need',
    )
    expect(tracks[0]).toMatchObject({ artist: 'The Orb', time: '00:00' })
    const rows = tracks.map((track, i) => ({
      ...one([album]),
      song: track,
      track: { ...track, playlists: i === 1 ? [] : ['After dark'] },
    }))
    expect(suggest(rows, 1)).toStrictEqual({
      playlist: 'After dark',
      neighbors: ['Little Fluffy Clouds', 'All I Need'],
    })
    expect(suggest([rows[0]!, rows[1]!, rows[0]!], 1)).toBeNull()
    expect(manifest(rows, ['local', 'DJ set', 'Apple Music', 'US']).audit[1]).toMatchObject({
      timestamp: '04:12',
      suggestion: { playlist: 'After dark' },
    })
  })
})
