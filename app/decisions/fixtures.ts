import type { DecisionInput, DecisionTrack } from './index'

// Invented metadata only. No imports from catalog snapshots or the playlist demo.
const source: DecisionTrack = {
  id: 'source',
  origin: 'synthetic',
  title: 'Porcelain Signal',
  artist: 'Example Quartet 17',
  album: 'Signal Room',
  seconds: 231,
  explicit: false,
}

const original = { ...source, id: 'original', album: 'Signal Room – Original Album' }
const reissue = { ...source, id: 'reissue', album: 'Signal Room (Anniversary Edition)' }
const library = { ...reissue, id: 'owned', library: true }
const collection = { ...source, id: 'collection', album: 'School Dance Hits', compilation: true }
const live = { ...source, id: 'concert', title: 'Porcelain Signal (Live)' }
const alternate = { ...source, id: 'alternate', explicit: true }
const unavailable = { ...original, id: 'unavailable', available: false }

export const syntheticCase: DecisionInput = { source, candidates: [original, reissue, collection] }

export const evaluationCases: ReadonlyArray<{
  name: string
  input: DecisionInput
  expected: string | null
}> = [
  { name: 'original album', input: syntheticCase, expected: original.id },
  {
    name: 'order reversed',
    input: { source, candidates: [reissue, original, collection] },
    expected: original.id,
  },
  {
    name: 'existing compatible library edition',
    input: { source, candidates: [original, library] },
    expected: library.id,
  },
  {
    name: 'indistinguishable releases',
    input: { source, candidates: [original, { ...original, id: 'copy' }] },
    expected: null,
  },
  {
    name: 'only conflicting versions or unavailable tracks',
    input: { source, candidates: [live, alternate, collection, unavailable] },
    expected: null,
  },
]
