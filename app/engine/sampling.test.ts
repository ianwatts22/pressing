import { expect, it } from 'vitest'
import { reviewSample } from './sampling'
import { demo } from './sample'
import { audit } from './audit'

it('bounds each outcome independently and keeps private playlist metadata out of review samples', () => {
  const track = { ...demo().source[0]!, playlists: ['My private collection'], time: 'private timestamp' }
  const copies = Array.from({ length: 150 }, (_, i) => ({ ...track, id: String(i) }))
  const report = audit([...copies, demo().source[1]!], [track])
  const sample = reviewSample(report)
  expect(sample.decisions).toHaveLength(51)
  expect(sample.decisions.filter((row) => row.prediction.status === 'missing')).toHaveLength(1)
  expect(sample.decisions.every((row) => row.review === null)).toBe(true)
  expect(JSON.stringify(sample)).not.toContain('private')
  expect(reviewSample(report)).toEqual(sample)
})
