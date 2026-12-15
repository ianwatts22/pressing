import { afterEach, expect, it, vi } from 'vitest'
import { checkWrite, cooldown, onOperation, phaseOf, retryDelay, writeResult } from './operations'
import { spotifyPlaylists } from './readers'
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function storage() {
  vi.stubGlobal('window',{})
  const map = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    setItem: (k: string, v: string) => map.set(k, v),
    getItem: (k: string) => map.get(k),
    removeItem: (k: string) => map.delete(k),
  })
  return map
}
it('turns a short 429 and recovery into fixed labels with no request data', async () => {
  vi.useFakeTimers()
  storage()
  const events: unknown[] = []
  const stop = onOperation((event) => events.push(event))
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ message: 'private' }, { status: 429, headers: { 'Retry-After': '2' } }),
      )
      .mockResolvedValueOnce(Response.json({ total: 0, items: [], offset: 0, next: null })),
  )
  const result = spotifyPlaylists('private')
  await vi.runAllTimersAsync()
  expect(await result).toEqual([])
  stop()
  expect(events).toEqual([
    { service: 'Spotify', phase: 'directory', outcome: 'rate_limit', delay: 2000, retry: true },
    { service: 'Spotify', phase: 'directory', outcome: 'recovered', delay: 0, retry: false },
  ])
  expect(phaseOf(new URL('https://example.org/v1/playlists/private/items'))).toBe('playlist')
})
it('holds writes across sessions until Retry-After without blocking the other provider', () => {
  vi.useFakeTimers()
  const map = storage()
  writeResult('Apple Music', new Response(null, { status: 429, headers: { 'Retry-After': '75' } }))
  expect(() => checkWrite('Apple Music')).toThrow('75 seconds')
  expect(() => checkWrite('Spotify')).not.toThrow()
  expect(cooldown('Apple Music', 3000)).toBe(75000)
  vi.advanceTimersByTime(75001)
  checkWrite('Apple Music')
  expect(map.size).toBe(0)
  expect(retryDelay(new Response(null, { headers: { 'Retry-After': 'bad' } }), 1500)).toBe(1500)
})

it('accepts seconds and HTTP dates but never treats malformed delays as past dates', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-14T18:00:00Z'))
  const wait = (value: string) => retryDelay(new Response(null, { headers: { 'Retry-After': value } }), 1500)
  expect(wait('Mon, 14 Dec 2026 18:00:45 GMT')).toBe(45000)
  expect(wait('0')).toBe(0)
  for (const bad of ['1.5', '-1', '2026-12-14', 'bad', '9'.repeat(400)]) expect(wait(bad)).toBe(1500)
})
