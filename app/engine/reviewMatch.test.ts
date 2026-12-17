import { trials } from '../decisions/trials'
import { choosePlaylistSync, matchNewTracks } from './sync'
import { it, expect } from 'vitest'
import { reviewMatch, resolveEdition, confidence, otherRelease } from './reviewMatch'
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
      const match =
        choosePlaylistSync(a, candidates) ??
        reviewMatch(a, candidates).pick ??
        resolveEdition(a, candidates).pick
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

it('preserves an existing compilation only with the same credited release on both platforms', () => {
  const a = {
    ...source,
    album: 'Midnight Sessions',
    albumArtist: 'Various Artists',
    compilation: true,
    isSingle: false,
  }
  const b = { ...pick, album: a.album, albumArtist: a.albumArtist, compilation: true, isSingle: false }
  expect(reviewMatch(a, [b]).pick).toBe(b)
  expect(reviewMatch(a, [{ ...b, album: 'Party Hits' }]).pick).toBeUndefined()
  expect(reviewMatch(a, [{ ...b, albumArtist: 'Label' }]).pick).toBeUndefined()
  expect(reviewMatch(a, [{ ...b, title: 'Orbit (Mira Remix) [Mixed]' }]).pick).toBeUndefined()
  expect(reviewMatch(a, [{ ...b, seconds: b.seconds! + 2 }]).pick).toBeUndefined()
})
it('requires full source evidence before treating two IDs as equivalent copies', () => {
  const b = { ...pick, artist: source.artist }
  const copy = { ...b, id: 'copy' }
  expect(reviewMatch(source, [b, copy]).pick).toBe(copy)
  expect(reviewMatch(source, [copy, b]).pick).toBe(copy)
  expect(reviewMatch(source, [b, { ...copy, album: 'Night - EP' }]).pick).toBeUndefined()
  for (const diff of [{ seconds: b.seconds! + 0.2 }, { isSingle: undefined }, { artist: pick.artist }])
    expect(reviewMatch(source, [b, { ...copy, ...diff }]).pick).toBeUndefined()
})
it('prefers an artist album over another single when neither is the exact source release', () => {
  const other = { ...pick, album: 'Different' }
  const full = { ...pick, id: 'full', album: 'Album', isSingle: false }
  expect(reviewMatch(source, [other, full]).pick).toBe(full)
  expect(reviewMatch(source, [full, other]).pick).toBe(full)
  expect(reviewMatch(source, [full, pick]).pick).toBe(pick)
})

it('preserves the source edition on same-name albums and keeps artist boundaries intact', () => {
  const b = { ...pick, artist: source.artist }
  const album = { ...b, id: 'album', isSingle: false }
  expect(reviewMatch(source, [album, b]).pick).toBe(b)
  const duo = { ...source, artist: 'Nova & Mira' }
  const group = { ...b, artist: duo.artist }
  expect(reviewMatch(duo, [group, { ...group, id: 'split', artist: 'Nova;Mira' }]).pick).toBeUndefined()
})

it('selects the exact album date, disc and track only after verifying the recording', () => {
  const a = { ...source, releaseSlot: '2022-02-02/1/5' }
  const b = { ...pick, seconds: a.seconds! + 0.04, releaseSlot: a.releaseSlot }
  const later = { ...b, id: 'later', releaseSlot: '2024-02-02/1/5' }
  const copy = { ...b, id: 'copy' }
  expect(reviewMatch(a, [later, b]).pick).toBe(b)
  expect(reviewMatch(a, [copy, b]).pick).toBe(copy)
  expect(reviewMatch(a, [b, copy]).pick).toBe(copy)
  for (const diff of [{ seconds: b.seconds + 0.2 }, { releaseSlot: undefined }])
    expect(reviewMatch(a, [b, { ...copy, ...diff }]).pick).toBeUndefined()
  for (const diff of [{ title: 'Orbit - Mira Dub' }, { explicit: true }, { isrc: 'USAAA2400007' }])
    expect(reviewMatch(a, [{ ...b, ...diff }]).pick).toBeUndefined()
})

const original = { ...source, title: 'Orbit', explicit: false, seconds: 210, album: 'Night', isSingle: false }
const alternate = { ...original, id: 'alternate', album: 'After Hours' }

