import { it, expect, afterEach, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { generateKeyPairSync } from 'node:crypto'
import { api as client, internal } from '../convex/_generated/api'
import schema from '../convex/schema'
import { seal, unseal } from '../engine/privateGrant'
import { anchorFor } from '../engine/pairSync'
import { demo } from '../engine/sample'
import { SearchPaused } from '../engine/searchGate'
import { planPair, WriteDeclined } from '../engine/pairSync'

const providers = vi.hoisted(() => vi.fn())
vi.mock('../engine/pairProviders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../engine/pairProviders')>()),
  pairProviders: providers,
}))
const modules = import.meta.glob('../convex/**/*.ts')
const api = internal.pairs
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'der' })
  .toString('base64')
const signingKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString()
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})
async function setup() {
  vi.useFakeTimers()
  vi.stubEnv('DIAL_ENCRYPTION_KEY', privateKey)
  vi.stubEnv('APPLE_MUSIC_TEAM_ID', 'test')
  vi.stubEnv('APPLE_MUSIC_KEY_ID', 'test')
  vi.stubEnv('APPLE_MUSIC_PRIVATE_KEY', signingKey)
  const t = convexTest(schema, modules)
  const binding = { apple: 'p.test', spotify: 'a'.repeat(22), appleName: 'A', spotifyName: 'B' }
  const grant = seal({
    binding,
    owner: 'me',
    public: true,
    appleVisibility: 'private',
    client: 'client',
    refresh: 'refresh',
    user: 'apple',
  })
  const [a, b, c] = demo().source
  const lists = { apple: [a!, b!], spotify: [c!, a!] }
  const anchor = await anchorFor(lists)
  const provider = {
    owners: vi.fn(async () => ({ owner: 'me', appleVisibility: 'private', public: true })),
    read: vi.fn(async () => structuredClone(lists)),
    plan: vi.fn(async () => ({ additions: { apple: [c!], spotify: [b!] }, held: 0, deferred: 0 })),
    append: vi.fn(async (side: 'apple' | 'spotify', items: typeof lists.apple) => {
      lists[side].push(...items)
    }),
  }
  providers.mockReturnValue(provider)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ access_token: 'token', refresh_token: 'rotated', scope: 'playlist-modify-public' }),
    ),
  )
  const input = { apple: binding.apple, spotify: binding.spotify, grant, anchor, cadence: 'daily' as const }
  const id = await t.mutation(api.enroll, input)
  const run = async () => {
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    return (await t.query(api.list, {}))[0]
  }
  return { t, id, input, provider, run, lists }
}
it('serializes triggers, isolates bindings and skips searches on unchanged daily runs', async () => {
  const { t, id, input, provider, run, lists } = await setup()
  expect(await t.mutation(api.control, { id, command: 'sync' })).toBe(false)
  await expect(t.mutation(api.enroll, { ...input, apple: 'p.other' })).rejects.toThrow()
  expect(await t.mutation(internal.daily.reserve, { target: input.spotify })).toBeNull()
  expect(await run()).toMatchObject({
    phase: 'verified',
    addedApple: 1,
    addedSpotify: 1,
    coverage: { apple: 3, spotify: 3, shared: 3, appleRepeats: 0, spotifyRepeats: 0 },
  })
  expect(provider.append).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(86400000)
  await t.mutation(api.tick, {})
  expect(await run()).toMatchObject({ phase: 'unchanged', coverage: { shared: 3 } })
  expect(provider.plan).toHaveBeenCalledTimes(1)
  lists.apple.pop()
  expect(await t.mutation(api.control, { id, command: 'sync' })).toBe(true)
  expect(await run()).toMatchObject({ phase: 'changed' })
  expect(provider.append).toHaveBeenCalledTimes(2)
})
it('blocks automatic retries when the first write might have succeeded', async () => {
  const { provider, t, id, run } = await setup()
  provider.append.mockRejectedValueOnce(Error('lost response'))
  expect(await run()).toMatchObject({ phase: 'pending' })
  expect(await t.mutation(api.control, { id, command: 'sync' })).toBe(false)
  vi.advanceTimersByTime(8 * 86400000)
  await t.mutation(api.tick, {})
  await run()
  expect(provider.append).toHaveBeenCalledTimes(1)
})
it('holds writes on ownership or visibility change, and disconnect erases the connection', async () => {
  const { t, provider, id, run } = await setup()
  provider.owners.mockResolvedValueOnce({ owner: 'me', appleVisibility: 'private', public: false })
  expect(await run()).toMatchObject({ phase: 'failed' })
  expect(provider.append).not.toHaveBeenCalled()
  expect(await t.mutation(api.control, { id, command: 'disconnect' })).toBe(true)
  expect(await t.query(api.list, {})).toEqual([])
})
it('preserves one side of a preview when the other is budget limited', async () => {
  const { lists } = await setup()
  const plan = await planPair(lists, async (side, t) => {
    if (side === 'spotify') throw new SearchPaused('budget', 5000)
    return [t]
  })
  expect(plan.additions.apple).toHaveLength(1)
  expect(plan.additions.spotify).toEqual([])
  expect(plan.deferred).toBe(1)
})
it('checks both visibility settings before making changes', async () => {
  const { provider, run } = await setup()
  provider.owners.mockResolvedValueOnce({ owner: 'me', public: true, appleVisibility: 'public' })
  expect(await run()).toMatchObject({ phase: 'failed' })
  expect(provider.append).not.toHaveBeenCalled()
})
it('records a definitive refusal after a confirmed Apple write without replaying it', async () => {
  const { provider, run, lists } = await setup()
  provider.append
    .mockImplementationOnce(async (side, items) => {
      lists[side].push(...items)
    })
    .mockRejectedValueOnce(new WriteDeclined(429))
  expect(await run()).toMatchObject({ phase: 'cooldown', addedApple: 1, addedSpotify: 0 })
  expect(provider.append).toHaveBeenCalledTimes(2)
})

