import { afterEach, expect, it, vi } from 'vitest'
import { cleanupProvider, CleanupRateLimited } from './cleanupProvider'

const id = 'p.private'
const name = 'Delete These'
const row = {
  type: 'library-playlists',
  id,
  attributes: { name, canEdit: true, isPublic: false },
}
const page = { data: [row] }
const library = 'https://api.music.apple.com/v1/me/library'

function setup(...responses: Response[]) {
  const log: string[] = []
  const fetch = vi.fn(async (_url: URL | string, init: RequestInit) => {
    log.push(init.method!)
    const response = responses.shift()
    if (!response) throw Error('Sensitive transport details')
    return response
  })
  vi.stubGlobal('fetch', fetch)
  const controller = new AbortController()
  const guard = vi.fn(async () => {
    log.push('guard')
  })
  const provider = cleanupProvider('developer', 'user', controller.signal, guard)
  return { provider, fetch, guard, controller, log }
}
afterEach(() => vi.unstubAllGlobals())

it('guards each write, uses the Apple library endpoint and verifies playlist access immediately before appending', async () => {
  const { provider, fetch, log } = setup(
    new Response(null, { status: 202 }),
    Response.json(page, { status: 201 }),
    Response.json(page),
    new Response(null, { status: 204 }),
  )
  await provider.save(['11', '12'])
  expect(await provider.create(name)).toBe(id)
  await provider.append(id, name, ['12', '11'])
  expect(log).toEqual(['guard', 'POST', 'guard', 'POST', 'GET', 'guard', 'POST'])
  const [save, create, verify, append] = fetch.mock.calls
  const url = new URL(save![0])
  expect(url.origin + url.pathname).toBe(library)
  expect(url.searchParams.get('ids[songs]')).toBe('11,12')
  expect(save![1].body).toBeUndefined()
  expect(String(create![0])).toBe(library + '/playlists')
  expect(JSON.parse(create![1].body as string)).toEqual({ attributes: { name, isPublic: false } })
  expect(String(verify![0])).toBe(library + '/playlists/' + id)
  expect(String(append![0])).toBe(library + '/playlists/' + id + '/tracks')
  expect(JSON.parse(append![1].body as string)).toEqual({
    data: [
      { type: 'songs', id: '12' },
      { type: 'songs', id: '11' },
    ],
  })
  for (const [, init] of fetch.mock.calls) {
    expect(init).toMatchObject({
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
    expect(new Headers(init.headers).get('Music-User-Token')).toBe('user')
  }
})

it.each([
  { canEdit: false },
  { canEdit: undefined },
  { isPublic: true },
  { isPublic: undefined },
  { isCollaborative: true },
  { name: 'Other playlist' },
])('rejects creation and append if playlist access changed %o', async (patch) => {
  const raw = { data: [{ ...row, attributes: { ...row.attributes, ...patch } }] }
  const { provider, fetch, guard } = setup(Response.json(raw), Response.json(raw, { status: 201 }))
  await expect(provider.append(id, name, ['11'])).rejects.toThrow(/private playlist/)
  expect(guard).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledTimes(1)
  await expect(provider.create(name)).rejects.toThrow(/private playlist/)
})

it('refuses wrong IDs, ambiguous responses or invalid playlist creation results', async () => {
  const { provider, fetch } = setup(
    Response.json({ data: [{ ...row, id: 'p.other' }] }),
    Response.json({ data: [row, row] }),
    Response.json({ data: [{ ...row, id: 'p.a/tracks' }] }, { status: 201 }),
    Response.json({ data: [row], errors: [{ detail: 'Sensitive' }] }, { status: 201 }),
  )
  await expect(provider.assertPrivate(id, name)).rejects.toThrow(/private playlist/)
  await expect(provider.assertPrivate(id, name)).rejects.toThrow(/private playlist/)
  await expect(provider.create(name)).rejects.toThrow(/private playlist/)
  await expect(provider.create(name)).rejects.toThrow(/private playlist/)
  expect(fetch).toHaveBeenCalledTimes(4)
})

it('rejects invalid, oversized or repeated identifiers before issuing any requests', async () => {
  const { provider, fetch } = setup()
  for (const ids of [
    [],
    ['0'],
    ['i.a'],
    ['11', '11'],
    ['12&ids[songs]=13'],
    Array.from({ length: 26 }, (_, i) => String(i + 1)),
  ]) {
    await expect(provider.save(ids)).rejects.toThrow()
    await expect(provider.append(id, name, ids)).rejects.toThrow()
  }
  await expect(provider.assertPrivate('p.test/tracks', name)).rejects.toThrow()
  await expect(provider.create(' ')).rejects.toThrow()
  await expect(provider.catalog(Array.from({ length: 51 }, (_, i) => String(i + 1)))).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})

it('checks cancellation and ownership at the last opportunity', async () => {
  const { provider, controller, fetch, guard } = setup(Response.json(page))
  guard.mockRejectedValueOnce(Error('lease expired'))
  await expect(provider.append(id, name, ['42'])).rejects.toThrow('lease expired')
  guard.mockImplementationOnce(async () => {
    controller.abort()
  })
  await expect(provider.save(['42'])).rejects.toThrow()
  await expect(provider.create(name)).rejects.toThrow()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('never retries ambiguous writes or exposes provider error details', async () => {
  const { provider, fetch } = setup(
    Response.json({ details: 'Sensitive' }, { status: 500 }),
    new Response(null, { status: 200 }),
  )
  await expect(provider.create(name)).rejects.toThrow('Apple Music did not confirm')
  await expect(provider.save(['42'])).rejects.toThrow('Apple Music did not confirm')
  await expect(provider.save(['42'])).rejects.toThrow('Apple Music did not confirm')
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('honors provider throttling even outside the browser', async () => {
  const { provider, fetch } = setup(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
  await expect(provider.create(name)).rejects.toMatchObject({ retryAfterMs: 120000 })
  await expect(provider.save(['22'])).rejects.toBeInstanceOf(CleanupRateLimited)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('reads exact song IDs from the user storefront using only the developer token for catalog requests', async () => {
  const song = (id: string) => ({
    id,
    type: 'songs',
    attributes: {
      name: 'Ocean',
      artistName: 'Sun',
      albumName: 'Wave',
      durationInMillis: 123000,
      isrc: 'ZZABC2600001',
    },
  })
  const { provider, fetch } = setup(
    Response.json({ data: [{ id: 'ca' }] }),
    Response.json({ data: [song('32'), song('31')] }),
    Response.json({ data: [song('99')] }),
  )
  expect((await provider.catalog(['31', '32'])).map((t) => t.id)).toEqual(['31', '32'])
  await expect(provider.catalog(['33'])).rejects.toThrow(/incomplete/)
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    '/v1/me/storefront',
    '/v1/catalog/ca/songs',
    '/v1/catalog/ca/songs',
  ])
  expect(new Headers(fetch.mock.calls[0]![1].headers).get('Music-User-Token')).toBe('user')
  for (const [, init] of fetch.mock.calls.slice(1)) {
    const headers = new Headers(init.headers)
    expect(headers.get('Authorization')).toBe('Bearer developer')
    expect(headers.has('Music-User-Token')).toBe(false)
  }
})
