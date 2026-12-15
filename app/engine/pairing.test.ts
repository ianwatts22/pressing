import { expect, it } from 'vitest'
import { comparePair, suggestPairs } from './pairing'
import { demo } from './sample'

const lists = (...names: string[]) => names.map((name, i) => ({ id: String(i), name }))

it('suggests unique normalized names first and transfer copies second', () => {
  const apple = lists('Dawn (transfer)', '  Café  Del MAR', 'Spring 2024')
  const spotify = lists('Cafe\u0301 del mar ', 'dawn', 'Spring 2025')
  expect(suggestPairs(apple, spotify)).toEqual([
    { apple: apple[1], spotify: spotify[0], exact: true },
    { apple: apple[0], spotify: spotify[1], exact: false },
  ])
})

it('skips ambiguous names on either side, blanks and differing punctuation or versions', () => {
  const apple = lists('Set', 'set (transfer)', 'Vibes', ' ', 'Set 2 (live)', '(transfer)', 'Up!', '🌅')
  const spotify = lists('Set', 'Vibes', 'VIBES', ' ', 'Set 2', '(transfer)', 'Up', '🌄')
  expect(suggestPairs(apple, spotify)).toEqual([])
  expect(suggestPairs(spotify, apple)).toEqual([])
})

it('counts repeated recordings once per occurrence and keeps unreadable entries in totals', () => {
  const song = demo().source[0]!
  expect(comparePair({ tracks: [song, song], skipped: 1 }, { tracks: [song], skipped: 0 })).toEqual({
    apple: 3,
    spotify: 1,
    skipped: 1,
    matched: 1,
  })
  expect(
    comparePair({ tracks: [song], skipped: 0 }, { tracks: [{ ...song, isrc: '' }], skipped: 0 }).matched,
  ).toBe(0)
})

it('finds uniquely renamed playlists by recording overlap and preserves occurrence counts', () => {
  const tracks = demo().source
  const apple = { id: 'a', name: 'After Hours', tracks: tracks.slice(0, 4) }
  const spotify = { id: 's', name: 'The drive', tracks: tracks.slice(1, 5) }
  expect(suggestPairs([apple], [{ id: 'other', name: apple.name }, spotify])).toEqual([
    { apple, spotify, exact: false, evidence: 'recordings', matched: 3 },
  ])
  expect(suggestPairs([apple], [spotify, { ...spotify, id: 'copy' }])).toEqual([])
  expect(suggestPairs([apple], [{ ...spotify, count: 20 }])).toEqual([])
  expect(suggestPairs([apple], [{ ...spotify, tracks: tracks.slice(1, 6) }])).toEqual([])
  expect(suggestPairs([apple], [{ ...spotify, tracks: tracks.slice(5), name: apple.name }])).toEqual([])
  const repeated = Array.from({ length: 5 }, () => ({ ...tracks[0]! }))
  expect(suggestPairs([{ ...apple, tracks: repeated }], [{ ...spotify, tracks: repeated }])).toEqual([])
  for (const change of [{ explicit: !tracks[1]!.explicit }, { seconds: 3 }, { available: false }]) {
    expect(
      suggestPairs([apple], [{ ...spotify, tracks: [{ ...tracks[1]!, ...change }, ...tracks.slice(2, 5)] }]),
    ).toEqual([])
  }
})

it('orders equally named candidates by relative size and only aligns internal separators', () => {
  const a = lists('First', 'Second', 'Very-long playlist', 'Set #4', 'Room 2')
  const b = lists('First', 'Second', 'Very long playlist', 'Set #5', 'Room 3')
  const apple = a.map((t) => ({ ...t, count: 100 }))
  const spotify = b.map((t, i) => ({ ...t, count: i === 0 ? 20 : 100 }))
  const pairs = suggestPairs(apple, spotify)
  expect(pairs.map((p) => p.apple.name)).toEqual(['Second', 'First', 'Very-long playlist'])
  expect(pairs.at(-1)?.evidence).toBe('format')
  expect(suggestPairs(lists('Deep-house', 'Deep house'), lists('Deep house'))).toEqual([])
  expect(
    suggestPairs(
      [
        { id: 'id', name: 'Foo' },
        { id: 'id', name: 'Bar' },
      ],
      lists('Foo', 'Bar'),
    ),
  ).toEqual([])
})
