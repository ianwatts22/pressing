import { it, expect } from 'vitest'
import { assess, type Observation } from '../engine/setEvidence'
import { benchmark } from './djAudio.ts'

const fixture = { id: 'set', name: 'Test', setSeconds: 180, starts: [0, 60, 120], gaps: [120] }
const pilot = [
  { videoId: 'set', start: 0, offset: 15, group: 'control', expected: 'One — Pinned' },
  { videoId: 'set', start: 60, offset: 75, group: 'conflict' },
  { videoId: 'set', start: 120, offset: 135, group: 'unknown' },
]
const analysis = assess(
  '00:00 One - Changed\n01:00 Two - Main\n02:00 ID - ID',
  [{ url: 'link', title: 'Alternate', text: '01:00 Two - Other' }],
  181,
)
const observations: Observation[] = [
  { provider: 'audd', start: 0, offset: 15, artist: 'One', title: 'Pinned' },
  { provider: 'audd', start: 60, offset: 75, artist: 'Two', title: 'Other' },
  { provider: 'audd', start: 120, offset: 135, artist: '', title: '' },
]
const saved = { id: 'set', analysis, observations }

it('uses fixed controls and keeps alternate agreement separate from resolving an ID', () => {
  const result = benchmark([fixture], pilot, [saved])
  expect(result.complete).toBe(true)
  expect(result.totals).toMatchObject({
    eligible: 3,
    windows: 3,
    checks: 3,
    hits: 2,
    controls: 1,
    agreements: 1,
    conflicts: 1,
    primary: 0,
    alternate: 1,
    unknown: 1,
    newLeads: 0,
    unknownMiss: 1,
    remaining: 0,
    estimatedPilotUsd: { total: 0.015, perTrack: 0.005, perSetHour: 0.3 },
  })
  expect(JSON.stringify(result)).not.toContain('Pinned')
})

it('separates unrelated observation offsets and untested sets from no-matches', () => {
  const extra = { id: 'extra', name: 'No checks', setSeconds: 120, starts: [0], gaps: [] }
  const extraData = { id: 'extra', analysis: assess('00:00 Artist - Track', [], 120), observations: [] }
  const result = benchmark([fixture, extra], pilot, [
    { ...saved, observations: observations.map((o) => (o.start === 60 ? { ...o, offset: 80 } : o)) },
    extraData,
  ])
  expect(result.complete).toBe(false)
  expect(result.totals).toMatchObject({
    eligible: 4,
    checks: 2,
    hits: 1,
    remaining: 1,
    conflicts: 0,
    estimatedPilotUsd: { total: 0.01, perTrack: 0.0025, perSetHour: 0.12 },
    estimatedRemainingUsd: { total: 0.005 },
  })
})

it('refuses expired, shifted or duplicated evidence', () => {
  expect(() => benchmark([fixture], pilot, [])).toThrow(/expired/)
  expect(() => benchmark([{ ...fixture, setSeconds: 300 }], pilot, [saved])).toThrow(/timeline/)
  expect(() =>
    benchmark([fixture], pilot, [{ ...saved, observations: [...observations, ...observations] }]),
  ).toThrow(/Duplicate/)
  expect(() => benchmark([fixture], [...pilot, ...pilot], [saved])).toThrow(/fixtures/)
})