const otherList = { apple: 'p.new', spotify: 'b'.repeat(22), appleName: 'Night drive', spotifyName: 'Road' }
async function managed(enable = true) {
  const data = await setup()
  await data.run()
  const { t, id, provider, lists } = data
  lists.apple.pop()
  lists.spotify.pop()
  vi.clearAllMocks()
  const issuer = 'https://issuer.example',
    subject = 'user_a'
  vi.stubEnv('CLERK_JWT_ISSUER_DOMAIN', issuer)
  const viewer = t.withIdentity({ issuer, subject })
  const stranger = t.withIdentity({ issuer, subject: 'user_b' })
  await viewer.mutation(client.users.ensure)
  await t.mutation(internal.daily.connect, {
    source: 'p.daily',
    market: 'us',
    target: 'z'.repeat(22),
    owner: 'me',
    grant: 'private',
    seen: [],
  })
  await t.mutation(internal.users.linkPersonalSyncs, {
    subject,
    pair: id,
    dailyTarget: 'z'.repeat(22),
    pairName: 'Original',
  })
  const toggle = (enabled: boolean) =>
    t.mutation(internal.users.setConnectedTools, { subject, pair: id, enabled })
  if (enable) await toggle(true)
  return {
    ...data,
    viewer,
    stranger,
    toggle,
    provider,
    run: async () => {
      await t.finishAllScheduledFunctions(() => {
        vi.advanceTimersByTime(1)
      })
    },
  }
}
it('requires separate approval for music access, bound to the exact account', async () => {
  const { t, viewer, stranger, toggle } = await managed(false)
  for (const user of [viewer, t, stranger]) {
    expect(await user.query(client.users.connected)).toBe(false)
    await expect(user.action(client.pairRunner.directory, {})).rejects.toThrow()
    await expect(user.action(client.pairRunner.scan)).rejects.toThrow()
    await expect(user.action(client.pairRunner.library)).rejects.toThrow()
    await expect(
      user.action(client.pairRunner.playlistDuplicates, { side: 'apple', id: 'p.local', name: 'Dial' }),
    ).rejects.toThrow()
    await expect(user.action(client.pairRunner.preview, otherList)).rejects.toThrow()
  }
  await toggle(true)
  expect(await viewer.query(client.users.connected)).toBe(true)
  expect(await stranger.query(client.users.connected)).toBe(false)
  await expect(stranger.action(client.pairRunner.preview, otherList)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})
it('previews without writes or search, consumes the ticket once and shares a single rotating connection', async () => {
  const { t, id, viewer, stranger, provider, run } = await managed()
  const preview = await viewer.action(client.pairRunner.preview, otherList)
  expect(preview).toMatchObject({
    appleCount: 2,
    spotifyCount: 2,
    shared: 1,
    public: true,
    appleVisibility: 'private',
  })
  expect(provider.plan).not.toHaveBeenCalled()
  expect(provider.append).not.toHaveBeenCalled()
  const args = { ticket: preview.ticket }
  await expect(stranger.mutation(client.users.confirm, args)).rejects.toThrow()
  await viewer.mutation(client.users.confirm, args)
  await expect(viewer.mutation(client.users.confirm, args)).rejects.toThrow()
  expect(await t.mutation(api.control, { id, command: 'sync' })).toBe(false)
  await run()
  expect(provider.append).toHaveBeenCalledTimes(2)
  expect((await viewer.query(client.users.syncStatus)).at(-1)).toMatchObject({
    name: 'Night drive',
    state: 'verified',
    coverage: { shared: 3, apple: 3, spotify: 3 },
  })
  expect(await stranger.query(client.users.syncStatus)).toEqual([])
  const rows = await t.run((ctx) => ctx.db.query('playlistPairs').collect())
  expect(unseal(rows.find((r) => r.parent)!.grant)).toEqual({
    binding: otherList,
    owner: 'me',
    public: true,
    appleVisibility: 'private',
  })
  expect(unseal(rows.find((r) => !r.parent)!.grant)).toMatchObject({
    refresh: 'rotated',
    binding: { apple: 'p.test' },
  })
  expect(await t.mutation(api.control, { id, command: 'disconnect' })).toBe(false)
})
it('does not write if the playlist changed after preview', async () => {
  const { viewer, provider, lists, run } = await managed()
  const { ticket } = await viewer.action(client.pairRunner.preview, otherList)
  lists.apple.reverse()
  await viewer.mutation(client.users.confirm, { ticket })
  await run()
  expect(provider.append).not.toHaveBeenCalled()
  const changed = (await viewer.query(client.users.syncStatus)).at(-1)!
  expect(changed.state).toBe('changed')
  const id = changed.pairId!
  lists.apple.reverse()
  expect(await viewer.mutation(client.users.syncNow, { id, review: 'inspect' })).toBe('started')
  await run()
  expect((await viewer.query(client.users.syncStatus)).at(-1)).toMatchObject({
    state: 'changed',
    checked: 0,
    changes: [],
  })
  expect(await viewer.mutation(client.users.syncNow, { id, review: 'resume' })).toBe('started')
  await run()
  expect((await viewer.query(client.users.syncStatus)).at(-1)).toMatchObject({
    state: 'ready',
    checked: 0,
    cadence: 'daily',
  })
  expect(provider.append).not.toHaveBeenCalled()
})
it('rejects reused playlists, wrong owners, revoked tools and expired previews', async () => {
  const { viewer, provider, toggle } = await managed()
  for (const apple of ['p.daily', 'p.test']) {
    await expect(viewer.action(client.pairRunner.preview, { ...otherList, apple })).rejects.toThrow()
    vi.advanceTimersByTime(2000)
  }
  expect(fetch).not.toHaveBeenCalled()
  provider.owners.mockResolvedValueOnce({ owner: 'other', public: true, appleVisibility: 'private' })
  await expect(viewer.action(client.pairRunner.preview, otherList)).rejects.toThrow()
  vi.advanceTimersByTime(2000)
  const a = await viewer.action(client.pairRunner.preview, otherList)
  vi.advanceTimersByTime(601000)
  await expect(viewer.mutation(client.users.confirm, { ticket: a.ticket })).rejects.toThrow()
  const b = await viewer.action(client.pairRunner.preview, otherList)
  await toggle(false)
  await expect(viewer.mutation(client.users.confirm, { ticket: b.ticket })).rejects.toThrow()
  expect(provider.append).not.toHaveBeenCalled()
})
it('limits the directory to personal playlists, marks existing jobs and returns no credentials', async () => {
  const { viewer } = await managed()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL | string) => {
      if (String(url).includes('accounts.spotify.com')) return Response.json({ access_token: 'secret' })
      if (String(url).includes('api.spotify.com'))
        return Response.json({
          items: [
            { id: 'a'.repeat(22), name: 'Original', owner: { id: 'me' }, public: true },
            { id: 'c'.repeat(22), name: 'Foreign', owner: { id: 'friend' }, public: true },
            { id: 'q'.repeat(22), name: 'Private', owner: { id: 'me' }, public: false },
          ],
          offset: 0,
          total: 3,
          next: null,
        })
      return Response.json({
        data: [
          { id: 'p.local', attributes: { name: 'Dial', canEdit: true, playParams: { globalId: 'p.daily' } } },
          { id: 'p.other', attributes: { name: 'Other', canEdit: false } },
        ],
      })
    }),
  )
  expect(await viewer.action(client.pairRunner.directory, {})).toEqual({
    spotifyAccess: 'public',
    apple: [{ id: 'p.local', sharedId: 'p.daily', name: 'Dial', linked: true }],
    spotify: [
      {
        id: 'a'.repeat(22),
        name: 'Original',
        linked: true,
        shareUrl: 'https://open.spotify.com/playlist/' + 'a'.repeat(22),
      },
    ],
  })
})
it('only reads Apple on demand and supports libraries without a transfer playlist', async () => {
  const { viewer } = await managed()
  const reads = vi.fn(async (_url: string | URL, _init?: RequestInit) => Response.json({ data: [] }))
  vi.stubGlobal('fetch', reads)
  expect(await viewer.action(client.pairRunner.scan)).toMatchObject({
    library: 0,
    playlists: 0,
    transferSize: 0,
  })
  await expect(viewer.action(client.pairRunner.scan)).rejects.toThrow()
  expect(reads).toHaveBeenCalledTimes(2)
  for (const [url, init] of reads.mock.calls) {
    expect(new URL(url).origin).toBe('https://api.music.apple.com')
    expect(init?.method ?? 'GET').toBe('GET')
  }
})

it('serializes review with scheduled writes in either start order', async () => {
  const { viewer, t, id, run } = await managed()
  const { until } = await viewer.mutation(internal.users.beginRead, { scan: true })
  expect(await t.mutation(api.control, { id, command: 'sync' })).toBe(false)
  expect(await viewer.mutation(internal.users.endRead, { id, until, scan: true })).toBe(true)
  vi.advanceTimersByTime(31000)
  expect(await t.mutation(api.control, { id, command: 'sync' })).toBe(true)
  await expect(viewer.action(client.pairRunner.scan)).rejects.toThrow()
  await run()
})
it('detects a linked public Apple playlist by its shared ID even with a different library ID', async () => {
  const { viewer, provider } = await managed()
  const owned = { owner: 'me', public: true, appleVisibility: 'public', sharedId: 'p.daily' }
  provider.owners.mockResolvedValueOnce(owned)
  await expect(viewer.action(client.pairRunner.preview, otherList)).rejects.toThrow()
  expect(provider.read).not.toHaveBeenCalled()
})
it('hands off the shared connection immediately when review releases it and ignores the watchdog', async () => {
  const { t, viewer, provider, id, run } = await managed()
  const { ticket } = await viewer.action(client.pairRunner.preview, otherList)
  const { until } = await viewer.mutation(internal.users.beginRead, { scan: true })
  await viewer.mutation(client.users.confirm, { ticket })
  const jobs = await t.query(api.list, {})
  expect(jobs[1]?.phase).toBe('ready')
  await viewer.mutation(internal.users.endRead, { id, until, scan: true })
  expect((await t.query(api.list, {}))[1]?.phase).toBe('checking')
  await run()
  expect(provider.append).toHaveBeenCalledTimes(2)
  const child = await t.query(api.forAppleAudit, { id: jobs[1]!.id })
  expect(unseal(child!.grant)).toMatchObject({ binding: { apple: 'p.test' }, refresh: 'rotated' })
  vi.advanceTimersByTime(601000)
  await run()
  expect(provider.append).toHaveBeenCalledTimes(2)
})

it('returns only publicly shareable playlist links, regardless of the playlist name', async () => {
  const { viewer } = await managed()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      if (String(url).includes('accounts.spotify.com'))
        return Response.json({
          access_token: 'secret',
          scope: 'playlist-read-private playlist-modify-private',
        })
      if (String(url).includes('api.spotify.com'))
        return Response.json({
          items: [{ id: 'z'.repeat(22), name: 'Public', public: false, owner: { id: 'me' } }],
          offset: 0,
          total: 1,
          next: null,
        })
      return Response.json({
        data: [true, false].map((isPublic, i) => ({
          id: 'p.list' + i,
          attributes: { name: 'Public', canEdit: true, isPublic, playParams: { globalId: 'pl.list' + i } },
        })),
      })
    }),
  )
  const { apple, spotify } = await viewer.action(client.pairRunner.directory, { readOnly: true })
  expect(apple[0]!.shareUrl).toBe('https://music.apple.com/playlist/pl.list0')
  expect(apple[1]!.shareUrl).toBeUndefined()
  expect(spotify[0]!.shareUrl).toBeUndefined()
})
it('only checks a selected playlist after revalidating its identity', async () => {
  const { viewer } = await managed()
  const reads = vi.fn(async () =>
    Response.json({ data: [{ id: 'p.local', attributes: { name: 'Renamed', canEdit: true } }] }),
  )
  vi.stubGlobal('fetch', reads)
  await expect(
    viewer.action(client.pairRunner.playlistDuplicates, { side: 'apple', id: 'p.local', name: 'Original' }),
  ).rejects.toThrow()
  expect(reads).toHaveBeenCalledTimes(1)
})
it('checks a linked playlist without a file or a playlist write', async () => {
  const { viewer } = await managed()
  const reads = vi.fn(async (url: string | URL, init?: RequestInit) => {
    expect(init?.method ?? 'GET').toEqual('GET')
    return Response.json({
      data: String(url).includes('/tracks')
        ? []
        : [{ id: 'p.local', attributes: { name: 'Dial', canEdit: true } }],
    })
  })
  vi.stubGlobal('fetch', reads)
  expect(
    await viewer.action(client.pairRunner.playlistDuplicates, { side: 'apple', id: 'p.local', name: 'Dial' }),
  ).toMatchObject({ count: 0, rows: [] })
  expect(reads).toHaveBeenCalledTimes(2)
})

