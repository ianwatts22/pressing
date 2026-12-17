import { trials } from '../decisions/trials'
import { choosePlaylistSync, matchNewTracks } from './sync'
import { it, expect } from 'vitest'
import { reviewMatch } from './reviewMatch'
import { demo } from './sample'
const source = {
  ...demo().source[0]!,
  artist: 'Nova',
  title: 'Orbit (Mira Remix)',
  album: 'Night - Single',
  albumArtist: 'Nova',
  explicit: null,
  isSingle: true,
}
const pick = {
  ...source,
  id: 'other',
  artist: 'Nova;Mira',
  title: 'Orbit - Mira Remix',
  album: 'Night',
  explicit: false,
}

it('allows only the exact named remix on the same release', () => {
  expect(reviewMatch(source, [pick])).toMatchObject({ pick, reason: 'named remixer · same album' })
  for (const diff of [
    { title: 'Orbit - Mira Remix (Mixed)' },
    { title: 'Orbit - Mira Dub' },
    { title: 'Orbit - Mira Extended Mix' },
    { artist: 'Mira;Nova' },
    { artist: 'Nova;Mira;Zed' },
    { artist: 'Nova;Zed' },
    { artist: 'Nova;Mira;Mira' },
    { albumArtist: 'Other' },
    { album: 'Live' },
    { compilation: true },
    { seconds: source.seconds! + 2 },
    { available: false },
    { isrc: '' },
    { explicit: true },
    { version: 'Edit' },
  ])
    expect(reviewMatch(source, [{ ...pick, ...diff }]).pick, JSON.stringify(diff)).toBeUndefined()
  expect(reviewMatch(source, [pick, { ...pick, explicit: true }]).pick).toBeUndefined()
})
it('accepts a single on an artist album but holds ambiguous albums and different versions', () => {
  const full = { ...pick, isSingle: false, album: 'Sky' }
  expect(reviewMatch(source, [full]).pick).toBe(full)
  expect(reviewMatch(source, [full, { ...full, id: 'alt', album: 'Sea' }]).pick).toBeUndefined()
  expect(reviewMatch(source, [full, { ...full, id: 'copy' }]).pick).toBeUndefined()
  expect(reviewMatch(source, [{ ...full, album: 'Greatest Hits' }]).pick).toBeUndefined()
  expect(reviewMatch(source, [{ ...full, albumArtist: 'Label' }]).pick).toBeUndefined()
  expect(reviewMatch({ ...source, isSingle: false, album: 'Different' }, [full]).pick).toBeUndefined()
})
it('permits reordered co-billing only with corroborating album credits', () => {
  const pair = { ...source, artist: 'Nova & Mira', albumArtist: 'Nova & Mira' }
  const other = { ...pick, artist: 'Mira;Nova', albumArtist: 'Mira;Nova' }
  expect(reviewMatch(pair, [other]).pick).toBe(other)
  expect(reviewMatch(pair, [{ ...other, albumArtist: 'Mira' }]).pick).toBeUndefined()
  expect(reviewMatch(pair, [{ ...other, artist: 'Mira;Other' }]).pick).toBeUndefined()
})

it('reviews the invented credit cases in both search orders', () => {
  const normalize = (t: (typeof trials)[number]['source']) => ({
    ...demo().source[0]!,
    version: '',
    available: true,
    compilation: false,
    ...t,
  })
  for (const trial of trials) {
    const a = normalize(trial.source)
    const pair = trial.candidates.map(normalize)
    for (const candidates of [pair, [...pair].reverse()]) {
      const match = choosePlaylistSync(a, candidates) ?? reviewMatch(a, candidates).pick
      expect(match?.id ?? null, trial.topic).toBe(trial.expected)
    }
  }
})

it('keeps edition markers and checks for existing editions under reversed artist billing', async () => {
  const a = { ...source, title: 'Orbit', album: 'Summer', compilation: true, albumArtist: 'Various Artists' }
  const b = { ...pick, title: 'Orbit', artist: 'Nova', album: 'Remix' }
  expect(reviewMatch(a, [b]).pick).toBeUndefined()
  const pair = { ...source, artist: 'Nova & Mira', albumArtist: 'Nova & Mira' }
  const other = { ...pick, artist: 'Mira;Nova', albumArtist: 'Mira;Nova' }
  const destination = {
    name: 'dial',
    id: 'demo',
    skipped: 0,
    tracks: [{ ...other, id: 'existing', isrc: 'USAAA2400007' }],
  }
  const plan = await matchNewTracks(
    [pair],
    destination,
    'test',
    new AbortController().signal,
    undefined,
    undefined,
    {
      reviewSearches: new Map([['isrc:' + pair.isrc, [other]]]),
    },
  )
  expect(plan[0]).toMatchObject({ status: 'review', reason: 'Possible existing edition' })
})
