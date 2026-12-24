import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pairProviders } from './pairProviders'
import { planPair, type Lists } from './pairSync'
import { appleCandidates, AppleReadLimited, createReadSession } from './readers'
import { monitorSync } from './syncDiagnostics'
import type { Track } from './types'

const isrc = (n: number) => 'ZZTST26' + String(n).padStart(5, '0')
function source(n: number, title = 'Orbit ' + n): Track {
  return {
    id: 's' + n,
    title,
    artist: 'Nora',
    album: 'Sky',
    albumArtist: 'Nora',
    version: '',
    isrc: isrc(n),
    time: '',
    seconds: 200 + n,
    explicit: true,
    compilation: false,
    available: true,
    library: false,
    inPlaylist: true,
    playlists: [],
  }
}
function release(t: Track, albumName = t.album) {
  const id = String((albumName === t.album ? 1000 : 5000) + t.seconds!)
  return {
    id,
    type: 'songs',
    attributes: {
      name: t.title,
      artistName: t.artist,
      albumName,
      isrc: t.isrc,
      durationInMillis: t.seconds! * 1000,
      contentRating: 'explicit',
      playParams: { id },
    },
    relationships: {
      albums: { data: [{ attributes: { name: albumName, artistName: t.artist, isCompilation: false } }] },
    },
  }
}
type Ask = { n: number; search: boolean; count: number }
// Songs whose number is in `elsewhere` are only listed on another album, so they also need a search.
function apple(songs: Track[], answer: (ask: Ask) => Response | undefined, delay = (_: Ask) => 100) {
  const stats = { asked: [] as number[], active: 0, peak: 0, count: 0 }
  vi.stubGlobal('fetch', async (input: URL, { signal }: RequestInit) => {
    if (input.pathname.endsWith('/storefront')) return Response.json({ data: [{ id: 'us' }] })
    const search = input.pathname.endsWith('/search')
    const t = songs.find((t) =>
      search
        ? input.searchParams.get('term') === t.artist + ' ' + t.title
        : input.searchParams.get('filter[isrc]') === t.isrc,
    )!
    const ask = { n: songs.indexOf(t), search, count: ++stats.count }
    stats.asked.push(ask.n)
    stats.peak = Math.max(stats.peak, ++stats.active)
    try {
      const response = answer(ask)
      await new Promise<void>((resolve, reject) => {
        setTimeout(resolve, delay(ask))
        signal?.addEventListener('abort', () => reject(signal.reason))
      })
      if (response) return response
      if (search) return Response.json({ results: { songs: { data: [release(t)] } } })
      return Response.json({ data: [release(t, elsewhere.has(ask.n) ? 'Other' : t.album)] })
    } finally {
      stats.active--
    }
  })
  return stats
}
const elsewhere = new Set<number>()
const access = { developer: 'fixture', user: 'fixture', token: 'fixture' }
const binding = { spotify: 'B'.repeat(22), apple: 'p.sample', spotifyName: 'North', appleName: 'South' }
function plan(lists: Lists, signal = new AbortController().signal) {
  return settle(pairProviders(binding, access, signal).plan(lists))
}
// The reference: each lookup starts after the previous decision.
function oneAtATime(lists: Lists, signal = new AbortController().signal) {
  const session = createReadSession(signal)
  return settle(
    planPair(lists, async (_, t) => {
      const { developer, user } = access
      const r = await appleCandidates(t, developer, user, session, false, undefined, undefined, true)
      return r.incomplete ? [] : r.tracks
    }),
  )
}
async function settle<T>(work: Promise<T>) {
  const result = work.then(
    (value) => ({ value, error: undefined, at: 0 }),
    (error: Error) => ({ value: undefined, error, at: Date.now() }),
  )
  await vi.runAllTimersAsync()
  return result
}
const retryAt = (r: { error?: Error; at?: number }) => r.at! + (r.error as AppleReadLimited).retryAfterMs
const list = (n: number) => Array.from({ length: n }, (_, i) => source(i))

