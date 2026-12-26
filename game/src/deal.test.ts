import { expect, it } from 'vitest'
import { dealFirst, draw } from './deal'
import type { Song, Track } from './game'

const tracks = (n: number): Track[] =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i),
    from: 'deezer',
    title: 'T' + i,
    artist: 'A',
    by: ['a'],
  }))
const dated = (unsure?: Song['unsure']) => async (track: Track) => ({ ...track, year: 2000, unsure })

it('finds a playable song behind a long run of unavailable ones', async () => {
  const { card, used } = await draw(tracks(20), async (track) =>
    Number(track.id) < 15 ? undefined : { ...track, year: 2000 },
  )
  expect([card?.id, used]).toEqual(['15', 16])
})

it('starts a game when every song only has an upload date, keeping the spare songs', async () => {
  const { first, deck } = await dealFirst(tracks(30), 3, dated('upload'))
  expect(first).toHaveLength(3)
  expect(deck).toHaveLength(27)
})

it('prefers starting cards with a reliable year', async () => {
  const { first, deck } = await dealFirst(tracks(10), 2, async (track) => ({
    ...track,
    year: 2000,
    unsure: Number(track.id) % 2 ? undefined : 'reissue',
  }))
  expect(first.map((song) => song.id)).toEqual(['1', '3'])
  expect(deck).toHaveLength(8)
})

it('reports a lost connection instead of using up the deck', async () => {
  await expect(draw(tracks(3), () => Promise.reject(Error('offline')))).rejects.toThrow('offline')
})
