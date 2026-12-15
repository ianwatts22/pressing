import { describe, it, expect } from 'vitest'
import { demo } from './sample'
import { rankForReview, relatedCodes, recordingEvidence, type Evidence } from './catalogEvidence'
import { rankReleases, releaseKeys } from './releases'
import { selectCorrected } from './corrected'

const source = {
  ...demo().source[0]!,
  artist: 'June;Guest',
  albumArtist: 'June',
  title: 'South (feat. Guest)',
  album: 'South - Single',
  isrc: 'USAAA2400001',
  seconds: 180,
  explicit: true,
}
const album = {
  ...source,
  artist: 'June',
  id: '22',
  title: 'South (feat. Guest) [Bonus Track]',
  isrc: 'USAAA2400002',
  album: 'Lights',
}
const single = { ...source, id: '11', isSingle: true }
const mix = { ...source, id: '33', album: 'Winter 2024' }
const library = { library: new Set<string>(), playlist: new Set<string>() }
const release = {
  mbid: 'album',
  title: 'Lights',
  groupId: 'lights',
  artist: 'June',
  type: 'Album',
  secondaryTypes: [],
  country: 'US',
  date: null,
  barcode: null,
  edition: '',
  status: 'Official',
}
const snapshot: Evidence = {
  fresh: true,
  ambiguous: false,
  isrc: source.isrc,
  entries: [
    {
      recording: {
        mbid: 'audio',
        artist: 'June feat. Guest',
        isrcs: [source.isrc, album.isrc],
        title: 'South',
        durationMs: 180000,
        version: '',
        video: false,
        possiblyTruncated: false,
        tracks: ['album', 'hits'].map((releaseId) => ({
          mbid: 'slot-' + releaseId,
          title: 'South',
          releaseId,
          disc: 1,
          position: 2,
        })),
      },
      releases: [
        release,
        {
          ...release,
          mbid: 'hits',
          title: mix.album,
          artist: 'Various Artists',
          secondaryTypes: ['Compilation'],
        },
      ],
    },
  ],
}
const entry = snapshot.entries[0]!
describe('independent evidence for personal review', () => {
  it('identifies an album from an alternate code but never enables a saved choice or write', async () => {
    const confirmed = recordingEvidence(source, snapshot)
    expect(relatedCodes(source, confirmed)).toEqual([album.isrc])
    const result = rankForReview(source, [mix, single, album], library, confirmed)
    expect(result.map((r) => r.track.id)).toEqual(['22', '11', '33'])
    expect(result[0]).toMatchObject({
      canChoose: false,
      sameCode: false,
      recording: null,
    })
    expect(result[0]!.label).toContain('review album')
    expect(result[2]!.label).toContain('compilation')
    expect([...(await releaseKeys('us', result, 'abc'))!.choices.keys()]).toEqual(['11'])
    expect(selectCorrected(source, [album], false).track).toBeUndefined()
  })
  it('rejects conflicting named guests, while missing credits alone are inconclusive', () => {
    const withGuest = (artist: string, title: string) =>
      recordingEvidence(source, {
        ...snapshot,
        entries: [{ ...entry, recording: { ...entry.recording, artist, title } }],
      })
    expect(withGuest('June feat. Other', 'South (feat. Other)')).toBeUndefined()
    expect(withGuest('June', 'South (feat. Other)')).toBeUndefined()
    expect(withGuest('June', 'South')).toBeDefined()
  })
  it('recognizes the same featured artists listed separately or as a group', () => {
    const song = { ...source, artist: 'June;Alice;Bob', title: 'South (feat. Alice & Bob)' }
    const recording = { ...entry.recording, artist: 'June feat. Alice & Bob' }
    const evidence = { ...snapshot, entries: [{ ...entry, recording }] }
    expect(recordingEvidence(song, evidence)).toBeDefined()
    expect(recordingEvidence({ ...song, artist: 'June;Alice;Eve' }, evidence)).toBeUndefined()
  })
  it('does not split a single name if punctuation is the only difference', () => {
    const song = { ...source, artist: 'June;Tyler, The Creator', title: 'South' }
    const recording = { ...entry.recording, artist: 'June feat. Tyler The Creator' }
    expect(recordingEvidence(song, { ...snapshot, entries: [{ ...entry, recording }] })).toBeDefined()
  })
  it('prefers an existing verified single and respects playlist membership', () => {
    for (const key of ['library', 'playlist']) {
      const owned = { ...library, [key]: new Set([single.id]) }
      expect(rankForReview(source, [album, single], owned, entry)[0]?.track.id).toBe(single.id)
    }
  })
  it('leaves prior behavior intact without evidence or with an ambiguous lookup', () => {
    for (const data of [
      null,
      { ...snapshot, fresh: false },
      { ...snapshot, ambiguous: true },
      { ...snapshot, entries: [entry, entry] },
      { ...snapshot, isrc: album.isrc },
      ...[
        { video: true },
        { durationMs: 120000 },
        { title: 'Another' },
        { artist: 'Another' },
        { possiblyTruncated: true },
      ].map((change) => ({
        ...snapshot,
        entries: [{ ...entry, recording: { ...entry.recording, ...change } }],
      })),
    ]) {
      const evidence = recordingEvidence(source, data)
      expect(evidence).toBeUndefined()
      expect(relatedCodes(source, evidence)).toEqual([])
      expect(rankForReview(source, [mix, album], library, evidence)).toEqual(
        rankReleases(source, [mix, album], library, true),
      )
    }
  })
  it('holds conflicting or missing ratings, versions, credits and durations', () => {
    for (const fields of [
      { explicit: false },
      { explicit: null },
      { artist: 'Someone' },
      { albumArtist: 'House' },
      { title: 'South (Remix)' },
      { seconds: 190 },
      { seconds: null },
      { available: false },
      { compilation: true },
      { version: 'live' },
      { title: 'South (feat. Another)' },
    ]) {
      const track = { ...album, ...fields }
      const result = rankForReview(source, [track], library, entry)[0]!
      expect(result.canChoose).toBe(false)
      expect(result.label).not.toContain('MusicBrainz links')
    }
  })
  it('does not infer a compilation on mixed evidence or expand unbounded recording families', () => {
    const conflicting = {
      ...entry,
      releases: [...entry.releases, { ...release, mbid: 'hits', title: mix.album }],
    }
    expect(rankForReview(source, [mix], library, conflicting)[0]?.canChoose).toBe(true)
    const many = {
      ...entry,
      recording: {
        ...entry.recording,
        isrcs: [...entry.recording.isrcs, 'USAAA2400003', 'USAAA2400004', 'USAAA2400005'],
      },
    }
    expect(relatedCodes(source, many)).toEqual([])
  })
})

