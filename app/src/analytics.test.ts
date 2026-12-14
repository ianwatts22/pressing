import { afterEach, describe, expect, it, vi } from 'vitest'
import { capture, deliver, safeProperties } from './analytics'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('analytics allowlist', () => {
  it('keeps only fixed labels and buckets while dropping private input', () => {
    const privateInput = {
      mode: 'sync',
      service: 'Spotify',
      action: 'select',
      origin: 'shared',
      size: 3188,
      existing: true,
      name: 'My secret set',
      url: 'https://passtheset.vercel.app/studio#listen=private',
      trackId: 'private-track-id',
      key: 'private-key',
    }
    expect(safeProperties(privateInput)).toEqual({
      mode: 'sync',
      service: 'Spotify',
      action: 'select',
      origin: 'shared',
      size: '1001+',
      existing: true,
    })
  })

  it('rejects arbitrary labels and numerical surprises', () => {
    expect(
      safeProperties({
        mode: 'private name',
        service: 'my service',
        size: NaN,
      }),
    ).toEqual({})
    expect(safeProperties({ size: 0, add: 0, review: 11, reuse: -1 })).toEqual({
      size: '0',
      add: '0',
      review: '11-100',
    })
  })

  it('skips capture safely when random IDs are unavailable', () => {
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test')
    vi.stubEnv('VITE_POSTHOG_HOST', 'https://example.test')
    vi.stubGlobal('window', {})
    vi.stubGlobal('crypto', {})
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    expect(() => capture('landing_viewed')).not.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends only anonymous, explicit event data', () => {
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test')
    vi.stubEnv('VITE_POSTHOG_HOST', 'https://example.test')
    vi.stubGlobal('window', {})
    const fetch = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetch)

    capture('share_published', {
      mode: 'sync',
      kind: 'set',
      size: 12,
      url: 'https://pass-the-set.example/studio#listen=PRIVATE_KEY',
      name: 'PRIVATE_PLAYLIST',
    } as Parameters<typeof capture>[1])

    const [url, options] = fetch.mock.calls[0]!
    const body = JSON.parse(options.body)
    expect(url).toBe('https://example.test/i/v0/e/')
    expect(body.event).toBe('share_published')
    expect(body.properties).toEqual({
      $process_person_profile: false,
      $geoip_disable: true,
      app: 'pass-the-set',
      mode: 'sync',
      kind: 'set',
      size: '11-100',
    })
    expect(options.referrerPolicy).toBe('no-referrer')
    expect(JSON.stringify(body)).not.toMatch(/PRIVATE_KEY|PRIVATE_PLAYLIST|studio/)
  })

  it('does nothing without a configured public project token and host', () => {
    vi.stubEnv('VITE_POSTHOG_KEY', '')
    vi.stubEnv('VITE_POSTHOG_HOST', '')
    vi.stubGlobal('window', {})
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    capture('landing_viewed')
    expect(fetch).not.toHaveBeenCalled()
  })
})

it('reports only fixed operation names and categories on exceptions', () => {
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test')
  vi.stubEnv('VITE_POSTHOG_HOST', 'https://example.test')
  vi.stubGlobal('window', {})
  const send = vi.fn().mockResolvedValue({ ok: true })
  vi.stubGlobal('fetch', send)
  capture('$exception', {
    service: 'Spotify',
    phase: 'verify',
    outcome: 'unconfirmed',
    backoff: 'over_30s',
    retry: false,
    origin: 'private',
    action: 'sensitive name',
  })
  const event = JSON.parse(send.mock.calls[0]![1].body)
  expect(event.properties.$exception_list[0].value).toBe('Spotify / verify / unconfirmed')
  expect(event.properties.retry).toBe(false)
  expect(JSON.stringify(event)).not.toMatch(/private|sensitive/)
})

it('distinguishes a delivered health check from blocked or rejected reporting', async () => {
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test')
  vi.stubEnv('VITE_POSTHOG_HOST', 'https://example.test')
  vi.stubGlobal('window', {})
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError('blocked'))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 })),
  )
  expect(await deliver('monitoring_ready')).toBe(false)
  expect(await deliver('monitoring_ready')).toBe(false)
  expect(await deliver('monitoring_ready')).toBe(true)
})
