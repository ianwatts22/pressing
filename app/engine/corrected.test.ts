import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createCorrected, previewCorrected, selectCorrected, type CorrectedPlan } from './corrected'
import * as readers from './readers'
import { demo } from './sample'

const source = { ...demo().source[0]!, albumArtist: 'T-Pain' }
const track = { ...source, id: '100' }
const plan: CorrectedPlan = {
  name: 'Pass the Set · Liked Songs',
  rows: [{ source, track, reason: 'Verified' }],
}
const playlist = {
  id: 'p.created',
  type: 'library-playlists',
  attributes: { name: plan.name, isPublic: false },
}
const url = 'https://api.music.apple.com/v1/me/library/playlists'
const save = (input = plan) =>
  createCorrected(input, 'developer', 'user', new AbortController().signal, vi.fn())

function largePreview(length = 101) {
  return Array.from({ length }, (_, i) => {
    const s = { ...source, isrc: 'USABC25' + String(i).padStart(5, '0') }
    return { source: s, track: { ...s, id: String(100 + i) }, reason: 'Verified' }
  })
}

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k),
    setItem: (k: string, v: string) => store.set(k, v),
  })
  vi.stubGlobal('navigator', {
    locks: { request: (_key: string, _opts: unknown, work: () => Promise<number>) => work() },
  })
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Error('Unexpected request')))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('excludes ambiguous, conflicting or incomplete matches', () => {
  expect(selectCorrected(source, [track], false).track?.id).toBe('100')
  expect(selectCorrected(source, [track], true).track).toBeUndefined()
  expect(selectCorrected(source, [track, { ...track, id: '101' }], false).track).toBeUndefined()
  for (const patch of [
    { explicit: false },
    { explicit: null },
    { seconds: null },
    { isrc: '' },
    { compilation: true },
    { version: 'Remix' },
    { id: 'i.library' },
  ]) {
    expect(selectCorrected(source, [{ ...track, ...patch }], false).track).toBeUndefined()
  }
})

it('previews only 25 in the pilot and skips repeated recordings without writes', async () => {
  const candidates = vi
    .spyOn(readers, 'appleCandidates')
    .mockResolvedValue({ market: 'us', tracks: [track], incomplete: false })
  const result = await previewCorrected(
    Array(50).fill(source),
    true,
    'developer',
    'user',
    new AbortController().signal,
    vi.fn(),
  )
  expect(result.rows).toHaveLength(25)
  expect(result.rows.filter((row) => row.track)).toHaveLength(1)
  expect(candidates.mock.calls.length).toBeLessThanOrEqual(25)
  expect(candidates).toHaveBeenCalledWith(
    source,
    'developer',
    'user',
    expect.anything(),
    true,
    undefined,
    undefined,
  )
  expect(fetch).not.toHaveBeenCalled()
})

it('refuses a duplicate name or incomplete playlist inventory before writing', async () => {
  vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ data: [playlist] }))
    .mockResolvedValueOnce(Response.json({ data: [{}] }))
  await expect(save()).rejects.toThrow('already exists')
  await expect(save()).rejects.toThrow('verify every playlist')
  expect(vi.mocked(fetch).mock.calls.map((c) => c[1]?.method)).toEqual(['GET', 'GET'])
})

it('never replays an ambiguous POST, including after a second click', async () => {
  const mock = vi
    .mocked(fetch)
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockRejectedValueOnce(new TypeError('Timeout'))
    .mockResolvedValueOnce(Response.json({ data: [] }))
  await expect(save()).rejects.toThrow('No write was retried')
  await expect(save()).rejects.toThrow('previous attempt')
  expect(mock.mock.calls.map((c) => c[1]?.method)).toEqual(['GET', 'POST', 'GET'])
})

