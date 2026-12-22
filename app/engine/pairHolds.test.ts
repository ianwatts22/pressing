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

it('retries just temporary misses across both destinations and reports the actual reason for each position', async () => {
  const songs = demo().source
  const lists = { apple: songs.slice(0, 6), spotify: songs.slice(6) }
  const temporary = [songs[2], songs[9]]
  const initial = await planPair(lists, async (_, t) =>
    temporary.includes(t) ? [] : [{ ...t, explicit: !t.explicit }],
  )
  expect(initial.catalog).toBeDefined()
  expect(
    holdExamples(lists, initial.holds, initial.catalog)?.rows.find(
      (t) => t.from === 'apple' && t.position === 3,
    )?.reason,
  ).toEqual('No complete catalog result')
  const requested: string[] = []
  const retried = await planPair(
    lists,
    async (_, t) => {
      requested.push(t.id)
      return [{ ...t, id: 'dest-' + t.id }]
    },
    40,
    0,
    initial,
  )
  expect(requested).toEqual([songs[9]!.id, songs[2]!.id])
  expect(retried.additions.apple).toHaveLength(1)
  expect(retried.additions.spotify).toHaveLength(1)
  expect(retried.held).toBe(10)
  expect(retried.reasons).toEqual({ 'Rating conflict': 10 })
  expect(retried.catalog?.apple).toHaveLength(5)
  expect(retried.catalog?.spotify).toHaveLength(5)
})
it('does not trust incomplete ordered evidence, including legacy aggregate-only counts', async () => {
  const lists = { apple: demo().source.slice(0, 2), spotify: [] }
  const holds = [{ side: 'spotify' as const, count: 2, reason: 'Rating conflict' }]
  for (const catalog of [
    undefined,
    { apple: [], spotify: ['Rating conflict'] },
    { apple: [], spotify: ['Credits differ', 'Rating conflict'] },
  ]) {
    let count = 0
    const result = await planPair(
      lists,
      async () => {
        count++
        return []
      },
      40,
      0,
      { holds, catalog },
    )
    expect(count).toBe(2)
    expect(result.reasons).toEqual({ 'No complete catalog result': 2 })
    expect(holdExamples(lists, holds, catalog)?.rows.map((r) => r.reason)).toEqual([
      'Catalog review',
      'Catalog review',
    ])
  }
})
it('keeps the continuation cursor behind every deferred entry on a selective retry', async () => {
  const lists = { apple: demo().source.slice(0, 5), spotify: [] }
  const initial = await planPair(lists, async (_, t) =>
    t === lists.apple[4] ? [{ ...t, explicit: !t.explicit }] : [],
  )
  const result = await planPair(lists, async () => [], 2, 0, initial)
  expect(result.cursor).toBe(2)
  expect(result.backlog).toBe(2)
  expect(result.catalog).toBeUndefined()
})