it('checks private playlists with read access while only public edits are enabled', async () => {
  const { viewer } = await managed()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      if (String(url).includes('accounts.spotify.com'))
        return Response.json({
          access_token: 'secret',
          scope: 'playlist-read-private playlist-modify-public',
        })
      if (String(url).includes('api.spotify.com'))
        return Response.json({
          items: [{ id: 'z'.repeat(22), name: 'Personal', public: false, owner: { id: 'me' } }],
          offset: 0,
          total: 1,
          next: null,
        })
      return Response.json({ data: [] })
    }),
  )
  const { spotify } = await viewer.action(client.pairRunner.directory, { readOnly: true })
  expect(spotify).toHaveLength(1)
  expect(spotify[0]?.shareUrl).toBeUndefined()
})
it('returns a compressed private comparison without exposing credentials', async () => {
  const { viewer } = await managed()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ data: [] })),
  )
  const { songs } = await viewer.action(client.pairRunner.library)
  const stream = new Blob([songs]).stream().pipeThrough(new DecompressionStream('gzip'))
  expect(await new Response(stream).json()).toEqual([])
})

async function cleanupAccount(
  opts: {
    unrated?: boolean
    lostCreate?: 'recover' | 'collision' | 'changed'
    preflight429?: boolean
    shared?: boolean
    preflight?: boolean
    changedPair?: boolean
    throttle?: boolean
    dropResponse?: boolean
    noSave?: boolean
    overlap?: boolean
    stagedDrift?: boolean
  } = {},
) {
  const { t, viewer, stranger, toggle } = await managed()
  let privateReads = 0,
    scanned = false
  const library = ['100', '200', '300']
  let description = ''
  const names = new Map([['p.night', 'Night']])
  const lists = new Map([['p.night', opts.overlap ? ['100', '300', '200'] : ['100', '300']]])
  const posts: string[] = []
  const playlist = (id: string) => ({
    id,
    type: 'library-playlists',
    attributes: {
      name: names.get(id),
      description: { standard: description },
      canEdit: true,
      isPublic: false,
      isCollaborative: false,
      playParams: opts.shared && scanned ? { globalId: 'p.daily' } : undefined,
    },
  })
  const song = (id: string, lib: boolean) => {
    const old = ['100', '300'].includes(id)
    const title = Number(id) > 200 ? 'Forest' : 'Tide'
    const album = old ? 'Friday Hits' : 'Waves'
    const artistName = 'North'
    const ref = 'i.' + id
    return {
      type: lib ? 'library-songs' : 'songs',
      id: lib ? ref : id,
      attributes: {
        name: title,
        artwork: { url: `https://is1-ssl.mzstatic.com/image/thumb/${id}/{w}x{h}bb.jpg` },
        artistName,
        albumName: album,
        durationInMillis: 210000,
        isrc: Number(id) > 200 ? 'USXXX2600002' : 'USXXX2600001',
        contentRating: opts.unrated && Number(id) <= 200 ? undefined : 'explicit',
        discNumber: 1,
        trackNumber: 1,
        playParams: lib ? { id: ref, catalogId: id } : { id },
      },
      relationships: {
        albums: {
          data: [
            {
              attributes: {
                artistName: old ? 'Various Artists' : artistName,
                isCompilation: old,
                releaseDate: '2000-01-01',
              },
            },
          ],
        },
      },
    }
  }
  const data = (rows: unknown[], status = 200) => Response.json({ data: rows }, { status })
  const read = vi.fn(async (input: string | URL, options: RequestInit = {}) => {
    const url = new URL(input)
    if (url.hostname !== 'api.music.apple.com') throw Error('Unexpected service')
    const path = url.pathname.replace(/^\/v1\/me\/library/, '')
    const [, id] = path.match(/^\/playlists\/([^/]+)/) ?? []
    if (options.method === 'POST') {
      posts.push(path || 'save')
      if (opts.throttle && posts.length === 1)
        return new Response(null, { status: 429, headers: { 'Retry-After': '30' } })
      if (!path) {
        if (!opts.noSave) library.push(...url.searchParams.get('ids[songs]')!.split(','))
        return new Response(null, { status: 202 })
      }
      const body = JSON.parse(String(options.body))
      if (!id) {
        if (body.attributes.isPublic !== false) throw Error()
        names.set('p.stage', body.attributes.name)
        lists.set('p.stage', opts.lostCreate === 'changed' ? ['200'] : [])
        description = opts.lostCreate === 'collision' ? 'different' : body.attributes.description
        if (opts.lostCreate) throw Error('Lost create response')
        return data([playlist('p.stage')], 201)
      }
      lists.get(id)!.push(...body.data.map((i: { id: string }) => i.id))
      if (id === 'p.stage' && opts.stagedDrift) lists.get(id)!.push('200')
      if (id === 'p.night' && opts.dropResponse) throw Error('Dropped response')
      return new Response(null, { status: 204 })
    }
    if (path === '/v1/me/storefront') return data([{ id: 'us' }])
    if (path === '/v1/catalog/us/songs') {
      const ids = url.searchParams.get('ids')?.split(',') ?? ['300', '400']
      return data(
        ids.map((id) => {
          const track = song(id, false)
          if (scanned && opts.changedPair)
            track.attributes.durationInMillis += id === '100' ? -1000 : id === '200' ? 1000 : 0
          return track
        }),
      )
    }
    if (path === '/songs') return data(library.map((id) => song(id, true)))
    if (path === '/playlists') return data([...names.keys()].map(playlist))
    if (id && path.endsWith('/tracks')) return data(lists.get(id)!.map((id) => song(id, true)))
    if (id && opts.preflight429 && ++privateReads === 2)
      return new Response(null, { status: 429, headers: { 'Retry-After': '180' } })
    if (id && opts.preflight && ++privateReads === 2) return data([])
    if (id) return data([playlist(id)])
    throw Error('Unexpected request')
  })
  vi.stubGlobal('fetch', read)
  const scan = await viewer.action(client.pairRunner.scan, {})
  scanned = true
  const status = () => viewer.query(client.users.cleanupStatus, {})
  const view = await status()
  expect(view, scan.batchReason).toMatchObject({
    phase: 'preview',
    additions: opts.overlap ? 1 : 2,
    playlistCount: 1,
    items: [{ saved: !opts.overlap && !opts.unrated }, { saved: !!opts.overlap || !!opts.unrated }],
  })
  const ticket = view!.ticket
  const run = (step: 'prepare' | 'verify' | 'recheck' | 'dismiss') =>
    viewer.action(client.pairRunner.cleanup, { ticket, step })
  function remove(id: string) {
    library.splice(library.indexOf(id), 1)
    for (const songs of lists.values()) if (songs.includes(id)) songs.splice(songs.indexOf(id), 1)
  }
  return { t, run, viewer, stranger, toggle, posts, status, lists, library, ticket, remove }
}
it('prepares only selected overlaps, keeping the preferred song in place and verifying survivors', async () => {
  const { run, viewer, status, posts, lists, ticket, remove } = await cleanupAccount({ overlap: true })
  expect(await status()).toMatchObject({
    coverageBreakdown: { groups: 1, planned: 1, catalog: 1, overlaps: 1 },
    items: [
      {},
      {
        overlaps: ['Night'],
        fromArt: 'https://is1-ssl.mzstatic.com/image/thumb/100/160x160bb.jpg',
        toArt: 'https://is1-ssl.mzstatic.com/image/thumb/200/160x160bb.jpg',
      },
    ],
  })
  await expect(run('prepare')).rejects.toThrow()
  expect(posts).toEqual([])
  await viewer.action(client.pairRunner.cleanup, { ticket, step: 'prepare', selection: [1] })
  expect(await status()).toMatchObject({ phase: 'ready', remaining: 1, items: [{ saved: true }] })
  expect(posts).toEqual(['/playlists', '/playlists/p.stage/tracks'])
  expect(lists.get('p.stage')).toEqual(['100'])
  expect(lists.get('p.night')).toEqual(['100', '300', '200'])
  remove('100')
  await run('verify')
  expect(await status()).toMatchObject({ phase: 'done', remaining: 0 })
  expect(lists.get('p.night')).toEqual(['300', '200'])
})
it('prepares only an approved batch and verifies manual removals and all replacements', async () => {
  const { run, viewer, stranger, status, posts, lists, ticket, remove } = await cleanupAccount()
  expect(await stranger.query(client.users.cleanupStatus, {})).toBeNull()
  await expect(stranger.action(client.pairRunner.cleanup, { ticket, step: 'prepare' })).rejects.toThrow()
  await expect(
    viewer.action(client.pairRunner.cleanup, { ticket: 'forged', step: 'prepare' }),
  ).rejects.toThrow()
  await expect(run('verify')).rejects.toThrow()
  expect(posts).toEqual([])
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'ready', remaining: 2 })
  expect(lists.get('p.stage')).toEqual(['100', '300'])
  expect(lists.get('p.night')).toEqual(['100', '300', '200', '400'])
  await expect(run('prepare')).rejects.toThrow()
  await run('recheck')
  remove('100')
  await run('verify')
  expect(await status()).toMatchObject({ phase: 'partial', remaining: 1 })
  remove('300')
  await run('verify')
  expect(await status()).toMatchObject({ phase: 'done', remaining: 0 })
  expect(posts).toEqual(['save', '/playlists/p.night/tracks', '/playlists', '/playlists/p.stage/tracks'])
  await run('dismiss')
  expect(await status()).toBeNull()
})
it('permits a fresh attempt after an explicit rejection and the full Apple cooldown', async () => {
  const { run, posts, status } = await cleanupAccount({ throttle: true })
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'paused' })
  await expect(run('prepare')).rejects.toThrow()
  expect(posts).toEqual(['save'])
  vi.advanceTimersByTime(31000)
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'ready' })
})
it('resumes after a lost append response without duplicating a write', async () => {
  const { run, posts, status } = await cleanupAccount({ dropResponse: true })
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'paused' })
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'ready' })
  expect(posts.filter((p) => p === '/playlists/p.night/tracks')).toHaveLength(1)
})
it('never stages after an accepted but missing save and never blindly resends it', async () => {
  const { run, posts, status } = await cleanupAccount({ noSave: true })
  await run('prepare')
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'paused' })
  expect(posts).toEqual(['save'])
})
it('holds a changed playlist or revoked permission before writing', async () => {
  const { run, posts, lists, status, toggle } = await cleanupAccount()
  lists.get('p.night')!.reverse()
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'paused' })
  await toggle(false)
  await expect(run('prepare')).rejects.toThrow()
  expect(await status()).toBeNull()
  expect(posts).toEqual([])
})
it('holds the deletion instructions if another song is accidentally present', async () => {
  const { run, status } = await cleanupAccount({ stagedDrift: true })
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'paused' })
})
it('requires a fresh preview and hides dismissed plans', async () => {
  const { run, posts, status } = await cleanupAccount()
  vi.setSystemTime(Date.now() + 3600001)
  await expect(run('prepare')).rejects.toThrow()
  await run('dismiss')
  expect(await status()).toBeNull()
  await expect(run('prepare')).rejects.toThrow()
  expect(posts).toEqual([])
})
it('revokes ready state if someone alters the bin or removes a keeper before verification', async () => {
  const { run, lists, status, remove } = await cleanupAccount()
  await run('prepare')
  lists.get('p.stage')!.push('200')
  await run('recheck')
  expect(await status()).toMatchObject({ phase: 'blocked' })
  lists.get('p.stage')!.pop()
  remove('200')
  await run('verify')
  expect(await status()).toMatchObject({ phase: 'blocked' })
})

