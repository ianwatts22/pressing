import { expect, it } from 'vitest'
import { demo } from './sample'
import { pairDiagnostics } from './pairDiagnostics'
it('breaks down unmatched entries without confusing repeats for missed songs or returning titles', () => {
  const [a, b, c, d] = demo().source as [
    import('./types').Track,
    import('./types').Track,
    import('./types').Track,
    import('./types').Track,
  ]
  const report = pairDiagnostics({
    apple: [a, a, b, c, d],
    spotify: [a, { ...b, isrc: 'USAAB1234567' }, { ...c, seconds: c.seconds! + 20 }, { ...d, isrc: '' }],
  })
  expect(report.apple).toEqual({
    entries: 5,
    covered: 1,
    repeats: 1,
    remaining: { 'sameTitle-aligned': 2, 'sameCode-duration': 1 },
  })
  expect(report.spotify.remaining).toEqual({
    'sameTitle-aligned': 1,
    'sameCode-duration': 1,
    'noCode-aligned': 1,
  })
  expect(JSON.stringify(report)).not.toContain(a.title)
})

it('only marks lookup-eligible instances as seen and distinguishes missing rating evidence', () => {
  const [a, b] = demo().source
  const report = pairDiagnostics({
    apple: [{ ...a!, available: false }, a!, a!, b!],
    spotify: [{ ...b!, explicit: null }],
  })
  expect(report.apple.remaining).toEqual({ incomplete: 1, lookup: 1, repeat: 1, 'sameCode-ratingMissing': 1 })
  expect(report.spotify.remaining).toEqual({ 'sameCode-ratingMissing': 1 })
})

it('surfaces missing Apple ratings opposite explicit recordings', () => {
  const a = demo().source[0]!
  expect(
    pairDiagnostics({ apple: [{ ...a, explicit: null }], spotify: [{ ...a, explicit: true }] }).apple
      .remaining,
  ).toEqual({ 'sameCode-ratingMissing': 1 })
})

it('quantifies code-only coverage and evidence gaps without emitting account metadata', () => {
  const a = demo().source[0]!
  const b = { ...a, artist: 'Different headliner' }
  const report = pairDiagnostics({ apple: [a], spotify: [b] })
  expect(report.codePairs).toBe(1)
  expect(report.apple.covered).toBe(0)
  expect(Object.values(report.gaps)).toEqual([1])
  for (const detail of [a.title, a.artist, a.isrc, b.artist])
    expect(JSON.stringify(report)).not.toContain(detail)
})

it('reserves the verified occurrence before assessing code-only alternatives in either order', () => {
  const a = demo().source[0]!
  const b = { ...a, artist: 'Another group' }
  for (const apple of [
    [a, b],
    [b, a],
  ]) {
    expect(pairDiagnostics({ apple, spotify: [a] })).toMatchObject({
      codePairs: 1,
      apple: { covered: 1 },
      gaps: {},
    })
  }
})
it('distinguishes release-date disagreement from disc or position disagreement without a barcode', () => {
  const a = { ...demo().source[0]!, releaseSlot: '2025-01-01/1/2' }
  const gaps = (releaseSlot: string) =>
    Object.keys(
      pairDiagnostics({ apple: [a], spotify: [{ ...a, releaseSlot, artist: 'Someone Else' }] }).gaps,
    )[0]
  expect(gaps('2026-01-01/1/2')).toContain('/date/')
  expect(gaps('2026-01-01/2/2')).toContain('/differentSlot/')
})
