import { it, expect } from 'vitest'
import { comparePlaylists } from './consolidateComparison'
import { demo } from './sample'

const song = demo().source[0]!
const copy = { ...song, id: 'apple' }
const another = demo().destination[1]!

it('matches occurrences in both directions without hiding repeats or unrelated additions', () => {
  const comparison = comparePlaylists([song, song], [another, copy], false)
  expect(comparison).toEqual({
    matched: 1,
    spotify: [{ track: song, position: 2, review: true }],
    apple: [{ track: another, position: 1, review: false }],
  })
})

it('holds changed editions, same-code conflicts and uncertain metadata for review', () => {
  for (const difference of [
    { album: 'Various Hits' },
    { version: 'Live' },
    { explicit: !song.explicit },
    { seconds: null },
    { isrc: '' },
    { available: false },
  ]) {
    const comparison = comparePlaylists([song], [{ ...copy, ...difference }], false)
    expect(comparison.matched).toBe(0)
    expect(comparison.apple[0]?.review).toBe(true)
    expect(comparison.spotify[0]?.review).toBe(true)
  }
})

it('holds every difference when either playlist is incomplete', () => {
  const comparison = comparePlaylists([song], [another], true)
  expect(comparison.apple[0]?.review).toBe(true)
  expect(comparison.spotify[0]?.review).toBe(true)
})
