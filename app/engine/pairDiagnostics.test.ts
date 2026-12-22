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
