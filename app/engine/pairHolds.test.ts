import { expect, it } from 'vitest'
import { demo } from './sample'
import { holdExamples } from './pairHolds'
import { planPair } from './pairSync'

it('keeps source positions and puts catalog misses ahead of incomplete and overlapping entries', async () => {
  const [a, b, c] = demo().source
  const lists = { apple: [a!, { ...b!, isrc: '' }, c!], spotify: [{ ...a!, seconds: 310 }] }
  const { holds } = await planPair(lists, async () => [])
  const report = holdExamples(lists, holds)
  expect(report).toMatchObject({
    total: 4,
    rows: [
      { from: 'apple', position: 3, title: c!.title },
      { from: 'apple', position: 2, reason: 'Missing recording code' },
      { from: 'apple', position: 1, reason: 'Recording code matches, details differ' },
      { from: 'spotify', position: 1, reason: 'Recording code matches, details differ' },
    ],
  })
  expect(holdExamples(lists, [])).toBeNull()
  expect(
    holdExamples(
      lists,
      holds.map((h) => ({ ...h, count: h.count + 1 })),
    ),
  ).toBeNull()
})
it('never guesses a reason when multiple catalog failures are possible', () => {
  const [a, b] = demo().source
  const report = holdExamples({ apple: [a!, b!], spotify: [] }, [
    { side: 'spotify', reason: 'Rating conflict', count: 1 },
    { side: 'spotify', reason: 'Credits differ', count: 1 },
  ])
  expect(report?.rows.map((t) => t.reason)).toEqual(['Catalog review', 'Catalog review'])
})
it('caps the response without exposing provider ids or empty extra rows', async () => {
  const song = { ...demo().source[0]!, isrc: '', title: 'a'.repeat(500) }
  const lists = { apple: Array(101).fill(song), spotify: [] }
  const { holds } = await planPair(lists, async () => [])
  const report = holdExamples(lists, holds)
  expect(report?.total).toBe(101)
  expect(report?.rows).toHaveLength(100)
  expect(report?.rows[0]?.title).toHaveLength(180)
  expect(report?.rows[0]).not.toHaveProperty('id')
})

it('never infers a per-track reason from truncated counts or returns partial emoji', () => {
  const title = 'x'.repeat(179) + '🌍'
  const artist = 'y'.repeat(119) + '🎵'
  const lists = { apple: [{ ...demo().source[0]!, title, artist, album: artist }], spotify: [] }
  expect(
    holdExamples(lists, [{ side: 'spotify', count: 1, reason: 'Rating conflict' }])?.rows[0],
  ).toMatchObject({ title, artist, album: artist, reason: 'Catalog review' })
})
