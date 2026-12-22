import { convexTest } from 'convex-test'
import { afterEach, expect, it, vi } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { unseal } from '../engine/privateGrant'
import { reconnectScopes, spotifyReconnectUri, type Service } from '../engine/connections'
import { encryptGrant } from '../src/personal/auth'
import schema from '../convex/schema'
import { api, internal } from '../convex/_generated/api'
const providers = vi.hoisted(() => vi.fn())
vi.mock('../engine/pairProviders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../engine/pairProviders')>()),
  pairProviders: providers,
}))
const modules = import.meta.glob('../convex/**/*.ts')
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'der' })
  .toString('base64')
const signingKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString()
const binding = { apple: 'p.test', spotify: 'a'.repeat(22), appleName: 'Friends', spotifyName: 'Friends' }
const subject = 'user_friend',
  client = 'c'.repeat(32)
const issuer = 'https://issuer.test'
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})
async function setup() {
  vi.useFakeTimers()
  vi.stubEnv('CLERK_JWT_ISSUER_DOMAIN', issuer)
  vi.stubEnv('APPLE_MUSIC_TEAM_ID', 'test')
  vi.stubEnv('APPLE_MUSIC_KEY_ID', 'test')
  vi.stubEnv('APPLE_MUSIC_PRIVATE_KEY', signingKey)
  vi.stubEnv('DIAL_ENCRYPTION_KEY', privateKey)
  vi.stubEnv('SPOTIFY_RECONNECT_URI', spotifyReconnectUri)
  const t = convexTest(schema, modules)
  const viewer = t.withIdentity({ subject, issuer })
  const stranger = t.withIdentity({ subject, issuer: 'https://other.test' })
  const uid = await viewer.mutation(api.users.ensure, {})
  await stranger.mutation(api.users.ensure, {})
  const allow = () => t.mutation(internal.invitations.allow, { subject, client })
  const fetcher = vi.fn(async (request: URL | string, init?: RequestInit) => {
    const url = new URL(request)
    if (url.href === 'https://accounts.spotify.com/api/token' && init?.method === 'POST')
      return Response.json({
        access_token: 'transient-access',
        refresh_token: 'spotify-credential',
        scope: reconnectScopes([{ public: true }, { public: false }]).join(' '),
      })
    if (init?.method && init.method !== 'GET') throw Error('Unexpected write')
    if (url.href === 'https://api.spotify.com/v1/me') return Response.json({ id: 'friend' })
    if (url.pathname === '/v1/me/storefront') return Response.json({ data: [{ id: 'us' }] })
    if (url.pathname === '/v1/me/playlists')
      return Response.json({ items: [], offset: 0, next: null, total: 0 })
    if (url.pathname === '/v1/me/library/playlists') return Response.json({ data: [] })
    throw Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetcher)
  const owners = vi.fn(async () => ({
    appleVisibility: 'private',
    public: false,
    owner: 'friend',
    sharedId: undefined as string | undefined,
  }))
  const read = vi.fn(async () => ({ apple: [], spotify: [] }))
  providers.mockReturnValue({ owners, read })
  async function response(service: Service) {
    const { revision, issuedAt, spki } = await viewer.action(api.firstSync.start, { service })
    const fields =
      service === 'spotify' ? { code: 'some-code', verifier: 'v'.repeat(64) } : { user: 'apple-credential' }
    const box = await encryptGrant(spki, { service, revision, issuedAt, ...fields })
    return { service, box }
  }
  const connect = async (service: Service) => viewer.action(api.firstSync.finish, await response(service))
  async function both() {
    await allow()
    await connect('spotify')
    await connect('apple')
  }
  const profile = () => t.run((ctx) => ctx.db.get(uid))
  const pairs = () => t.run((ctx) => ctx.db.query('playlistPairs').collect())
  return { t, viewer, stranger, uid, allow, response, fetcher, connect, both, owners, read, profile, pairs }
}

it('requires an operator invitation for the exact authenticated subject and issuer', async () => {
  const { t, viewer, stranger, allow, fetcher } = await setup()
  expect(await viewer.query(api.invitations.status, {})).toBeNull()
  await expect(viewer.action(api.firstSync.start, { service: 'spotify' })).rejects.toThrow(/denied/)
  await allow()
  await expect(allow()).rejects.toThrow(/denied/)
  expect(await stranger.query(api.invitations.status, {})).toBeNull()
  await expect(stranger.action(api.firstSync.directory, {})).rejects.toThrow(/denied/)
  await expect(t.mutation(api.invitations.confirm, { ticket: 'x' })).rejects.toThrow(/denied/)
  expect(await viewer.query(api.invitations.status, {})).toMatchObject({ apple: false, spotify: false })
  expect(fetcher).not.toHaveBeenCalled()
})

it('stages encrypted credentials, previews read-only, and schedules just the confirmed pair', async () => {
  const { t, viewer, stranger, both, profile, pairs, allow, uid } = await setup()
  await t.mutation(internal.daily.connect, {
    source: 'p.day',
    target: 'z'.repeat(22),
    grant: 'separate',
    owner: 'other',
    market: 'us',
    seen: [],
  })
  await both()
  expect(await viewer.query(api.invitations.status, {})).toMatchObject({ apple: true, spotify: true })
  expect(await viewer.action(api.firstSync.directory, {})).toMatchObject({
    apple: [],
    spotify: [],
    spotifyAccess: 'both',
  })
  const { ticket } = await viewer.action(api.firstSync.preview, binding)
  expect(JSON.stringify(await profile())).not.toMatch(/spotify-credential|apple-credential|transient-access/)
  expect(await pairs()).toHaveLength(0)
  await expect(stranger.mutation(api.invitations.confirm, { ticket })).rejects.toThrow(/denied/)
  await expect(viewer.mutation(api.invitations.confirm, { ticket: 'bogus' })).rejects.toThrow(/expired/)
  await viewer.mutation(api.invitations.confirm, { ticket })
  expect((await profile())?.invitation).toBeUndefined()
  const rows = await pairs()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    manager: uid,
    apple: binding.apple,
    spotify: binding.spotify,
    cadence: 'daily',
  })
  expect(unseal(rows[0]!.grant)).toEqual({
    owner: 'friend',
    binding,
    appleVisibility: 'private',
    public: false,
    user: 'apple-credential',
    refresh: 'spotify-credential',
    client,
  })
  expect(await viewer.query(api.users.syncStatus, {})).toMatchObject([{ name: 'Friends', twoWay: true }])
  expect(await stranger.query(api.users.syncStatus, {})).toEqual([])
  expect(await viewer.query(api.users.connected, {})).toBe(true)
  await expect(viewer.mutation(api.invitations.confirm, { ticket })).rejects.toThrow(/denied/)
  await expect(allow()).rejects.toThrow(/denied/)
})