it('keeps the provider cooldown after dismiss and separates comparisons from plans', async () => {
  const { run, viewer } = await cleanupAccount({ throttle: true })
  await run('prepare')
  await run('dismiss')
  await expect(viewer.action(client.pairRunner.scan, {})).rejects.toThrow(/cooldown/)
  vi.advanceTimersByTime(31000)
  await viewer.action(client.pairRunner.scan, {})
  const view = await viewer.query(client.users.cleanupStatus, {})
  await viewer.action(client.pairRunner.cleanup, { ticket: view!.ticket, step: 'prepare' })
  vi.advanceTimersByTime(31000)
  await expect(viewer.action(client.pairRunner.scan, {})).rejects.toThrow(/busy/)
  expect((await viewer.action(client.pairRunner.library, {})).market).toEqual('us')
})
it('checks the fresh catalog pair against each other before any writes', async () => {
  const { run, posts, status } = await cleanupAccount({ changedPair: true })
  await run('prepare')
  expect(await status()).toMatchObject({
    phase: 'paused',
    reason: expect.stringContaining('recordings differ'),
  })
  expect(posts).toEqual([])
})
it('recovers when a final privacy read failed before the POST', async () => {
  const { run, posts, status } = await cleanupAccount({ preflight: true })
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'paused' })
  expect(posts).toEqual(['save'])
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'ready' })
})
it('excludes active syncs both before and after the plan was generated', async () => {
  const { t, viewer, run, posts, status } = await cleanupAccount()
  await t.mutation(api.enroll, {
    apple: 'p.night',
    spotify: 'c'.repeat(22),
    grant: 'secret',
    cadence: 'manual',
    anchor: { apple: 2, spotify: 0, digest: 'a'.repeat(64) },
  })
  await expect(run('prepare')).rejects.toThrow(/linked/)
  expect(posts).toEqual([])
  vi.advanceTimersByTime(31000)
  await viewer.action(client.pairRunner.scan, {})
  expect(await status()).toBeNull()
})

it('blocks personal launcher enrollments for affected playlists and the verified bin', async () => {
  const { t, run, status } = await cleanupAccount()
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'ready' })
  for (const apple of ['p.night', 'p.stage']) {
    await expect(
      t.mutation(api.enroll, {
        apple,
        spotify: 'c'.repeat(22),
        grant: 'secret',
        cadence: 'manual',
        anchor: { apple: 2, spotify: 0, digest: 'a'.repeat(64) },
      }),
    ).rejects.toThrow(/busy/)
  }
  const other = await t.mutation(api.enroll, {
    apple: 'p.other',
    spotify: 'd'.repeat(22),
    grant: 'secret',
    cadence: 'manual',
    anchor: { apple: 2, spotify: 0, digest: 'a'.repeat(64) },
  })
  await t.run(async (ctx) => ctx.db.patch(other, { apple: 'p.night' }))
  await expect(run('recheck')).rejects.toThrow(/linked/)
  expect(await status()).toMatchObject({ phase: 'blocked' })
})
it('detects the shared ID of the daily source during execution and planning', async () => {
  const { viewer, run, posts, status } = await cleanupAccount({ shared: true })
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'paused' })
  expect(posts).toEqual([])
  await run('dismiss')
  vi.advanceTimersByTime(31000)
  await viewer.action(client.pairRunner.scan, {})
  expect(await status()).toBeNull()
})
it('applies a preflight GET cooldown to all connected Apple reads and permits a safe retry later', async () => {
  const { run, viewer, posts, status } = await cleanupAccount({ preflight429: true })
  await run('prepare')
  expect(await status()).toMatchObject({
    phase: 'paused',
    reason: expect.stringContaining('temporarily limited'),
  })
  expect(posts).toEqual(['save'])
  vi.advanceTimersByTime(120000)
  await expect(run('prepare')).rejects.toThrow(/cooldown/)
  await expect(viewer.action(client.pairRunner.directory, {})).rejects.toThrow(/cooldown/)
  await expect(
    viewer.action(client.pairRunner.playlistDuplicates, { id: 'p.night', name: 'Night', side: 'apple' }),
  ).rejects.toThrow(/cooldown/)
  vi.advanceTimersByTime(61000)
  await run('prepare')
  expect(await status()).toMatchObject({ phase: 'ready' })
})
it.each(['recover', 'collision', 'changed'] as const)(
  'requires the exact empty marked playlist after losing creation response (%s)',
  async (lostCreate) => {
    const { run, posts, status } = await cleanupAccount({ lostCreate })
    await run('prepare')
    expect(await status()).toMatchObject({ phase: 'paused' })
    await run('prepare')
    expect(await status()).toMatchObject({ phase: lostCreate === 'recover' ? 'ready' : 'paused' })
    expect(posts.filter((p) => p === '/playlists')).toHaveLength(1)
    expect(posts.includes('/playlists/p.stage/tracks')).toBe(lostCreate === 'recover')
  },
)

it('rechecks unchanged holds once per matcher revision and retains bounded aggregate history', async () => {
  const { t, id, provider, run } = await setup()
  const empty = {
    additions: { apple: [], spotify: [] },
    held: 2,
    deferred: 0,
    holds: [
      { side: 'apple', reason: 'Credits differ', count: 1 },
      { side: 'spotify', reason: 'Duration differs', count: 1 },
    ],
  }
  provider.plan.mockResolvedValue(empty)
  await run()
  const get = () => t.run((ctx) => ctx.db.get(id))
  const daily = async () => {
    vi.advanceTimersByTime(86400000)
    await t.mutation(api.tick, {})
    await run()
  }
  expect((await get())?.holds).toEqual(empty.holds)
  await t.run((ctx) => ctx.db.patch(id, { matcherRevision: undefined }))
  await daily()
  expect((await get())?.history?.[0]).toMatchObject({ trigger: 'matcher', outcome: 'verified', held: 2 })
  for (let i = 0; i < 11; i++) await daily()
  expect(provider.plan).toHaveBeenCalledTimes(2)
  expect(provider.append).not.toHaveBeenCalled()
  const pair = await get()
  expect(pair?.history).toHaveLength(10)
  expect(pair?.history?.[0]?.outcome).toBe('unchanged')
  expect(pair?.holds).toEqual(empty.holds)
  expect(JSON.stringify(pair?.history)).not.toContain('rotated')
})