it('scores recording identity and release fit independently and defers version conflicts', () => {
  expect(confidence(original, alternate)).toEqual({ recording: 100, release: 75 })
  expect(resolveEdition(original, [alternate]).pick).toBe(alternate)
  expect(confidence(original, { ...alternate, album: 'Night', title: 'Orbit (Dub)' })).toEqual({
    recording: 40,
    release: 90,
  })
  for (const diff of [
    { title: 'Orbit - Radio Edit' },
    { artist: 'Other' },
    { explicit: true },
    { available: false },
    { seconds: 215 },
    { isrc: '' },
    { album: 'Live' },
    { compilation: true },
  ]) {
    const candidate = { ...alternate, ...diff }
    expect(
      resolveEdition(original, [candidate], { album: candidate.album, status: 'suggestion' }).pick,
    ).toBeUndefined()
  }
  expect(
    resolveEdition(original, [alternate, { ...alternate, id: 'bad', explicit: true }]).pick,
  ).toBeUndefined()
})
it('keeps Original Mix tolerance narrow and cannot vote away a changed edit', () => {
  const mix = { ...original, title: 'Orbit (Original Mix)', seconds: 210.1 }
  expect(resolveEdition(original, [mix]).pick).toBe(mix)
  expect(resolveEdition(original, [{ ...mix, seconds: 210.5 }]).pick).toBeUndefined()
  expect(resolveEdition(original, [{ ...mix, title: 'Orbit (Extended Mix)' }]).pick).toBeUndefined()
})
it('uses independent advice only to break a tie among eligible editions in either order', () => {
  const other = { ...alternate, id: 'other', album: 'Dawn' }
  for (const list of [
    [alternate, other],
    [other, alternate],
  ]) {
    expect(resolveEdition(original, list).pick).toBeUndefined()
    expect(resolveEdition(original, list, { album: 'Dawn', status: 'suggestion' }).pick).toBe(other)
    expect(resolveEdition(original, list, { album: 'Elsewhere', status: 'suggestion' }).pick).toBeUndefined()
  }
})

it('compares the whole duration spread and only requests advice on distinguishable ties', () => {
  const a = { ...original, seconds: 209.8, id: 'a' },
    b = { ...original, id: 'b' },
    c = { ...original, seconds: 210.2, id: 'c' }
  for (const list of [
    [b, a, c],
    [a, b, c],
    [c, b, a],
  ]) {
    expect(resolveEdition(original, list).pick).toBeUndefined()
    expect(resolveEdition(original, list).needsAdvice).toBe(false)
  }
  expect(resolveEdition(original, [alternate, { ...alternate, id: 'two', album: 'Other' }]).needsAdvice).toBe(
    true,
  )
})
it('filters unsafe releases before sorting by recording confidence', () => {
  const compilation = { ...original, compilation: true }
  const version = { ...original, id: 'second', title: 'Orbit - Original Mix' }
  expect(resolveEdition(original, [compilation, version]).pick).toBe(version)
})
it('leaves deferred lookups eligible but spends no model calls on unusable matches', async () => {
  let calls = 0
  const inspect = (list: (typeof alternate)[]) =>
    matchNewTracks(
      [original],
      { name: 'dial', id: 'demo', tracks: [], skipped: 0 },
      'token',
      new AbortController().signal,
      undefined,
      undefined,
      {
        reviewSearches: new Map([['isrc:' + original.isrc, list]]),
        fallback: async () => {
          calls++
          return { status: 'deferred' }
        },
      },
    )
  expect((await inspect([{ ...alternate, explicit: true }]))[0]?.status).toBe('review')
  expect(calls).toBe(0)
  expect((await inspect([alternate, { ...alternate, id: 'two', album: 'Dawn' }]))[0]?.deferred).toBe(true)
  expect(calls).toBe(1)
})

it('offers a unique full recording only after preferred releases fail in a scoped review', async () => {
  const src = { ...source, artist: 'Nova & Gem', album: 'Orbit - EP', albumArtist: 'Nova, Gem & Jay' }
  const collection = { ...pick, artist: 'Nova;Gem;Mira', album: 'Dancefloor', albumArtist: 'Disco Club' }
  const original = { ...collection, id: 'preferred', album: src.album, albumArtist: src.albumArtist }
  const run = async (list: (typeof collection)[], allowOtherRelease = true) => {
    const [change] = await matchNewTracks(
      [src],
      { name: 'dial', id: 'x', tracks: [], skipped: 0 },
      'fixture',
      new AbortController().signal,
      undefined,
      undefined,
      {
        allowOtherRelease,
        reviewSearches: new Map([['isrc:' + src.isrc, list]]),
        fallback: async () => ({ status: 'uncorroborated' }),
      },
    )
    return change
  }
  expect(otherRelease({ ...src, album: 'Weekend (Mixed)' }, [collection])).toBeUndefined()
  expect((await run([collection], false))?.pick).toBeUndefined()
  expect((await run([collection]))?.pick).toBe(collection)
  expect((await run([{ ...collection, compilation: true }]))?.pick?.id).toBe(collection.id)
  expect((await run([collection, original]))?.pick).toBe(original)
  expect((await run([collection, { ...collection, id: 'also' }]))?.pick).toBeUndefined()
  expect(
    (await run([collection, { ...collection, id: 'conflict', explicit: true, available: false }]))?.pick,
  ).toBeUndefined()
  for (const delta of [
    { title: 'Orbit - Mira Remix - Mixed' },
    { title: 'Orbit - Mira Dub' },
    { album: 'Summer (DJ Mix)' },
    { artist: 'Nova;Gem;Other' },
    { seconds: src.seconds! + 0.5 },
    { version: 'Radio Edit' },
    { explicit: true },
  ]) {
    expect((await run([{ ...collection, ...delta }]))?.pick, JSON.stringify(delta)).toBeUndefined()
  }
})
