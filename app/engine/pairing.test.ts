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