it('schedules a weekly recheck for incomplete catalog data without daily searches', async () => {
  const { t, id, provider, run } = await setup()
  const plan = {
    additions: { apple: [], spotify: [] },
    held: 2,
    deferred: 0,
    holds: [
      { side: 'apple', reason: 'No complete catalog result', count: 1 },
      { side: 'spotify', reason: 'Duration differs', count: 1 },
    ],
  }
  provider.plan.mockResolvedValueOnce(plan)
  await run()
  for (let day = 1; day <= 7; day++) {
    vi.advanceTimersByTime(86400000)
    await t.mutation(api.tick, {})
    await run()
    expect(provider.plan).toHaveBeenCalledTimes(day < 7 ? 1 : 2)
  }
  const row = await t.run((ctx) => ctx.db.get(id))
  expect(row?.recheckAt).toBeUndefined()
  expect(row?.history?.[0]).toMatchObject({ trigger: 'retry', addedApple: 1, addedSpotify: 1, held: 0 })
})

it('lets only the active manager retry, coalesces clicks and pauses on net removals', async () => {
  const { viewer, stranger, t, id, toggle, run, provider } = await managed()
  for (const actor of [stranger, t])
    await expect(actor.mutation(client.users.syncNow, { id })).rejects.toThrow()
  const [first, second] = await Promise.all([
    viewer.mutation(client.users.syncNow, { id }),
    viewer.mutation(client.users.syncNow, { id }),
  ])
  expect([first, second].sort()).toEqual(['busy', 'started'])
  await run()
  expect(provider.append).not.toHaveBeenCalled()
  const status = (await viewer.query(client.users.syncStatus, {})).find((row) => row.twoWay)
  expect(status?.changes).toEqual(
    ['apple', 'spotify'].map((side) => ({ side, before: 3, now: 2, kind: 'shorter' })),
  )
  expect(status?.history?.[0]).toMatchObject({ trigger: 'manual', outcome: 'changed' })
  expect(await viewer.mutation(client.users.syncNow, { id })).toBe('paused')
  await toggle(false)
  await expect(viewer.mutation(client.users.syncNow, { id })).rejects.toThrow()
  expect((await viewer.query(client.users.syncStatus, {})).find((row) => row.twoWay)).not.toHaveProperty(
    'history',
  )
})

it('detects reordering separately from replacements and never propagates either', async () => {
  const { t, id, provider, run, lists } = await setup()
  await run()
  lists.apple.reverse()
  lists.spotify[0] = { ...lists.spotify[0]!, id: 'different' }
  await t.mutation(api.control, { id, command: 'sync' })
  await run()
  expect((await t.run((ctx) => ctx.db.get(id)))?.changes).toMatchObject([
    { side: 'apple', kind: 'reordered' },
    { side: 'spotify', kind: 'edited' },
  ])
  expect(provider.append).toHaveBeenCalledTimes(2)
})

it('respects Apple cooldown, rejects unrelated pairs and bounds manual rechecks', async () => {
  const { t, viewer, id, run, lists, provider, input } = await managed()
  await t.run(async (ctx) => {
    const row = await ctx.db.get(id)
    await ctx.db.patch(row!.manager!, { appleRetryAt: Date.now() + 60000 })
    await ctx.db.patch(id, { anchor: await anchorFor(lists) })
  })
  const other = await t.run(async (ctx) => {
    const { _id, _creationTime, manager, ...data } = (await ctx.db.get(id))!
    return ctx.db.insert('playlistPairs', {
      ...data,
      apple: 'p.other',
      spotify: 'y'.repeat(22),
      grant: input.grant,
    })
  })
  await expect(viewer.mutation(client.users.syncNow, { id: other })).rejects.toThrow()
  expect(await viewer.mutation(client.users.syncNow, { id })).toBe('cooldown')
  expect(provider.plan).not.toHaveBeenCalled()
  vi.advanceTimersByTime(60001)
  expect(await viewer.mutation(client.users.syncNow, { id })).toBe('started')
  await run()
  expect(await viewer.mutation(client.users.syncNow, { id })).toBe('recent')
  expect(provider.plan).toHaveBeenCalledTimes(1)
})

it('never retries an accepted write after a rate-limited verification read', async () => {
  const { AppleReadLimited } = await import('../engine/readers')
  const { provider, t, id, run } = await setup()
  const append = provider.append.getMockImplementation()!
  provider.append.mockImplementationOnce(async (...args) => {
    await append(...args)
    provider.read.mockRejectedValueOnce(new AppleReadLimited(60000))
  })
  expect(await run()).toMatchObject({ phase: 'pending' })
  vi.advanceTimersByTime(86400000)
  expect(await t.mutation(api.control, { id, command: 'sync' })).toBe(false)
  expect(provider.append).toHaveBeenCalledTimes(1)
})

it('preserves a weekly retry across continuation pages and resets a stale manual cursor', async () => {
  const { provider, t, id, run, lists } = await setup()
  const plan = {
    additions: { apple: [], spotify: [] },
    held: 1,
    cursor: 1,
    deferred: 1,
    holds: [{ side: 'apple', count: 1, reason: 'No complete catalog result' }],
  }
  provider.plan.mockResolvedValueOnce(plan)
  await run()
  const read = () => t.run((ctx) => ctx.db.get(id))
  const recheckAt = (await read())?.recheckAt
  expect(recheckAt).toBeGreaterThan(Date.now())
  const next = {
    ...plan,
    deferred: 0,
    cursor: 0,
    held: 2,
    holds: [
      { side: 'apple', count: 1, reason: 'Previously reviewed' },
      { side: 'spotify', count: 1, reason: 'Duration differs' },
    ],
  }
  provider.plan.mockResolvedValueOnce(next)
  vi.advanceTimersByTime(86400000)
  await t.mutation(api.tick, {})
  await run()
  expect(provider.plan).toHaveBeenLastCalledWith(lists, 1)
  expect((await read())?.recheckAt).toBe(recheckAt)
  await t.run((ctx) => ctx.db.patch(id, { matcherRevision: 0, cursor: 1, deferred: 1 }))
  await t.mutation(api.control, { id, command: 'sync' })
  await run()
  expect(provider.plan).toHaveBeenLastCalledWith(expect.anything(), 0)
  expect((await read())?.recheckAt).toBeUndefined()
})

it('shares an Apple rate limit from a pair run with all account reads', async () => {
  const { AppleReadLimited } = await import('../engine/readers')
  const { provider, t, viewer, id, run } = await managed()
  provider.owners.mockRejectedValueOnce(new AppleReadLimited(123456))
  await viewer.mutation(client.users.syncNow, { id })
  await run()
  expect((await t.run((ctx) => ctx.db.get(id)))?.phase).toBe('cooldown')
  await expect(viewer.mutation(internal.users.beginRead, { scan: true })).rejects.toThrow(/cooldown/)
  vi.advanceTimersByTime(123457)
  await expect(viewer.mutation(internal.users.beginRead, { scan: true })).resolves.toMatchObject({ id })
})

it('persists the actual remaining holds after only Apple confirms', async () => {
  const { provider, run, t, id, lists } = await setup()
  const extra = demo().source[4]!
  lists.spotify.push(extra)
  await t.run(async (ctx) => ctx.db.patch(id, { anchor: await anchorFor(lists) }))
  const holds = [{ side: 'apple', reason: 'Duration differs', count: 1 }]
  const plan = {
    additions: { apple: [lists.spotify[0]!], spotify: [lists.apple[1]!] },
    held: 1,
    deferred: 0,
    holds,
  }
  provider.plan.mockResolvedValueOnce(plan)
  provider.append
    .mockImplementationOnce(async (side, items) => {
      lists[side].push(...items)
    })
    .mockRejectedValueOnce(new WriteDeclined(429))
  await run()
  const row = await t.run((ctx) => ctx.db.get(id))
  expect(row).toMatchObject({
    phase: 'cooldown',
    addedApple: 1,
    addedSpotify: 0,
    held: 1,
    deferred: 1,
    holds,
  })
})

