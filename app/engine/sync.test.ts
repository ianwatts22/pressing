import { SearchPaused } from './searchGate'
import { beforeEach, expect, it, vi } from 'vitest'
import { demo } from './sample'
import { continuePreview, applyPlaylistSync, choosePlaylistSync, previewPlaylistSync } from './sync'
import { applePlaylists, appleTracks } from './readers'
import { spotifySnapshot, spotifyMatches, appendPlaylistSync } from './spotifySync'
import { rankReleases } from './releases'

vi.mock('./spotifySync', () => ({
  spotifySnapshot: vi.fn(),
  spotifyMatches: vi.fn(),
  appendPlaylistSync: vi.fn(),
}))
vi.mock('./readers', () => ({ applePlaylists: vi.fn(), appleTracks: vi.fn(), createReadSession: vi.fn() }))
const access = { name: 'evening', token: 'test', user: 'test', developer: 'test' }
const source = { ...demo().source[0]!, albumArtist: 'T-Pain' }
const standard = { ...source, id: 'std' }
const deluxe = { ...source, id: 'dx', album: source.album + ' (Deluxe Version)' }
const single = { ...source, id: 'sg', album: 'Track', isSingle: true }
const signal = new AbortController().signal
const preview = () => previewPlaylistSync(access, signal, () => {})
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(applePlaylists).mockResolvedValue([{ id: 'a', name: ' evening ' }])
  vi.mocked(appleTracks).mockResolvedValue({ tracks: [source, source], skipped: 0 })
  vi.mocked(spotifySnapshot).mockResolvedValue({
    tracks: [],
    skipped: 0,
    id: null,
    name: 'evening',
    ownerId: 'owner',
  })
  vi.mocked(spotifyMatches).mockResolvedValue([standard, single, deluxe])
  vi.mocked(appendPlaylistSync).mockResolvedValue('b')
})
it('ranks verified deluxe editions, albums, then singles and refuses ties', () => {
  expect(choosePlaylistSync(source, [standard, deluxe, single])?.id).toBe('dx')
  expect(choosePlaylistSync(source, [single, standard])?.id).toBe('std')
  expect(choosePlaylistSync(source, [single])?.id).toBe('sg')
  expect(choosePlaylistSync(source, [standard, { ...standard, id: 'other' }])).toBeUndefined()
  for (const change of [
    { explicit: false },
    { explicit: null },
    { compilation: true },
    { artist: 'Other' },
    { version: 'Remix' },
    { album: 'Live (Deluxe Version)' },
    { isrc: '' },
  ]) {
    expect(choosePlaylistSync(source, [{ ...deluxe, ...change }])).toBeUndefined()
  }
})
it('never promotes a possible rating change to a verified replacement', () => {
  const clean = { ...source, explicit: false, isrc: 'USAAA2400002' }
  const items = rankReleases(clean, [clean, deluxe], { library: new Set(), playlist: new Set() }, true)
  expect(items[0]).toMatchObject({ explicitAlternative: true, canChoose: false, track: { id: 'dx' } })
  expect(choosePlaylistSync(clean, [deluxe])).toBeUndefined()
})
it('previews without writes, adds each recording once, then checks only new Apple tracks', async () => {
  const plan = await preview()
  expect(plan.changes.map((c) => c.status)).toEqual(['add', 'present'])
  expect(appendPlaylistSync).not.toHaveBeenCalled()
  const anchor = await applyPlaylistSync(access, plan, signal)
  expect(appendPlaylistSync).toHaveBeenCalledWith(
    'test',
    plan.spotify,
    [expect.objectContaining({ id: 'dx' })],
    signal,
  )
  vi.mocked(spotifySnapshot).mockResolvedValue({
    tracks: [],
    skipped: 0,
    id: 'b',
    name: 'evening',
    ownerId: 'owner',
  })
  expect((await previewPlaylistSync(access, signal, () => {}, anchor)).changes).toHaveLength(0)
  expect(spotifyMatches).toHaveBeenCalledTimes(1)
  vi.mocked(spotifySnapshot).mockResolvedValue({
    tracks: [],
    skipped: 0,
    id: 'wrong',
    name: 'evening',
    ownerId: 'owner',
  })
  await expect(previewPlaylistSync(access, signal, () => {}, anchor)).rejects.toThrow('changed')
})
it('blocks ambiguous names, skipped tracks, and changes after preview', async () => {
  const plan = await preview()
  vi.mocked(applePlaylists).mockResolvedValueOnce([
    { id: 'a', name: 'evening' },
    { id: 'b', name: 'EVENING' },
  ])
  await expect(preview()).rejects.toThrow('Expected one')
  vi.mocked(appleTracks).mockResolvedValueOnce({ tracks: [], skipped: 1 })
  await expect(preview()).rejects.toThrow('incomplete')
  vi.mocked(appleTracks).mockResolvedValueOnce({ tracks: [source], skipped: 0 })
  await expect(applyPlaylistSync(access, plan, signal)).rejects.toThrow('changed')
  vi.mocked(appleTracks).mockResolvedValueOnce({
    tracks: [{ ...source, available: false }, source],
    skipped: 0,
  })
  await expect(applyPlaylistSync(access, plan, signal)).rejects.toThrow('changed')
  expect(appendPlaylistSync).not.toHaveBeenCalled()
})
it('holds same-title alternatives already on Spotify', async () => {
  vi.mocked(spotifySnapshot).mockResolvedValue({
    tracks: [{ ...source, isrc: 'USAAA2400002' }],
    skipped: 0,
    id: 'b',
    name: 'evening',
    ownerId: 'owner',
  })
  expect((await preview()).changes.every((c) => c.status === 'review')).toBe(true)
  expect(spotifyMatches).not.toHaveBeenCalled()
})