it('sends only catalog song IDs privately, retrying GET when the new playlist lags', async () => {
  vi.useFakeTimers()
  const mock = vi
    .mocked(fetch)
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ data: [playlist] }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ data: [playlist] }))
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            id: 'i.test',
            type: 'library-songs',
            attributes: {
              artistName: source.artist,
              name: source.title,
              playParams: { catalogId: track.id },
            },
          },
        ],
      }),
    )
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'us' }] }))
    .mockResolvedValueOnce(Response.json({ data: [] }))
  const pending = expect(save()).resolves.toBe(1)
  await vi.runAllTimersAsync()
  await pending
  const writes = mock.mock.calls.filter((c) => c[1]?.method === 'POST')
  expect(writes).toHaveLength(1)
  expect(writes[0]?.[0]).toBe(url)
  expect(JSON.parse(String(writes[0]?.[1]?.body))).toEqual({
    attributes: { name: plan.name, isPublic: false },
    relationships: { tracks: { data: [{ id: '100', type: 'songs' }] } },
  })
})

it('only appends to a fresh verified private playlist and refuses a reordered read-back', async () => {
  vi.useFakeTimers()
  const rows = largePreview()
  const tracks = rows.map((r) => r.track)
  vi.spyOn(readers, 'appleTracks')
    .mockResolvedValueOnce({ tracks: tracks.slice(0, 100), skipped: 0 })
    .mockResolvedValue({ tracks: [...tracks].reverse(), skipped: 0 })
  const mock = vi
    .mocked(fetch)
    .mockResolvedValueOnce(
      Response.json({ data: [{ ...playlist, id: 'p.old', attributes: { name: 'Old playlist' } }] }),
    )
    .mockResolvedValueOnce(Response.json({ data: [playlist] }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ data: [playlist] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockImplementation(async () => Response.json({ data: [playlist] }))
  const pending = expect(save({ ...plan, rows })).rejects.toThrow('No write was retried')
  await vi.runAllTimersAsync()
  await pending
  const writes = mock.mock.calls.filter((c) => c[1]?.method === 'POST')
  expect(writes.map((c) => c[0])).toEqual([url, url + '/p.created/tracks'])
  expect(JSON.parse(String(writes[1]?.[1]?.body))).toEqual({ data: [{ id: '200', type: 'songs' }] })
})

it('stops before any append if Apple returns a public playlist or a pre-existing ID', async () => {
  const rows = largePreview()
  const mock = vi
    .mocked(fetch)
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(
      Response.json(
        { data: [{ ...playlist, attributes: { ...playlist.attributes, isPublic: true } }] },
        { status: 201 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ data: [{ ...playlist, attributes: { name: 'Original' } }] }))
    .mockResolvedValueOnce(
      Response.json(
        { data: [{ ...playlist, attributes: { name: 'Another', isPublic: false } }] },
        { status: 201 },
      ),
    )
  await expect(save({ ...plan, rows })).rejects.toThrow('No write was retried')
  await expect(save({ ...plan, name: 'Another', rows })).rejects.toThrow('No write was retried')
  expect(mock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => c[0])).toEqual([url, url])
})

it('never writes an empty plan or a rating swap', async () => {
  await expect(save({ ...plan, rows: [] })).rejects.toThrow()
  await expect(
    save({ ...plan, rows: [{ source, track: { ...track, explicit: false }, reason: '' }] }),
  ).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})

it('prefers a unique deluxe then an album over a single, holding equally ranked editions for review', () => {
  const deluxe = { ...track, id: '103', album: source.album + ' (Deluxe Version)' }
  const single = { ...track, id: '104', album: source.title + ' - Single' }
  expect(selectCorrected(source, [single, track, deluxe], false).track?.id).toBe(deluxe.id)
  expect(selectCorrected(source, [single, track], false).track?.id).toBe(track.id)
  expect(selectCorrected(source, [single], false).track?.id).toBe(single.id)
  expect(selectCorrected(source, [track, deluxe, { ...deluxe, id: '105' }], false).track).toBeUndefined()
})

it('calls out explicit alternatives for review and only includes a verified non-explicit original', () => {
  const clean = { ...source, explicit: false }
  const explicit = { ...track, isrc: 'USABC2500002', album: source.album + ' (Deluxe)' }
  expect(selectCorrected(clean, [explicit], false)).toMatchObject({ reason: 'Explicit edit needs review' })
  const row = selectCorrected(clean, [explicit, { ...clean, id: '202' }], false)
  expect(row).toMatchObject({ track: { id: '202', explicit: false }, explicitReview: true })
})

it.each(['privacy', 'order', 'unchanged'])(
  'checks the entire prior playlist before each append · %s',
  async (change) => {
    const rows = largePreview(201)
    const tracks = rows.map((r) => r.track)
    const second = tracks.slice(0, 200)
    const read = vi
      .spyOn(readers, 'appleTracks')
      .mockResolvedValueOnce({ tracks: tracks.slice(0, 100), skipped: 0 })
      .mockResolvedValueOnce({ tracks: change === 'order' ? second.reverse() : second, skipped: 0 })
      .mockResolvedValueOnce({ tracks, skipped: 0 })
    const mock = vi
      .mocked(fetch)
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(Response.json({ data: [playlist] }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ data: [playlist] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        Response.json({
          data: [{ ...playlist, attributes: { name: plan.name, isPublic: change === 'privacy' } }],
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ data: [playlist] }))
    const pending = save({ ...plan, rows })
    if (change === 'unchanged') await expect(pending).resolves.toBe(201)
    else await expect(pending).rejects.toThrow('No write was retried')
    expect(mock.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(
      change === 'unchanged' ? 3 : 2,
    )
    expect(read).toHaveBeenCalledTimes(change === 'privacy' ? 1 : change === 'order' ? 2 : 3)
  },
)

it('reuses a verified library ID even when an unsaved deluxe edition ranks higher', async () => {
  const deluxe = { ...track, id: '101', album: source.album + ' (Deluxe Edition)' }
  const owned = { library: new Set([track.id]), playlist: new Set([deluxe.id]) }
  vi.spyOn(readers, 'appleCandidates').mockResolvedValue({
    market: 'us',
    tracks: [deluxe, track],
    incomplete: false,
  })
  const result = await previewCorrected(
    [source],
    false,
    'developer',
    'user',
    new AbortController().signal,
    vi.fn(),
    owned,
  )
  expect(result.rows[0]).toMatchObject({
    track: { id: track.id, library: true },
    reason: expect.stringContaining('Already in Apple Music'),
  })
  expect(fetch).not.toHaveBeenCalled()
  expect(selectCorrected(source, [track, deluxe], true, owned).track).toBeUndefined()
  const ambiguous = { library: new Set([track.id, '102']), playlist: new Set<string>() }
  expect(selectCorrected(source, [track, { ...track, id: '102' }], false, ambiguous).track).toBeUndefined()
  for (const patch of [
    { explicit: false },
    { compilation: true },
    { version: 'Live' },
    { available: false },
    { isrc: '' },
  ])
    expect(selectCorrected(source, [{ ...track, ...patch }, deluxe], false, owned).track?.id).toBe(deluxe.id)
})

it('distinguishes a real expansion from an unrelated same-code album', () => {
  const wrong = { ...track, id: '110', album: 'Summer Vibes (Deluxe Edition)' }
  const expansion = { ...track, id: '111', album: source.album + ' (Expanded Edition)' }
  expect(selectCorrected(source, [wrong], false).track).toBeUndefined()
  expect(selectCorrected(source, [wrong, track], false).track?.id).toBe(track.id)
  expect(selectCorrected(source, [wrong, track, expansion], false).track?.id).toBe(expansion.id)
})

it.each([' Deluxe: Second Act', ' (Deluxe) - Second Act'])(
  'recognizes a named deluxe edition %s',
  (suffix) => {
    const deluxe = { ...track, id: '203', album: source.album + suffix }
    expect(selectCorrected(source, [track, deluxe], false).track?.id).toBe(deluxe.id)
    expect(
      selectCorrected(source, [track, { ...deluxe, album: source.album + suffix + ' Live' }], false).track
        ?.id,
    ).toBe(track.id)
  },
)

it('prefers a full album when Apple marks an EP as not a single', () => {
  const single = {...source,isSingle:true,album:source.title + ' - Single'}
  const ep = {...track,id:'111',isSingle:false,album:'Low Light - EP'}
  expect(selectCorrected(single,[ep,track],false).track?.id).toBe(track.id)
})