it.each([
  'exact',
  'unconfirmed',
  'wrong-id',
  'changed-prefix',
  'same-id-drift',
  'wrong-code',
  'unavailable',
  'second-service',
])('verifies a lost write response without resending it (%s)', async (scenario) => {
  const { provider, run, t, id, lists } = await setup()
  const append = provider.append.getMockImplementation()!
  const second = scenario === 'second-service'
  if (second) provider.append.mockImplementationOnce(append)
  provider.append.mockImplementationOnce(async (side, items) => {
    if (scenario !== 'unconfirmed') await append(side, items)
    throw Error('lost response')
  })
  expect(await run()).toMatchObject({ phase: 'pending' })
  const tail = lists.apple.at(-1)!
  if (scenario === 'wrong-id') lists.apple[2] = { ...tail, id: 'wrong' }
  if (scenario === 'wrong-code') lists.apple[2] = { ...tail, isrc: 'ZZABC9900000' }
  if (scenario === 'unavailable') lists.apple[2] = { ...tail, available: false }
  if (scenario === 'same-id-drift') lists.apple[0] = { ...lists.apple[0]!, title: 'New mix' }
  if (scenario === 'changed-prefix') lists.apple.reverse()
  expect(await t.mutation(api.control, { id, command: 'sync' })).toBe(false)
  expect(await t.mutation(api.control, { id, command: 'verify' })).toBe(true)
  expect(await t.mutation(api.control, { id, command: 'verify' })).toBe(false)
  const success = scenario === 'exact' || second
  expect(await run()).toMatchObject({ phase: success ? 'verified' : 'pending' })
  expect(provider.append).toHaveBeenCalledTimes(second ? 2 : 1)
  expect(provider.plan).toHaveBeenCalledTimes(1)
  const row = await t.run((ctx) => ctx.db.get(id))
  expect(!!row?.receipt).toBe(!success)
  if (success) {
    expect(row?.anchor).toEqual(await anchorFor(lists))
    expect(row?.history?.[0]).toMatchObject({
      trigger: 'verify',
      addedApple: second ? 0 : 1,
      addedSpotify: second ? 1 : 0,
    })
    expect(await t.mutation(api.control, { id, command: 'verify' })).toBe(false)
  }
})
it('never infers a legacy receipt from a newly generated plan', async () => {
  const { t, id, provider, run, lists } = await setup()
  provider.append.mockImplementationOnce(async (side, items) => {
    lists[side].push(...items)
    throw Error('lost response')
  })
  expect(await run()).toMatchObject({ phase: 'pending' })
  await t.run(async (ctx) => {
    const row = await ctx.db.get(id)
    const history = row!.history!
    history[0]!.requests.push({ provider: 'Apple Music', endpoint: 'append', count: 1 })
    await ctx.db.patch(id, { receipt: undefined, history })
  })
  const tail = lists.apple[2]!
  lists.apple[2] = { ...tail, id: 'another edition' }
  await t.mutation(api.control, { id, command: 'verify' })
  expect(await run()).toMatchObject({ phase: 'pending' })
  lists.apple[2] = tail
  await t.mutation(api.control, { id, command: 'verify' })
  expect(await run()).toMatchObject({ phase: 'pending' })
  expect(provider.plan).toHaveBeenCalledTimes(1)
  expect(provider.append).toHaveBeenCalledTimes(1)
})

it('saves newly added source tracks and outstanding work before a lost response', async () => {
  const { t, id, provider, run, lists } = await setup()
  const empty = { apple: [], spotify: [] }
  provider.plan.mockResolvedValueOnce({ additions: empty, held: 0, deferred: 0 })
  await run()
  lists.spotify.push(demo().source[5]!)
  const current = await anchorFor(lists)
  provider.append.mockImplementationOnce(async (side, items) => {
    const stored = await t.run((ctx) => ctx.db.get(id))
    expect(stored).toMatchObject({ anchor: current, phase: 'pending', deferred: 2 })
    lists[side].push(...items)
    throw Error('lost')
  })
  await t.mutation(api.control, { id, command: 'sync' })
  expect(await run()).toMatchObject({ phase: 'pending' })
  await t.mutation(api.control, { id, command: 'verify' })
  expect(await run()).toMatchObject({ phase: 'verified', addedApple: 1, deferred: 1 })
  expect(provider.append).toHaveBeenCalledTimes(1)
})

it.each([false, true])(
  'only an explicit read-only comparison can adopt an aligned legacy playlist, drift=%s',
  async (drift) => {
    const { t, id, provider, run, lists } = await setup()
    const empty = { apple: [], spotify: [] }
    provider.plan.mockResolvedValueOnce({ additions: empty, held: 0, deferred: 0 })
    await run()
    provider.plan.mockResolvedValueOnce({
      additions: { apple: [lists.spotify[0]!], spotify: [] },
      held: 0,
      deferred: 0,
    })
    provider.append.mockImplementationOnce(async (side, items) => {
      lists[side].push(...items)
      throw Error('lost')
    })
    await t.mutation(api.control, { id, command: 'sync' })
    expect(await run()).toMatchObject({ phase: 'pending' })
    expect(await t.mutation(api.control, { id, command: 'reconcile' })).toBe(false)
    await t.run((ctx) => ctx.db.patch(id, { receipt: undefined }))
    expect(await t.mutation(api.control, { id, command: 'reconcile' })).toBe(false)
    await t.mutation(api.control, { id, command: 'verify' })
    expect(await run()).toMatchObject({ phase: 'pending' })
    expect((await t.run((ctx) => ctx.db.get(id)))?.verification).toBe('aligned')
    if (drift)
      provider.read
        .mockResolvedValueOnce(structuredClone(lists))
        .mockResolvedValueOnce({ ...lists, spotify: [] })
    expect(await t.mutation(api.control, { id, command: 'reconcile' })).toBe(true)
    expect(await run()).toMatchObject({
      phase: drift ? 'pending' : 'verified',
      addedApple: 0,
      addedSpotify: 0,
    })
    expect(provider.append).toHaveBeenCalledTimes(1)
    expect(provider.plan).toHaveBeenCalledTimes(2)
  },
)

it('reports verification connection failures while retaining the receipt and earlier matcher revision', async () => {
  const { t, id, run, provider, lists } = await setup()
  provider.append.mockImplementationOnce(async (side, items) => {
    lists[side].push(...items)
    throw Error()
  })
  await run()
  await t.run((ctx) => ctx.db.patch(id, { matcherRevision: 0 }))
  provider.owners.mockRejectedValueOnce(Error())
  await t.mutation(api.control, { id, command: 'verify' })
  await run()
  const row = await t.run((ctx) => ctx.db.get(id))
  expect(row?.history?.[0]?.outcome).toBe('failed')
  expect(row?.receipt).toBeDefined()
  await t.mutation(api.control, { id, command: 'verify' })
  expect(await run()).toMatchObject({ phase: 'verified' })
  expect((await t.run((ctx) => ctx.db.get(id)))?.matcherRevision).toBe(0)
})

it('uses the observed Apple metadata as the prefix of a pending Spotify write', async () => {
  const { t, id, run, provider, lists } = await setup()
  provider.append
    .mockImplementationOnce(async (side, items) => {
      lists[side].push({
        ...items[0]!,
        title: items[0]!.title.toUpperCase(),
        albumArtist: 'Displayed album artist',
      })
    })
    .mockImplementationOnce(async (side, items) => {
      lists[side].push(...items)
      throw Error('lost')
    })
  expect(await run()).toMatchObject({ phase: 'pending', addedApple: 1 })
  await t.mutation(api.control, { id, command: 'verify' })
  expect(await run()).toMatchObject({ phase: 'verified', addedSpotify: 1 })
  expect(provider.append).toHaveBeenCalledTimes(2)
})

it('keeps a protected edition out of stale submissions and subsequent scans', async () => {
  const { viewer, stranger, status, ticket, posts, run } = await cleanupAccount()
  const remember = { ticket, index: 0, keep: true }
  await expect(stranger.mutation(client.users.keepEdition, remember)).rejects.toThrow()
  await expect(viewer.mutation(client.users.keepEdition, { ...remember, index: 42 })).rejects.toThrow()
  await viewer.mutation(client.users.keepEdition, remember)
  expect(await status()).toMatchObject({
    kept: [0],
    coverageBreakdown: { eligible: 0, planned: 0, overlaps: 0, catalog: 1 },
  })
  await expect(run('prepare')).rejects.toThrow()
  await expect(
    viewer.action(client.pairRunner.cleanup, { ticket, step: 'prepare', selection: [0, 1] }),
  ).rejects.toThrow()
  expect(posts).toEqual([])
  expect(await viewer.query(client.maintenance.status, {})).toMatchObject({ kept: 1 })
  vi.advanceTimersByTime(600000)
  await viewer.action(client.pairRunner.scan, {})
  const next = await status()
  expect(next?.items).toHaveLength(1)
  expect(next?.items[0]?.saved).toBe(false)
  await expect(viewer.mutation(client.users.keepEdition, remember)).rejects.toThrow()
  await viewer.mutation(client.users.resetKeptEditions, {})
  vi.advanceTimersByTime(600000)
  await viewer.action(client.pairRunner.scan, {})
  expect((await status())?.items).toHaveLength(2)
  expect(posts).toEqual([])
})