it('requires unique exact album evidence for an unrated Apple source and refuses any explicit collision', () => {
  const unrated = { ...source, explicit: null }
  const original = { ...standard, explicit: false }
  expect(choosePlaylistSync(unrated, [original])).toEqual(original)
  for (const variant of [
    { album: 'Different' },
    { albumArtist: '' },
    { explicit: true },
    { explicit: null },
    { version: 'Remix' },
    { compilation: true },
    { available: false },
    { isrc: '' },
    { seconds: source.seconds! + 1.2 },
    { artist: 'Else' },
  ]) {
    expect(choosePlaylistSync(unrated, [{ ...original, ...variant }])).toBeUndefined()
  }
  expect(choosePlaylistSync(unrated, [original, deluxe])).toBeUndefined()
  expect(choosePlaylistSync(unrated, [original, { ...original, id: 'second' }])).toBeUndefined()
})

it('aligns single suffixes and Apple joint credits without dropping remix or guest credits', () => {
  const a = { ...source, explicit: null, album: 'Weather - Single', artist: 'A & B', albumArtist: 'A & B' }
  const b = { ...standard, explicit: false, album: 'Weather', artist: 'A;B', albumArtist: 'A;B' }
  expect(choosePlaylistSync(a, [b])).toBe(b)
  for (const variant of [
    { artist: 'A' },
    { albumArtist: 'B' },
    { title: a.title + ' (Extended Mix)' },
    { album: 'Weather (Remix)' },
    { explicit: true },
  ])
    expect(choosePlaylistSync(a, [{ ...b, ...variant }])).toBeUndefined()
})
it('requires a unique artist release for an Apple compilation', () => {
  const a = { ...source, explicit: null, compilation: true, albumArtist: 'Various Artists', album: 'Summer' }
  const b = { ...standard, explicit: false }
  expect(choosePlaylistSync(a, [b])).toBe(b)
  for (const variant of [
    { albumArtist: 'Label' },
    { explicit: true },
    { compilation: true },
    { version: 'Dub' },
  ])
    expect(choosePlaylistSync(a, [{ ...b, ...variant }])).toBeUndefined()
  expect(choosePlaylistSync(a, [b, { ...b, id: 'other' }])).toBeUndefined()
})

it('respects edition markers on artist albums returned for compilations', () => {
  const a = { ...source, explicit: null, compilation: true, album: 'Various', albumArtist: 'Various Artists' }
  for (const album of ['Remix', 'Live (Deluxe Version)', 'Remastered']) {
    expect(choosePlaylistSync(a, [{ ...standard, explicit: false, album }])).toBeUndefined()
  }
})
it('checks for an existing joint-credit edition before searching', async () => {
  vi.mocked(appleTracks).mockResolvedValueOnce({ tracks: [{ ...source, artist: 'A & B' }], skipped: 0 })
  vi.mocked(spotifySnapshot).mockResolvedValueOnce({
    id: 'b',
    ownerId: 'owner',
    name: 'evening',
    skipped: 0,
    tracks: [{ ...standard, artist: 'A;B', isrc: 'USAAA2400002' }],
  })
  expect((await preview()).changes[0]?.reason).toBe('Possible existing edition')
  expect(spotifyMatches).not.toHaveBeenCalled()
})

it('continues past prior misses without reusing picks or trusting changed input', async () => {
  const other = { ...source, id: 'other', title: 'Another track', isrc: 'USAAA2400098' }
  vi.mocked(appleTracks).mockResolvedValue({ tracks: [source, other], skipped: 0 })
  const lookup = vi.mocked(spotifyMatches)
  lookup.mockResolvedValueOnce([]).mockRejectedValueOnce(new SearchPaused('budget', 1000))
  const partial = await preview()
  expect(partial.changes[1]?.deferred).toBe(true)
  const cursor = await continuePreview(partial)
  lookup.mockClear().mockResolvedValue([{ ...other, id: 'release' }])
  const resume = () => previewPlaylistSync(access, signal, () => {}, undefined, cursor)
  expect((await resume()).changes.map((c) => c.status)).toEqual(['review', 'add'])
  expect(lookup).toHaveBeenCalledTimes(1)
  vi.mocked(appleTracks).mockResolvedValue({ tracks: [other, source], skipped: 0 })
  lookup.mockClear()
  await resume()
  expect(lookup).toHaveBeenCalledTimes(2)
})