it('rejects replayed grants, mismatched scopes and playlist ownership before reading tracks', async () => {
  const { viewer, allow, fetcher, response, connect, owners, read } = await setup()
  await allow()
  fetcher.mockResolvedValueOnce(
    Response.json({ access_token: 'access', refresh_token: 'refresh', scope: 'playlist-read-private' }),
  )
  await expect(connect('spotify')).rejects.toThrow(/permissions/)
  const first = await response('spotify')
  await viewer.action(api.firstSync.finish, first)
  await expect(viewer.action(api.firstSync.finish, first)).rejects.toThrow(/expired/)
  await connect('apple')
  owners.mockResolvedValueOnce({
    sharedId: undefined,
    owner: 'somebody-else',
    public: true,
    appleVisibility: 'private',
  })
  await expect(viewer.action(api.firstSync.preview, binding)).rejects.toThrow(/permission/)
  expect(read).not.toHaveBeenCalled()
})
it('expires previews, discards staging, and blocks stale callbacks after revocation', async () => {
  const { t, viewer, both, uid, profile, response, pairs } = await setup()
  await both()
  const { ticket } = await viewer.action(api.firstSync.preview, binding)
  const expires = (await profile())!.invitation!.session!.expires
  vi.setSystemTime(Date.now() + 11 * 60_000)
  await expect(viewer.mutation(api.invitations.confirm, { ticket })).rejects.toThrow(/expired/)
  vi.setSystemTime(expires)
  await t.mutation(internal.invitations.purge, { user: uid, expires })
  expect((await profile())?.invitation?.session).toBeUndefined()
  const pending = await response('spotify')
  await viewer.mutation(api.invitations.cancel, {})
  await expect(viewer.action(api.firstSync.finish, pending)).rejects.toThrow(/expired/)
  await t.mutation(internal.invitations.revoke, { subject })
  await expect(viewer.action(api.firstSync.finish, pending)).rejects.toThrow(/denied/)
  expect(await pairs()).toHaveLength(0)
})
it('blocks a daily source alias at both preview and confirmation even when the library IDs differ', async () => {
  const { t, viewer, owners, read, both, pairs } = await setup()
  await both()
  owners.mockResolvedValue({ owner: 'friend', appleVisibility: 'public', public: true, sharedId: 'pl.day' })
  const { ticket } = await viewer.action(api.firstSync.preview, binding)
  await t.mutation(internal.daily.connect, {
    source: 'pl.day',
    target: 'z'.repeat(22),
    grant: 'separate',
    owner: 'other',
    market: 'us',
    seen: [],
  })
  await expect(viewer.mutation(api.invitations.confirm, { ticket })).rejects.toThrow(/linked/)
  await expect(viewer.action(api.firstSync.preview, binding)).rejects.toThrow(/linked/)
  expect(read).toHaveBeenCalledTimes(1)
  expect(await pairs()).toHaveLength(0)
})
it('allows a fresh invitation after the only managed connection is disconnected', async () => {
  const { t, viewer, both, profile, allow } = await setup()
  await both()
  const { ticket } = await viewer.action(api.firstSync.preview, binding)
  await viewer.mutation(api.invitations.confirm, { ticket })
  const id = (await profile())!.syncs!.pair
  await t.run((ctx) => ctx.db.patch(id, { until: 0, reservedUntil: 0 }))
  expect(await t.mutation(internal.pairs.control, { id, command: 'disconnect' })).toBe(true)
  expect((await profile())?.syncs).toBeUndefined()
  await allow()
  expect(await viewer.query(api.invitations.status, {})).toMatchObject({ apple: false, spotify: false })
})

