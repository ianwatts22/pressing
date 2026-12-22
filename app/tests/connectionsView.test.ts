import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { accountOrigin } from '../engine/connections'

const enabled = vi.hoisted(() => vi.fn())
vi.mock('convex/react', () => ({ useQuery: enabled, useAction: () => vi.fn(), useMutation: () => vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  enabled.mockReset()
})

it('shows an action only for configured providers, in the authorized account on its canonical origin', async () => {
  const { Connections } = await import('../src/Connections')
  const render = () => renderToStaticMarkup(createElement(Connections))
  enabled.mockReturnValue({ apple: true, spotify: false })
  vi.stubGlobal('location', { origin: 'https://preview.test' })
  expect(render()).toBe('')
  vi.stubGlobal('location', { origin: accountOrigin })
  expect(render()).toContain('Reconnect Apple Music')
  expect(render()).not.toContain('Reconnect Spotify')
  enabled.mockReturnValue({ apple: true, spotify: true })
  expect(render()).toContain('Reconnect Spotify')
  enabled.mockReturnValue(null)
  expect(render()).toBe('')
})

it('scrubs the callback and consumes tab state before rendering any account UI', async () => {
  const replaceState = vi.fn()
  const removeItem = vi.fn()
  vi.stubGlobal('window', {})
  vi.stubGlobal('history', { replaceState, state: null })
  vi.stubGlobal('location', {
    origin: accountOrigin,
    pathname: '/auth/spotify/callback',
    search: '?code=private&state=unknown',
  })
  vi.stubGlobal('sessionStorage', { getItem: () => null, removeItem })
  const { Connections } = await import('../src/Connections')
  expect(replaceState).toHaveBeenCalledWith(null, '', '/account')
  expect(removeItem).toHaveBeenCalledTimes(1)
  enabled.mockReturnValue({ apple: true, spotify: true })
  const html = renderToStaticMarkup(createElement(Connections))
  expect(html).toContain('open=""')
  expect(html).not.toContain('private')
})

it('consumes a valid callback once and never writes a code to storage', async () => {
  vi.stubGlobal('window', {})
  const replaceState = vi.fn()
  vi.stubGlobal('history', { state: null, replaceState })
  vi.stubGlobal('location', {
    origin: accountOrigin,
    pathname: '/auth/spotify/callback',
    search: '?code=fake&state=one',
  })
  const setItem = vi.fn()
  vi.stubGlobal('sessionStorage', {
    getItem: () =>
      JSON.stringify({
        state: 'one',
        verifier: 'random',
        revision: 'rev',
        issuedAt: Date.now(),
        spki: 'public',
      }),
    removeItem: vi.fn(),
    setItem,
  })
  const { takeCallback } = await import('../src/spotifyReturn')
  expect(replaceState).toHaveBeenCalledWith(null, '', '/account')
  expect(takeCallback()?.grant.code).toBe('fake')
  expect(takeCallback()).toBeUndefined()
  expect(setItem).not.toHaveBeenCalled()
})
it('leaves unrelated and preview URLs alone', async () => {
  vi.stubGlobal('window', {})
  const replaceState = vi.fn()
  vi.stubGlobal('history', { state: null, replaceState })
  vi.stubGlobal('location', {
    origin: 'https://preview.example.org',
    pathname: '/auth/spotify/callback',
    search: '?code=fake',
  })
  const { takeCallback } = await import('../src/spotifyReturn')
  expect(takeCallback()).toBeUndefined()
  expect(replaceState).not.toHaveBeenCalled()
})
it('guides a first connection one service at a time before offering playlist selection', async () => {
  vi.stubGlobal('location', { origin: accountOrigin })
  const { Connections } = await import('../src/Connections')
  const render = (spotify: boolean, apple: boolean) =>
    renderToStaticMarkup(createElement(Connections, { initial: { spotify, apple, expires: 1 } }))
  expect(render(false, false)).toContain('Connect Spotify')
  expect(render(false, false)).not.toContain('Connect Apple Music')
  expect(render(true, false)).toContain('Connect Apple Music')
  expect(render(true, false)).not.toContain('Choose playlists')
  expect(render(true, true)).toContain('Choose playlists')
  expect(render(true, true)).not.toContain('Reconnect')
})
