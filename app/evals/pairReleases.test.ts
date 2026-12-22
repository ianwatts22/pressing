import { expect, it } from 'vitest'
import { gold } from './cases'
import { planPair, verifiedCandidate } from '../engine/pairSync'

const supports = (format: string) => /^(?:spotify-|apple-|normalized$)/.test(format)
const inputs = gold.filter(
  ({ input, metadata }) =>
    supports(metadata.sourceFormat) &&
    supports(metadata.destinationFormat) &&
    !input.prior.length &&
    !input.candidates.some((t) => t.library || t.inPlaylist),
)

it('measures playlist candidate selection on synthetic catalog-only release cases', () => {
  let selected = 0,
    possible = 0
  for (const { input, expected, id } of inputs) {
    if (expected.targetId) possible++
    const pick = verifiedCandidate(input.source, input.candidates)
    const reverse = verifiedCandidate(input.source, [...input.candidates].reverse())
    expect.soft(reverse?.id, id).toEqual(pick?.id)
    if (!pick) continue
    expect.soft(pick.id, id).toEqual(expected.targetId)
    if (pick.id === expected.targetId) selected++
  }
  expect(inputs.length).toBe(81)
  expect(possible).toBe(28)
  expect(selected).toBeGreaterThanOrEqual(22)
})

it('rejects deliberately conflicting variants of every selected release', () => {
  for (const {
    input: { source, candidates },
    id,
  } of inputs) {
    const selected = verifiedCandidate(source, candidates)
    if (!selected) continue
    for (const patch of [
      { isrc: '' },
      { title: selected.title + ' - Radio Edit' },
      { title: selected.title + ' (Live)' },
      { artist: selected.artist + ';New Speaker' },
      { available: false },
      { isrc: 'ZZQAA2600123' },
      { seconds: source.seconds! - 5 },
      { explicit: !selected.explicit },
      { album: 'Compilation Hits', compilation: true, albumArtist: 'Various Artists' },
      { version: 'Mashup' },
      { artist: 'Other Name' },
      { title: selected.title + ' (feat. New Speaker)' },
    ])
      expect
        .soft(verifiedCandidate(source, [{ ...selected, ...patch }]), id + ' ' + JSON.stringify(patch))
        .toBeUndefined()
  }
})
it('converges in both directions without a second catalog lookup', async () => {
  for (const {
    input: { source, candidates },
    id,
  } of inputs) {
    const pick = verifiedCandidate(source, candidates)
    for (const side of ['apple', 'spotify'] as const) {
      const lists = side === 'apple' ? { apple: [], spotify: [source] } : { apple: [source], spotify: [] }
      const plan = await planPair(lists, async () => candidates)
      expect(plan.additions[side], id).toEqual(pick ? [pick] : [])
      if (!pick) continue
      const again = await planPair({ ...lists, [side]: [pick] }, async () => {
        throw Error('Repeated lookup ' + id)
      })
      expect(again, id).toMatchObject({ held: 0, shared: 1, additions: { apple: [], spotify: [] } })
    }
  }
})
