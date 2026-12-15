import { expect, it, vi, afterEach } from 'vitest'
import { cueUrl, lookupSet, readSet, setLink } from './setLinks'

afterEach(() => vi.unstubAllGlobals())
it('strips tracking parameters and only retains a public media URL', () => {
  expect(cueUrl('https://youtu.be/abcdefghijk?si=extra&t=3', 3723)).toBe(
    'https://www.youtube.com/watch?v=abcdefghijk&t=3723s',
  )
  expect(cueUrl('https://soundcloud.com/example/mix?si=extra', 98)).toBe(
    'https://soundcloud.com/example/mix#t=1:38',
  )
  for (const value of [
    'https://soundcloud.com/example/mix/s-private',
    'https://soundcloud.com/example/mix?secret_token=secret',
    'https://youtube.com.example/watch?v=abcdefghijk',
    'https://soundcloud.com/example/sets/foo',
    'https://youtu.be/short',
  ])
    expect(setLink(value)).toBeUndefined()
})
it('keeps empty credits and attributes the source without trusting arbitrary links', () => {
  const set = readSet({
    found: true,
    title: 'Club',
    run_id: '64a2e138-4520-43f4-91e7-198b5c216ee9',
    url: 'https://example.com',
    tracks: [
      { start: 5, title: null, artist: null },
      { start: 149, artist: 'Calm', title: 'Daybreak (Unreleased)' },
      { start: 165.5, title: 'After\nMidnight', artist: 'The Wall' },
    ],
  })
  expect(set.byline).toBe('https://ryser.id/s/64a2e138-4520-43f4-91e7-198b5c216ee9')
  expect(set.counts).toMatchObject({ total: 3, unknown: 1, unreleased: 1, lookup: 1 })
  expect(set.cues.map((c) => c.startSeconds)).toEqual([5, 149, 165])
})
it('makes only one anonymous metadata query and handles a set with no results', async () => {
  const call = vi.fn(async () => Response.json({ found: false }))
  vi.stubGlobal('fetch', call)
  const signal = new AbortController().signal
  await expect(lookupSet('https://example.com/no', signal)).rejects.toThrow()
  expect(await lookupSet('https://soundcloud.com/example/mix?utm_ref=secret', signal)).toBeNull()
  expect(call).toHaveBeenCalledExactlyOnceWith(
    'https://ryser.id/api/public/tracklist?url=https%3A%2F%2Fsoundcloud.com%2Fexample%2Fmix',
    expect.objectContaining({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }),
  )
})

it('distinguishes a documented directory miss from a failed request', async () => {
  const call = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ found: false }, { status: 404 }))
    .mockResolvedValueOnce(new Response('Unavailable', { status: 404 }))
    .mockResolvedValueOnce(Response.json({ found: false }, { status: 503 }))
  vi.stubGlobal('fetch', call)
  const find = () => lookupSet('https://youtu.be/abcdefghijk', new AbortController().signal)
  await expect(find()).resolves.toBeNull()
  await expect(find()).rejects.toThrow()
  await expect(find()).rejects.toThrow()
})