beforeEach(() => {
  vi.useFakeTimers()
  elsewhere.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('decides in playlist order when later responses arrive first', async () => {
  const songs = list(14)
  // Whichever of these is decided first is added, and the other is held.
  songs[6] = source(6, 'Twin')
  songs[7] = source(7, 'Twin')
  elsewhere.add(2).add(5)
  const lists = { apple: [], spotify: songs }
  const before = apple(songs, () => undefined)
  const expected = await oneAtATime(lists)
  const after = apple(
    songs,
    () => undefined,
    ({ n }) => 50 + (13 - n) * 40,
  )
  const actual = await plan(lists)
  expect(actual).toEqual(expected)
  expect(actual.value?.additions.apple.map((t) => t.title)).toEqual(
    songs.filter((_, i) => i !== 7).map((t) => t.title),
  )
  expect(actual.value?.holds).toEqual([
    { side: 'apple', reason: 'Same release details, recording code differs', count: 1 },
  ])
  expect([before.peak, after.peak]).toEqual([1, 4])
  expect(after.count).toBe(before.count)
})

it('fails the plan like today in an outage, at most three songs further on', async () => {
  const songs = list(20)
  const lists = { apple: [], spotify: songs }
  const down = ({ n }: Ask) => (n >= 5 ? new Response('{}', { status: 503 }) : undefined)
  const before = apple(songs, down)
  const expected = await oneAtATime(lists)
  const after = apple(songs, down)
  const actual = await plan(lists)
  expect(actual.error).toEqual(expected.error)
  expect(actual.error?.message).toBe('Apple Music is temporarily unavailable. Try again later.')
  expect(Math.max(...before.asked)).toBe(5)
  expect(Math.max(...after.asked)).toBeLessThanOrEqual(8)
  // Up to three other songs, with the same two retries each.
  expect(after.count - before.count).toBeLessThanOrEqual(9)
})

it('repeats a lookup that failed before its turn instead of holding the song', async () => {
  const songs = list(12)
  for (const n of [3, 4, 5, 6]) elsewhere.add(n)
  const lists = { apple: [], spotify: songs }
  // Song 3 never gets a search result. The next three only fail while it is being looked up.
  const failures = new Map<number, number>()
  const stats = apple(
    songs,
    ({ n, search }) => {
      if (!search || n < 3 || n > 6) return
      failures.set(n, (failures.get(n) ?? 0) + 1)
      return n === 3 || failures.get(n)! <= 3 ? new Response('{}', { status: 500 }) : undefined
    },
    ({ n }) => (n === 3 ? 400 : 100),
  )
  const { value } = await plan(lists)
  expect(value?.additions.apple.map((t) => t.title)).toEqual(
    songs.filter((_, i) => i !== 3).map((t) => t.title),
  )
  expect(value?.holds).toEqual([{ side: 'apple', reason: 'No complete catalog result', count: 1 }])
  expect(stats.asked.filter((n) => n > 6)).toEqual([7, 8, 9, 10, 11])
})

it('stops reading ahead after a rate limit and keeps the retry time', async () => {
  const songs = list(20)
  const lists = { apple: [], spotify: songs }
  const limited = (seconds: string) => () =>
    new Response('{}', { status: 429, headers: { 'Retry-After': seconds } })
  const long = limited('90')
  let limitedAt = 0
  const answer = ({ n }: Ask) => {
    if (n < 5) return
    limitedAt ||= Date.now() + 100
    return long()
  }
  const before = apple(songs, answer)
  const expected = await oneAtATime(lists)
  expect(expected.error).toBeInstanceOf(AppleReadLimited)
  expect(retryAt(expected)).toBe(limitedAt + 90000)
  limitedAt = 0
  const after = apple(songs, answer)
  const actual = await plan(lists)
  expect(actual.error).toBeInstanceOf(AppleReadLimited)
  expect(retryAt(actual)).toBe(limitedAt + 90000)
  expect(after.count - before.count).toBeLessThanOrEqual(3)

  // A short limit is waited out, then lookups go one at a time.
  const short = limited('2')
  let hit = false
  const waited = apple(songs, ({ n }) => {
    if (n === 9) waited.peak = 0
    if (n !== 5 || hit) return
    hit = true
    return short()
  })
  const recovered = await plan(lists)
  expect(recovered.value?.additions.apple).toHaveLength(20)
  expect(waited.asked.slice(-11)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19])
  expect(waited.count).toBe(21)
  expect(waited.peak).toBe(1)
})

it('starts nothing after the run is stopped', async () => {
  const songs = list(20)
  const controller = new AbortController()
  const diagnostics = monitorSync(controller.signal)
  const stats = apple(songs, ({ count }) => {
    if (count === 8) setTimeout(() => controller.abort(Error('Stopped')), 20)
    return undefined
  })
  const { error } = await plan({ apple: [], spotify: songs }, controller.signal)
  expect(error?.message).toBe('Stopped')
  expect(stats.count).toBe(8)
  expect(diagnostics.incidents).toEqual([])
})
