import { expect, it } from 'vitest'
import { cloudTracks, planCloudSync } from '../engine/soundcloudSync'
import { initialLists, preview, readFixtures, simulate } from '../src/personal/cloudDemo/fixtures'

it.each(['Spotify', 'Apple Music'] as const)(
  'appends only missing %s tracks in order and checks again without duplicates',
  async (partner) => {
    const data = await readFixtures()
    const lists = initialLists(data, 0)
    const before = lists[partner].map((t) => t.id)
    const changes = preview(data, lists, 'SoundCloud', partner, {})
    expect(changes.map((r) => r.state)).toEqual([
      'present',
      'add',
      'add',
      'review',
      'review',
      'unmatched',
      'add',
      'repeat',
    ])
    expect(changes[1]?.pick?.library).toBe(true)
    expect(changes[2]?.song.artist).toBe('Arlo Coast')
    expect(changes[4]?.reason).toBe('Compilation only')
    const { updated, added } = simulate(data, lists, 'SoundCloud', partner, {})
    expect(added).toBe(3)
    expect(updated[partner].map((t) => t.id)).toEqual([
      ...before,
      ...[1, 2, 6].map((i) => data[partner][i]!.id),
    ])
    expect(lists[partner].map((t) => t.id)).toEqual(before)
    expect(updated.SoundCloud).toEqual(lists.SoundCloud)
    expect(simulate(data, updated, 'SoundCloud', partner, {}).added).toBe(0)
    const choices = Object.fromEntries([3, 4].map((i) => [lists.SoundCloud[i]!.id, data[partner][i]!.id]))
    const reviewed = simulate(data, updated, 'SoundCloud', partner, choices)
    expect(reviewed.added).toBe(2)
    expect(simulate(data, reviewed.updated, 'SoundCloud', partner, choices).added).toBe(0)
    expect(simulate(data, reviewed.updated, 'SoundCloud', partner, {}).added).toBe(0)
  },
)

it.each(['Spotify', 'Apple Music'] as const)(
  'checks %s additions against existing SoundCloud uploads',
  async (partner) => {
    const data = await readFixtures()
    const lists = initialLists(data, 0)
    const { updated, added } = simulate(data, lists, partner, 'SoundCloud', {})
    expect(added).toBe(1)
    expect(updated.SoundCloud.at(-1)?.id).toBe(data.uploads[9]!.id)
    expect(simulate(data, updated, partner, 'SoundCloud', {}).added).toBe(0)
    expect(updated[partner]).toEqual(lists[partner])
  },
)

it('does not trust an uploader credit, a preview, a dub or an unavailable upload even when selected', async () => {
  const data = await readFixtures()
  const lists = initialLists(data, 1)
  const choices = Object.fromEntries([5, 7, 8].map((i) => [data.uploads[i]!.id, data.Spotify[i]!.id]))
  expect(data.uploads[8]).toMatchObject({ artist: '', uploader: 'Channel 07' })
  const rows = preview(data, lists, 'SoundCloud', 'Spotify', choices)
  expect(rows.slice(0, 3).map((r) => r.state)).toEqual(['unmatched', 'unmatched', 'unmatched'])
  expect(rows[3]?.reason).toBe('Possible existing copy')
  expect(rows[3]?.options?.[0]?.inPlaylist).toBe(true)
})

it('holds ambiguous editions, length and credit conflicts, with or without a recording code', async () => {
  const data = await readFixtures()
  const song = data.uploads[0]!
  const other = data.Spotify[0]!
  const batch = {
    name: 'Test',
    source: [song],
    scope: ['test', 'SoundCloud', 'Spotify', 'US'] as [string, string, string, string],
  }
  const second = { ...other, id: 'two' }
  expect(
    planCloudSync({ ...batch, destination: [other, { ...second, explicit: true, library: true }] })[0]?.state,
  ).toBe('review')
  for (const candidate of [
    { ...other, seconds: 0 },
    { ...other, seconds: 999 },
    { ...other, artist: 'Other' },
    { ...other, available: false },
    { ...other, isrc: 'ZZPTS2604000' },
  ]) {
    expect(planCloudSync({ ...batch, destination: [candidate] }, { [song.id]: candidate.id })[0]?.state).toBe(
      'unmatched',
    )
  }
  expect(planCloudSync({ ...batch, destination: [other, { ...second, library: true }] })[0]?.pick?.id).toBe(
    'two',
  )
  expect(
    planCloudSync({ ...batch, source: [song, { ...song, id: 'other upload' }], destination: [other] }).map(
      (t) => t.state,
    ),
  ).toEqual(['add', 'repeat'])
})

it('rejects incomplete and rate-limited reads instead of interpreting them as empty', () => {
  expect(cloudTracks({ rows: [] }, 0)).toEqual([])
  expect(() => cloudTracks({ rows: [] }, 1)).toThrow('Incomplete')
  expect(() => cloudTracks({ rows: [], partial: true })).toThrow('Incomplete')
  expect(() => cloudTracks({ error: 'Wait', retryAt: 500 })).toThrow('Wait')
  expect(() => cloudTracks({ rows: [{ urn: 'soundcloud:playlists:1', title: 'Wrong' }] })).toThrow('Invalid')
})

it.each(['Spotify', 'Apple Music'] as const)(
  'reviews a compilation from %s and explains preview-only uploads',
  async (partner) => {
    const data = await readFixtures()
    const morning = initialLists(data, 2)
    const review = preview(data, morning, partner, 'SoundCloud', {}).at(-1)
    expect(review).toMatchObject({ state: 'review', reason: 'Source is a compilation' })
    const chosen = { [review!.song.id]: data.uploads[4]!.id }
    expect(preview(data, morning, partner, 'SoundCloud', chosen).at(-1)?.state).toBe('add')
    const night = initialLists(data, 0)
    expect(preview(data, night, partner, 'SoundCloud', {})[1]).toMatchObject({
      state: 'unmatched',
      reason: 'Destination unavailable or preview only',
    })
  },
)

it('adds two distinct versions sharing an ISRC on the first run and neither on the second', async () => {
  const data = await readFixtures()
  const base = data.uploads[0]!
  const target = data.Spotify[0]!
  const dub = { ...base, id: 'soundcloud:tracks:9123', title: base.title + ' (Dub)' }
  const pair = { SoundCloud: [base, dub], Spotify: [], 'Apple Music': [] }
  const catalog = { ...data, Spotify: [target, { ...target, id: 'dub', title: dub.title }] }
  const first = simulate(catalog, pair, 'SoundCloud', 'Spotify', {})
  expect(first.updated.Spotify.map((t) => t.id)).toEqual([target.id, 'dub'])
  expect(simulate(catalog, first.updated, 'SoundCloud', 'Spotify', {}).added).toBe(0)
})
