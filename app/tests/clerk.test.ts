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

const script = '/npm/@clerk/clerk-js@6.50.6/dist/clerk.browser.js'
const held = 'private, no-store'

async function cache(
  send: ReturnType<typeof setup>,
  { path = script, status = 200, control = 'public, max-age=60' as string | null, headers = {} as HeadersInit, init = {} },
) {
  const reply = new Headers(headers)
  if (control !== null) reply.set('Cache-Control', control)
  send.mockResolvedValueOnce(new Response(null, { status, headers: reply }))
  const response = await proxy.fetch(new Request(origin + '/__clerk' + path, init))
  expect(response.status).toBe(status)
  return response.headers.get('cache-control')
}

it('lets only the browser keep Clerk scripts, for as long as Clerk allows', async () => {
  const send = setup()
  expect(await cache(send, {})).toBe('private, max-age=60')
  expect(await cache(send, { control: 'max-age=60, Public, immutable' })).toBe(
    'max-age=60, private, immutable',
  )
  expect(await cache(send, { path: script + '?v=1' })).toBe('private, max-age=60')
  expect(await cache(send, { status: 304, headers: { ETag: '"a"' } })).toBe('private, max-age=60')

  send.mockResolvedValueOnce(
    new Response('script', {
      headers: {
        'Cache-Control': 'public, max-age=60',
        'Set-Cookie': '__cf_bm=a; HttpOnly; Secure; Path=/; Domain=frontend-api.clerk.dev; SameSite=None',
        'CDN-Cache-Control': 'max-age=60',
        'Vercel-CDN-Cache-Control': 'max-age=60',
        ETag: '"a"',
        Vary: 'Accept-Encoding, Origin',
      },
    }),
  )
  const file = await proxy.fetch(new Request(origin + '/__clerk' + script))
  expect(await file.text()).toBe('script')
  expect(file.headers.has('Set-Cookie')).toBe(false)
  expect(file.headers.has('CDN-Cache-Control')).toBe(false)
  expect(file.headers.has('Vercel-CDN-Cache-Control')).toBe(false)
  expect(file.headers.get('ETag')).toBe('"a"')
  expect(file.headers.get('Vary')).toBe('Accept-Encoding, Origin')

  send.mockResolvedValueOnce(
    new Response(null, { status: 307, headers: { 'Cache-Control': 'public, max-age=60', Location: script } }),
  )
  const latest = await proxy.fetch(
    new Request(origin + '/__clerk/npm/@clerk/clerk-js@6/dist/clerk.browser.js'),
  )
  expect(latest.status).toBe(307)
  expect(latest.headers.get('Location')).toBe(origin + '/__clerk' + script)
  expect(latest.headers.get('Cache-Control')).toBe('private, max-age=60')
})

it.each([
  ['a session path', { path: '/v1/client' }],
  ['a path that leaves npm', { path: '/npm/@clerk/../../v1/client' }],
  ['an encoded path that leaves npm', { path: '/npm/@clerk/%2e%2e/%2E%2E/v1/client' }],
  ['a backslash path that leaves npm', { path: '/npm/@clerk/..\\..\\v1\\client' }],
  ['an encoded slash', { path: '/npm/@clerk/..%2f..%2fv1/client' }],
  ['a double encoded path', { path: '/npm/@clerk/%252e%252e/v1/client' }],
  ['a double slash', { path: '/npm/@clerk//v1/client' }],
  ['a leading double slash', { path: '//npm/@clerk/clerk-js@6/dist/clerk.browser.js' }],
  ['a similar prefix', { path: '/npmx/@clerk/clerk-js@6/dist/clerk.browser.js' }],
  ['npm itself', { path: '/npm/' }],
  ['a script name in the query', { path: '/v1/client?/npm/@clerk/clerk-js@6/dist/clerk.browser.js' }],
  ['HEAD', { init: { method: 'HEAD' } }],
  ['POST', { init: { method: 'POST', body: 'x' } }],
  ['part of a file', { status: 206, init: { headers: { Range: 'bytes=1-' } } }],
  ['a missing file', { status: 404 }],
  ['a rate limit', { status: 429 }],
  ['a Clerk error', { status: 500 }],
  ['a cookie', { headers: { 'Set-Cookie': 'a=b' } }],
  ['a cookie for this host', { headers: { 'Set-Cookie': 'a=b; Domain=' + new URL(origin).hostname } }],
  ['a cookie for a parent domain', { headers: { 'Set-Cookie': 'a=b; domain=.vercel.app; Path=/' } }],
  [
    'a cookie beside a foreign one',
    {
      headers: [
        ['Set-Cookie', '__cf_bm=a; Domain=frontend-api.clerk.dev'],
        ['Set-Cookie', '__session=b; Path=/'],
      ] as [string, string][],
    },
  ],
  ['a private file', { control: 'private, max-age=60' }],
  ['a file without public', { control: 'max-age=60' }],
  ['a file that only mentions public', { control: 'x-public, not-public=1, max-age=60' }],
  ['no caching header', { control: null }],
])('never lets a browser keep %s', async (_name, options) => {
  expect(await cache(setup(), options)).toBe(held)
})

it('never lets a browser keep a script that was cut off on its way from Clerk', async () => {
  const send = setup()
  send.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start: (stream) => stream.enqueue(new TextEncoder().encode('half a scr')),
        pull: (stream) => stream.error(Error('terminated')),
      }),
      { headers: { 'Cache-Control': 'public, max-age=31536000' } },
    ),
  )
  const response = await proxy.fetch(new Request(origin + '/__clerk' + script))
  expect(response.status).toBe(502)
  expect(response.headers.get('cache-control')).toBe(held)
})