it('only suggests an alias when MusicBrainz credits the same artist, never for an automatic choice', () => {
  const recording = {
    ...entry.recording,
    artist: 'Juno feat. Guest',
    lead: { mbid: 'artist', credited: 'Juno', canonical: 'June' },
  }
  const verified = { ...entry, recording, releases: [{ ...release, artist: 'Juno' }] }
  const evidence = recordingEvidence(source, { ...snapshot, entries: [verified] })
  expect(evidence).toBeDefined()
  const candidate = { ...album, isrc: source.isrc, artist: 'Juno', albumArtist: 'Juno' }
  const review = rankForReview(source, [candidate], library, evidence)[0]!
  expect(review.label).toContain('artist names')
  expect(review.canChoose).toBe(false)
  expect(selectCorrected(source, [candidate], false).track).toBeUndefined()
  for (const change of [
    { artist: 'Other' },
    { title: 'South (feat. Other)' },
    { explicit: false },
    { seconds: 190 },
  ])
    expect(rankForReview(source, [{ ...candidate, ...change }], library, evidence)[0]!.label).not.toContain(
      'artist names',
    )
  for (const change of [
    { lead: undefined },
    { version: 'live acoustic' },
    { version: 'radio edit' },
    { version: 'remastered' },
  ])
    expect(
      recordingEvidence(source, {
        ...snapshot,
        entries: [{ ...verified, recording: { ...recording, ...change } }],
      }),
    ).toBeUndefined()
})

it('keeps a verified saved single first when independent evidence is unavailable', () => {
  const other = { ...single, id: '88', isSingle: false, album: 'Lights' }
  expect(
    rankForReview(source, [other, single], { ...library, library: new Set([single.id]) })[0]?.track.id,
  ).toBe(single.id)
})