it('undoing a keep decision never prepares a replacement and disconnect clears remembered choices', async () => {
  const { viewer, status, ticket, posts, toggle, t } = await cleanupAccount()
  const remember = { ticket, index: 1, keep: true }
  await viewer.mutation(client.users.keepEdition, remember)
  await viewer.mutation(client.users.keepEdition, { ...remember, keep: false })
  expect(await status()).toMatchObject({ kept: [], coverageBreakdown: { catalog: 1 }, phase: 'preview' })
  await viewer.mutation(client.users.keepEdition, remember)
  await toggle(false)
  expect(
    await t.run(async (ctx) => (await ctx.db.query('users').collect()).every((u) => !u.keptEditions)),
  ).toBe(true)
  expect(posts).toEqual([])
})

it('isolates the operator comparison from playlist mutations, titles and account data', async () => {
  const { t, id, provider, toggle, lists } = await managed(false)
  const read = () => t.action(internal.pairRunner.diagnostics, { id, scope: 'pair' })
  await expect(read()).rejects.toThrow(/denied/)
  await toggle(true)
  const after = await read()
  expect(after).toMatchObject({ apple: { entries: 2, covered: 1 }, spotify: { entries: 2, covered: 1 } })
  expect(JSON.stringify(after)).not.toContain(lists.apple[0]!.title)
  expect(provider.plan).not.toHaveBeenCalled()
  expect(provider.append).not.toHaveBeenCalled()
  expect((await t.run((ctx) => ctx.db.get(id)))?.reservedUntil).toBeUndefined()
  await expect(read()).rejects.toThrow(/busy/)
})

it('runs aggregate cleanup comparisons without modifying an existing preview', async () => {
  const { t, posts, status } = await cleanupAccount()
  const view = await status()
  const { id } = (await t.query(internal.pairs.list, {}))[0]!
  const read = () => t.action(internal.pairRunner.diagnostics, { id, scope: 'cleanup' })
  await expect(read()).rejects.toThrow(/cooldown/)
  vi.advanceTimersByTime(31000)
  expect(await read()).toMatchObject({ groups: { groups: 1, planned: 1, catalog: 1 } })
  expect(await status()).toEqual(view)
  expect(posts).toEqual([])
})

it('requires separate consent for pairs with two unlisted content ratings and verifies them again', async () => {
  const { viewer, status, ticket, posts, run } = await cleanupAccount({ unrated: true })
  expect(await status()).toMatchObject({
    coverageBreakdown: { unrated: 1, catalog: 1, planned: 0 },
    items: [{ saved: false }, { unrated: true, saved: true }],
  })
  await expect(run('prepare')).rejects.toThrow()
  await expect(
    viewer.action(client.pairRunner.cleanup, { ticket, step: 'prepare', selection: [1] }),
  ).rejects.toThrow()
  expect(posts).toHaveLength(0)
  await viewer.action(client.pairRunner.cleanup, {
    ticket,
    step: 'prepare',
    selection: [1],
    includeUnrated: true,
  })
  expect(await status()).toMatchObject({ phase: 'ready', items: [{ unrated: true }] })
})

it('refreshes coverage when metadata changes under stable IDs without an additional search', async () => {
  const { t, provider, run, lists } = await setup()
  await run()
  lists.apple[0] = { ...lists.apple[0]!, version: 'Live' }
  vi.advanceTimersByTime(86400000)
  await t.mutation(api.tick, {})
  expect(await run()).toMatchObject({ phase: 'unchanged', coverage: { shared: 2 }, held: 2 })
  expect(provider.plan).toHaveBeenCalledTimes(1)
  expect(provider.append).toHaveBeenCalledTimes(2)
})

it('drops catalog decisions when the eligible track changes behind stable playlist IDs', async () => {
  const { t, id, provider, run, lists } = await setup()
  const old = lists.apple[1]!
  lists.apple[0] = { ...lists.apple[0]!, isrc: '' }
  const held = {
    additions: { apple: [], spotify: [] },
    held: 2,
    deferred: 0,
    holds: [{ side: 'spotify', reason: 'Credits differ', count: 1 }],
  }
  provider.plan.mockResolvedValue(held)
  await run()
  expect((await t.run((ctx) => ctx.db.get(id)))!.holds?.some((h) => h.reason === 'Credits differ')).toBe(true)
  lists.apple[1] = { ...old, isrc: '' }
  lists.apple[0] = { ...lists.apple[0]!, title: 'Fresh', isrc: 'USABC1234567' }
  vi.advanceTimersByTime(86400000)
  await t.mutation(api.tick, {})
  await run()
  const row = await t.run((ctx) => ctx.db.get(id))
  expect(row?.holds).toContainEqual({ side: 'spotify', reason: 'Needs recheck', count: 1 })
  expect(row?.holds?.some((h) => h.reason === 'Credits differ')).toBe(false)
  expect(row?.recheckAt).toBeGreaterThan(Date.now())
  expect(provider.plan).toHaveBeenCalledTimes(1)
})

it('keeps changes paused through review and requires exact restoration plus separate consent to resume', async () => {
  const { viewer, stranger, id, run, lists, provider, t } = await managed()
  const request = (review?: 'inspect' | 'resume') => viewer.mutation(client.users.syncNow, { id, review })
  const current = () => t.run((ctx) => ctx.db.get(id))
  const original = (await current())!.anchor
  expect(await request('inspect')).toBe('paused')
  expect(await request()).toBe('started')
  await run()
  expect(await request('resume')).toBe('paused')
  expect(await request('inspect')).toBe('recent')
  await expect(stranger.mutation(client.users.syncNow, { id, review: 'inspect' })).rejects.toThrow()
  lists.apple.push(lists.spotify[0]!)
  lists.spotify.push(lists.apple[1]!)
  lists.apple.reverse()
  vi.advanceTimersByTime(300001)
  expect(await request('inspect')).toBe('started')
  await run()
  expect(await current()).toMatchObject({
    phase: 'changed',
    changes: [{ kind: 'reordered', side: 'apple' }],
    anchor: original,
    due: Number.MAX_SAFE_INTEGER,
  })
  expect(await request('resume')).toBe('paused')
  lists.apple.reverse()
  vi.advanceTimersByTime(300001)
  expect(await request('inspect')).toBe('started')
  await run()
  expect(await current()).toMatchObject({
    phase: 'changed',
    changes: [],
    anchor: original,
    due: Number.MAX_SAFE_INTEGER,
  })
  expect((await current())?.history?.[0]).toMatchObject({ trigger: 'inspect', outcome: 'restored' })
  expect(await request()).toBe('paused')
  expect(await request('resume')).toBe('started')
  await run()
  expect(await current()).toMatchObject({ phase: 'unchanged', cadence: 'daily', anchor: original })
  expect((await current())!.due).toBeLessThan(Number.MAX_SAFE_INTEGER)
  expect(provider.plan).not.toHaveBeenCalled()
  expect(provider.append).not.toHaveBeenCalled()
})

it.each(['failed', 'changed', 'cooldown'])(
  'retains the original approval and pause after a %s review',
  async (event) => {
    const { viewer, id, run, lists, provider, t } = await managed()
    const original = (await t.run((ctx) => ctx.db.get(id)))!.anchor
    const request = (review?: 'inspect' | 'resume') => viewer.mutation(client.users.syncNow, { id, review })
    expect(await request()).toBe('started')
    await run()
    vi.advanceTimersByTime(300001)
    if (event === 'cooldown') {
      await t.run((ctx) => ctx.db.patch(id, { retryAt: Date.now() + 10000 }))
      expect(await request('inspect')).toBe('cooldown')
    } else {
      lists.apple.push(lists.spotify[0]!)
      lists.spotify.push(lists.apple[1]!)
      expect(await request('inspect')).toBe('started')
      await run()
      if (event === 'failed') provider.read.mockRejectedValueOnce(Error('offline'))
      else
        provider.read
          .mockResolvedValueOnce(structuredClone(lists))
          .mockResolvedValueOnce({ ...lists, apple: lists.apple.slice(1) })
      expect(await request('resume')).toBe('started')
      await run()
    }
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({
      phase: 'changed',
      anchor: original,
      due: Number.MAX_SAFE_INTEGER,
    })
    expect(await request('resume')).toBe('paused')
    expect(provider.append).not.toHaveBeenCalled()
    expect(provider.plan).not.toHaveBeenCalled()
  },
)

