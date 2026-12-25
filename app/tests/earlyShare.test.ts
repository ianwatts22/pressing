import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import { convexTest } from 'convex-test'
import { convexToJson, type Value } from 'convex/values'
import schema from '../convex/schema'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import { currentShare, requestShare, takeEarlyShare } from '../src/earlyShare'
import { hashOf, newKey, seal, shareData, unseal } from '../src/sharing'
import { demo } from '../engine'

const url = 'https://happy-animal-123.convex.cloud'
const modules = import.meta.glob('../convex/**/*.ts')
const data = shareData(demo())
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', {})
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// Answers the official client's request with the real query.
async function setup() {
  const t = convexTest(schema, modules)
  const editKey = newKey()
  const key = newKey()
  const ciphertext = await seal(data, key)
  const { id } = await t.mutation(api.shares.publish, { mode: 'sync', editKey, ciphertext })
  const read = () => t.query(api.shares.read, { id })
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ status: 'success', value: convexToJson((await read()) as Value), logLines: [] }),
  )
  vi.stubGlobal('fetch', fetch)
  return { t, id, key, editKey, read, fetch, hash: hashOf({ id, key }) }
}

test('a shared link gets the same row as the subscription and sends only the public id', async () => {
  const { id, key, hash, read, fetch } = await setup()
  requestShare(hash, url)
  const row = await takeEarlyShare(id)
  expect(row).toEqual(await read())
  expect(await unseal(row!.ciphertext, key)).toEqual(data)
  expect(fetch).toHaveBeenCalledOnce()
  const [address, init] = fetch.mock.calls[0]!
  expect(address).toBe(url + '/api/query')
  expect(JSON.parse(init.body as string)).toMatchObject({ path: 'shares:read', args: [{ id }] })
  expect(JSON.stringify([address, init])).not.toContain(key)
  expect(JSON.stringify(window)).not.toContain(key)
})
test('no request without a complete link and a backend', async () => {
  const { id, hash, fetch } = await setup()
  for (const [link, backend] of [
    ['', url],
    ['#listen=', url],
    [hash.slice(0, -1), url],
    [hash, undefined],
    [hash, ''],
  ] as const) {
    requestShare(link, backend)
    expect(window.earlyShare).toBeUndefined()
  }
  expect(await takeEarlyShare(id)).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
})
test('failed requests leave the link to the subscription', async () => {
  const { id, hash } = await setup()
  const answers: (() => Promise<Response>)[] = [
    () => Promise.reject(new TypeError('Failed to fetch')),
    async () => new Response('unavailable', { status: 503 }),
    async () => new Response('<html>', { status: 200 }),
    async () => Response.json({ status: 'error', errorMessage: 'Server Error', logLines: [] }),
    async () => Response.json({ status: 'success', value: null, logLines: [] }),
  ]
  for (const answer of answers) {
    vi.stubGlobal('window', {})
    vi.stubGlobal('fetch', answer)
    requestShare(hash, url)
    expect(await takeEarlyShare(id)).toBeUndefined()
  }
  vi.stubGlobal('window', {})
  requestShare(hash, 'not an address')
  expect(await takeEarlyShare(id)).toBeUndefined()
})
test('a revoked or expired link is never opened early', async () => {
  const { id, hash } = await setup()
  requestShare(hash, url)
  await window.earlyShare!.row
  vi.setSystemTime(Date.now() + 31 * 86_400_000)
  expect(await takeEarlyShare(id)).toBeUndefined()

  const next = await setup()
  await next.t.mutation(api.shares.revoke, { id: next.id, editKey: next.editKey })
  vi.stubGlobal('window', {})
  requestShare(next.hash, url)
  expect(await takeEarlyShare(next.id)).toBeUndefined()
})
test('the subscription overrides the early row on revision and revocation', async () => {
  const { t, id, hash, editKey, read } = await setup()
  requestShare(hash, url)
  const early = await takeEarlyShare(id)
  expect(currentShare(undefined, early)).toBe(early)
  const ciphertext = await seal({ ...data, name: 'Second' }, newKey())
  await t.mutation(api.shares.revise, { id, editKey, revision: 1, ciphertext })
  expect(currentShare(await read(), early)).toMatchObject({ revision: 2, ciphertext })
  await t.mutation(api.shares.revoke, { id, editKey })
  expect(currentShare(await read(), early)).toBeNull()
})
test('an early row is used once, only for its own link, and never after the app has looked', async () => {
  const { id, hash, fetch } = await setup()
  requestShare(hash, url)
  expect(await takeEarlyShare('another' as Id<'shares'>)).toBeUndefined()
  expect(await takeEarlyShare(id)).toBeUndefined()
  requestShare(hash, url)
  expect(await takeEarlyShare(id)).toBeUndefined()
  expect(fetch).toHaveBeenCalledOnce()
})
