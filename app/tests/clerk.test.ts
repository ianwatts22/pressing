import { afterEach, expect, it, vi } from 'vitest'
import proxy from '../api/clerk'

const origin = 'https://example.vercel.app'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function setup() {
  vi.stubEnv('VITE_ACCOUNT_ORIGIN', origin)
  vi.stubEnv(
    'VITE_CLERK_PUBLISHABLE_KEY',
    'pk_live_' + Buffer.from('clerk.example.vercel.app$').toString('base64'),
  )
  vi.stubEnv('CLERK_SECRET_KEY', 'sk_live_fixture')
  const send = vi.fn(async (_url: string, _init: RequestInit) => new Response('ok'))
  vi.stubGlobal('fetch', send)
  return send
}

it('only forwards the configured production host and proxy path', async () => {
  const send = setup()
  for (const url of [
    origin + '/api/clerk',
    origin + '/__clerkother',
    'https://preview.example.com/__clerk',
  ]) {
    expect((await proxy.fetch(new Request(url))).status).toBe(404)
  }
  vi.stubEnv('CLERK_SECRET_KEY', '')
  expect((await proxy.fetch(new Request(origin + '/__clerk'))).status).toBe(404)
  expect(send).not.toHaveBeenCalled()
})

it('proxies Clerk sign-in with the canonical origin, query and body and prevents caching', async () => {
  const send = setup()
  const response = await proxy.fetch(
    new Request(origin + '/__clerk/v1/client?version=1', {
      method: 'POST',
      body: 'test',
      headers: { 'x-forwarded-host': 'unused.invalid', 'x-vercel-id': 'trace' },
    }),
  )
  const [url, init] = send.mock.calls[0]!
  expect(url).toBe('https://frontend-api.clerk.dev/v1/client?version=1')
  expect(init.method).toBe('POST')
  expect(await new Response(init.body).text()).toBe('test')
  const headers = new Headers(init.headers)
  expect(headers.get('Clerk-Proxy-Url')).toBe(origin + '/__clerk')
  expect(headers.has('x-vercel-id')).toBe(false)
  expect(headers.get('Clerk-Secret-Key')).toBe('sk_live_fixture')
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(response.headers.has('Clerk-Secret-Key')).toBe(false)
})