it('lets only the manager schedule checks without running one or accepting stale schedules', async () => {
  const { id, t, viewer, stranger, provider } = await managed()
  const row = async () => t.run((ctx) => ctx.db.get(id))
  const previous = (await row())!.cadence
  const value = previous === 'weekly' ? ('daily' as const) : ('weekly' as const)
  const args = { id, previous, value }
  await expect(stranger.mutation(client.users.schedule, args)).rejects.toThrow()
  expect(await viewer.mutation(client.users.schedule, args)).toBe(true)
  const saved = (await row())!
  expect(saved.due).toBeGreaterThan(Date.now())
  expect(saved.cadence).toBe(value)
  expect((await viewer.query(client.users.syncStatus, {})).find((r) => r.pairId === id)?.nextCheck).toBe(
    saved.due + 600000,
  )
  expect(await viewer.mutation(client.users.schedule, { ...args, value: 'manual' })).toBe(false)
  expect(await viewer.mutation(client.users.schedule, { id, previous: value, value: 'manual' })).toBe(true)
  expect((await row())!.due).toBe(Number.MAX_SAFE_INTEGER)
  expect(provider.read).not.toHaveBeenCalled()
})
it('never resumes a paused, pending or running pair by changing its schedule', async () => {
  const { id, t, viewer } = await managed()
  for (const phase of ['changed', 'pending', 'checking', 'reconnect'] as const) {
    await t.run((ctx) => ctx.db.patch(id, { phase, cadence: 'manual', due: Number.MAX_SAFE_INTEGER }))
    expect(await viewer.mutation(client.users.schedule, { id, previous: 'manual', value: 'daily' })).toBe(
      false,
    )
    expect((await t.run((ctx) => ctx.db.get(id)))?.cadence).toBe('manual')
  }
})
it('reports the next dispatch when a cooldown ends after the check window', async () => {
  const { t, viewer, id } = await managed()
  const day = 86400000
  const slot = (Math.floor(Date.now() / day) + 1) * day + 18 * 3600000 + 10 * 60000
  await t.run((ctx) => ctx.db.patch(id, { due: slot + 1, cadence: 'daily' }))
  const rows = await viewer.query(client.users.syncStatus, {})
  expect(rows.find((r) => r.pairId === id)?.nextCheck).toBe(slot + day)
})

async function reordered() {
  const data = await managed()
  const { viewer, id, t, run, lists, provider } = data
  const current = () => t.run((ctx) => ctx.db.get(id))
  const original = (await current())!.anchor
  lists.apple.push(lists.spotify[0]!)
  lists.spotify.push(lists.apple[1]!)
  lists.apple.reverse()
  expect(await viewer.mutation(client.users.syncNow, { id })).toBe('started')
  await run()
  const status = async () =>
    (await viewer.query(client.users.syncStatus, {})).find((item) => item.pairId === id)
  expect((await status())?.reviewedGeneration).toBeUndefined()
  vi.advanceTimersByTime(300001)
  expect(await viewer.mutation(client.users.syncNow, { id, review: 'inspect' })).toBe('started')
  await run()
  const reviewedGeneration = (await status())?.reviewedGeneration
  expect(reviewedGeneration).toBeDefined()
  const args = { id, review: 'keepOrder' as const, reviewedGeneration }
  provider.read.mockClear()
  return { ...data, current, original, status, args }
}
it('accepts only the reviewed reorder after separate confirmation and two stable reads', async () => {
  const { viewer, stranger, current, run, lists, provider, status, args } = await reordered()
  await expect(stranger.mutation(client.users.syncNow, args)).rejects.toThrow()
  expect(await viewer.mutation(client.users.syncNow, { ...args, reviewedGeneration: 0 })).toBe('paused')
  expect(await viewer.mutation(client.users.syncNow, args)).toBe('started')
  await run()
  expect(await current()).toMatchObject({
    phase: 'unchanged',
    anchor: await anchorFor(lists),
    cadence: 'daily',
  })
  expect((await status())?.reviewedGeneration).toBeUndefined()
  expect(provider.read).toHaveBeenCalledTimes(2)
  expect(provider.plan).not.toHaveBeenCalled()
  expect(provider.append).not.toHaveBeenCalled()
  expect(await viewer.mutation(client.users.syncNow, args)).toBe('paused')
})
it.each(['removed', 'replaced', 'repeat', 'laterOrder', 'during', 'metadata', 'unavailable'])(
  'keeps the old baseline after %s drift between review and acceptance',
  async (kind) => {
    const { viewer, current, original, run, lists, provider, status, args } = await reordered()
    if (kind === 'removed') lists.spotify.pop()
    if (kind === 'replaced') lists.apple[1] = { ...lists.apple[1]!, id: 'another' }
    if (kind === 'repeat') lists.apple[1] = lists.apple[0]!
    if (kind === 'laterOrder') lists.spotify.reverse()
    if (kind === 'during')
      provider.read
        .mockResolvedValueOnce(structuredClone(lists))
        .mockResolvedValueOnce({ ...lists, apple: [...lists.apple].reverse() })
    if (kind === 'metadata') lists.spotify[0] = { ...lists.spotify[0]!, title: 'different edit' }
    if (kind === 'unavailable') provider.read.mockRejectedValueOnce(Error('unavailable'))
    expect(await viewer.mutation(client.users.syncNow, args)).toBe('started')
    await run()
    expect(await current()).toMatchObject({
      phase: 'changed',
      anchor: original,
      due: Number.MAX_SAFE_INTEGER,
    })
    expect((await status())?.reviewedGeneration).toBeUndefined()
    expect(provider.plan).not.toHaveBeenCalled()
    expect(provider.append).not.toHaveBeenCalled()
  },
)

import { pairSnapshot } from '../engine/pairChanges'
import { matcherRevision } from '../convex/pairData'
async function heldFixture() {
  const data = await managed()
  const { t, id, lists } = data
  const { held, holds } = await planPair(lists, async () => [])
  const checked = Date.now()
  await t.run(async (ctx) =>
    ctx.db.patch(id, {
      checked,
      anchor: await anchorFor(lists),
      snapshot: await pairSnapshot(lists),
      matcherRevision,
      held,
      holds,
    }),
  )
  return { ...data, args: { id, checked } }
}
it('shows only the owner the fresh held entries without running searches, writes or storing names', async () => {
  const { t, viewer, stranger, args, provider, lists } = await heldFixture()
  await expect(stranger.action(client.pairRunner.heldTracks, args)).rejects.toThrow()
  await expect(viewer.action(client.pairRunner.heldTracks, args)).resolves.toMatchObject({
    total: 2,
    rows: [
      { from: 'apple', position: 2, title: lists.apple[1]!.title },
      { from: 'spotify', position: 1, title: lists.spotify[0]!.title },
    ],
  })
  await expect(viewer.action(client.pairRunner.heldTracks, args)).rejects.toThrow()
  expect(provider.read).toHaveBeenCalledTimes(1)
  expect(provider.plan).not.toHaveBeenCalled()
  expect(provider.append).not.toHaveBeenCalled()
  expect(JSON.stringify(await t.run((ctx) => ctx.db.get(args.id)))).not.toContain(lists.apple[1]!.title)
})
it.each(['snapshot', 'details', 'owner', 'checked', 'queue'])(
  'holds back stale reports on %s changes',
  async (what) => {
    const { viewer, args, provider, lists, t } = await heldFixture()
    if (what === 'snapshot') lists.apple.reverse()
    if (what === 'details') lists.spotify[0]!.title += ' (remix)'
    if (what === 'owner')
      provider.owners.mockResolvedValueOnce({ owner: 'another', public: true, appleVisibility: 'private' })
    if (what === 'checked') args.checked--
    if (what === 'queue') await t.run((ctx) => ctx.db.patch(args.id, { deferred: 1 }))
    await expect(viewer.action(client.pairRunner.heldTracks, args)).rejects.toThrow()
    expect(provider.append).not.toHaveBeenCalled()
  },
)

it('passes only stable current-revision decisions into a weekly retry, never explicit checks', async () => {
  const { t, id, lists, run, provider } = await setup()
  const plan = await planPair(lists, async (side) =>
    side === 'apple' ? [] : [{ ...lists.apple[1]!, explicit: true }],
  )
  provider.plan.mockResolvedValue(plan)
  await run()
  const read = () => t.run((ctx) => ctx.db.get(id))
  expect((await read())?.snapshot?.catalog).toEqual({
    apple: ['No complete catalog result'],
    spotify: ['Rating conflict'],
  })
  vi.advanceTimersByTime(86400000)
  await t.mutation(api.tick, {})
  await run()
  expect(provider.plan).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(7 * 86400000)
  await t.mutation(api.tick, {})
  await run()
  expect(provider.plan).toHaveBeenLastCalledWith(lists, 0, { holds: plan.holds, catalog: plan.catalog })
  expect(await t.mutation(api.control, { id, command: 'sync' })).toBe(true)
  await run()
  expect(provider.plan).toHaveBeenLastCalledWith(lists, 0)
  lists.apple[1]!.title += ' (remix)'
  vi.advanceTimersByTime(7 * 86400000)
  await t.mutation(api.tick, {})
  await run()
  expect(provider.plan).toHaveBeenLastCalledWith(lists, 0)
})

it('excludes operator-linked personal schedules from invited connection removal', async () => {
  const { viewer, id } = await managed()
  expect(await viewer.query(client.connectionData.availability, {})).not.toHaveProperty('selfService')
  await expect(viewer.mutation(client.connectionData.disconnect, { pairs: [id] })).rejects.toThrow(/denied/)
  expect(await viewer.query(client.users.connected, {})).toBe(true)
})