async function linkedFriend() {
  const data = await setup()
  const { viewer, profile, t, both } = data
  await both()
  const { ticket } = await viewer.action(api.firstSync.preview, binding)
  await viewer.mutation(api.invitations.confirm, { ticket })
  const id = (await profile())!.syncs!.pair
  return {
    ...data,
    id,
    finish: () => t.run((ctx) => ctx.db.patch(id, { until: 0, reservedUntil: 0, phase: 'verified' })),
  }
}
it('disconnects all invited pairs atomically while retaining the account and leaving both providers untouched', async () => {
  const { t, viewer, uid, stranger, pairs, finish, profile, allow, id, fetcher } = await linkedFriend()
  const disconnect = api.connectionData.disconnect
  expect((await viewer.query(api.connectionData.availability, {}))?.selfService).toEqual([id])
  await expect(stranger.mutation(disconnect, { pairs: [id] })).rejects.toThrow(/denied/)
  await expect(viewer.mutation(disconnect, { pairs: [id] })).rejects.toThrow(/busy/)
  await finish()
  const child = await t.run(async (ctx) => {
    await ctx.db.patch(uid, {
      keptEditions: ['old'],
      nextAudit: Date.now(),
      cleanupHistory: [{ kind: 'weekly', at: Date.now() }],
    })
    const { _id, _creationTime, ...rest } = (await ctx.db.get(id))!
    return ctx.db.insert('playlistPairs', { ...rest, apple: 'p.child', spotify: 'b'.repeat(22), parent: id })
  })
  await expect(viewer.mutation(disconnect, { pairs: [id] })).rejects.toThrow(/changed/)
  expect(await pairs()).toHaveLength(2)
  const args = { pairs: [id, child] }
  await t.run((ctx) => ctx.db.patch(child, { until: Date.now() + 1000 }))
  await expect(viewer.mutation(disconnect, args)).rejects.toThrow(/busy/)
  await t.run((ctx) => ctx.db.patch(child, { until: 0 }))
  fetcher.mockClear()
  await viewer.mutation(disconnect, args)
  expect(await pairs()).toEqual([])
  const saved = await profile()
  expect(saved?._id).toBe(uid)
  for (const key of ['syncs', 'keptEditions', 'nextAudit', 'cleanupHistory', 'invitation'])
    expect(saved).not.toHaveProperty(key)
  expect(await viewer.query(api.users.connected, {})).toBe(false)
  expect(await viewer.query(api.users.syncStatus, {})).toEqual([])
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(fetcher).not.toHaveBeenCalled()
  await expect(viewer.mutation(disconnect, args)).rejects.toThrow(/denied/)
  await allow()
})
it('never disconnects a family with inconsistent managers', async () => {
  const { t, viewer, finish, id } = await linkedFriend()
  await finish()
  const child = await t.run(async (ctx) => {
    const { _id, _creationTime, ...rest } = (await ctx.db.get(id))!
    return ctx.db.insert('playlistPairs', {
      ...rest,
      apple: 'p.child',
      spotify: 'b'.repeat(22),
      parent: id,
      manager: undefined,
    })
  })
  expect((await viewer.query(api.connectionData.availability, {}))?.selfService).toBeUndefined()
  await expect(viewer.mutation(api.connectionData.disconnect, { pairs: [id, child] })).rejects.toThrow(
    /changed/,
  )
  expect(await t.run((ctx) => ctx.db.get(child))).toBeTruthy()
})

it('keeps removal available without reconnect settings and excludes unleased operator library access', async () => {
  const { t, viewer, id, finish } = await linkedFriend()
  await finish()
  vi.stubEnv('SPOTIFY_RECONNECT_URI', '')
  vi.stubEnv('APPLE_MUSIC_TEAM_ID', '')
  expect(await viewer.query(api.connectionData.availability, {})).toEqual({
    selfService: [id],
    apple: false,
    spotify: false,
  })
  expect(await t.query(internal.pairs.forAppleAudit, { id })).toBeNull()
  await viewer.mutation(api.connectionData.disconnect, { pairs: [id] })
  expect(await viewer.query(api.connectionData.availability, {})).toBeNull()
})
