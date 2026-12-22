import { convexTest } from 'convex-test'
import { afterEach, expect, it, vi } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { seal, unseal } from '../engine/privateGrant'
import {
  accountOrigin,
  challengeDuration,
  reconnectScopes,
  spotifyCallback,
  spotifyReconnectUri,
} from '../engine/connections'
import { encryptGrant } from '../src/personal/auth'
import schema from '../convex/schema'
import { api, internal } from '../convex/_generated/api'

const modules = import.meta.glob('../convex/**/*.ts')
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'der' })
  .toString('base64')
const signingKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString()
const binding = { apple: 'p.test', spotify: 'a'.repeat(22), appleName: 'Friends', spotifyName: 'Friends' }
const grant = {
  binding,
  owner: 'me',
  user: 'old-apple',
  client: 'client',
  refresh: 'old-spotify',
  public: false,
  appleVisibility: 'private',
}
const spotify = {
  id: binding.spotify,
  name: binding.spotifyName,
  owner: { id: 'me' },
  public: false,
  collaborative: false,
}
const token = {
  access_token: 'temporary',
  refresh_token: 'new-spotify',
  scope: 'playlist-read-private playlist-modify-private',
}
const apple = {
  id: binding.apple,
  attributes: { name: binding.appleName, canEdit: true, isPublic: false, isCollaborative: false },
}
const verifier = 'A'.repeat(64)
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
async function setup() {
  vi.useFakeTimers()
  const subject = 'user_test',
    issuer = 'https://issuer.test'
  vi.stubEnv('CLERK_JWT_ISSUER_DOMAIN', issuer)
  vi.stubEnv('APPLE_MUSIC_TEAM_ID', 'test')
  vi.stubEnv('APPLE_MUSIC_KEY_ID', 'test')
  vi.stubEnv('APPLE_MUSIC_PRIVATE_KEY', signingKey)
  vi.stubEnv('DIAL_ENCRYPTION_KEY', privateKey)
  vi.stubEnv('SPOTIFY_RECONNECT_URI', spotifyReconnectUri)
  const t = convexTest(schema, modules)
  const viewer = t.withIdentity({ subject, issuer })
  const user = await viewer.mutation(api.users.ensure, {})
  const pair = await t.mutation(internal.pairs.enroll, {
    apple: binding.apple,
    spotify: binding.spotify,
    grant: seal(grant),
    anchor: { apple: 0, spotify: 0, digest: 'f'.repeat(64) },
    cadence: 'manual',
  })
  await t.mutation(internal.daily.connect, {
    source: 'p.day',
    target: 'z'.repeat(22),
    grant: 'separate',
    owner: 'me',
    market: 'us',
    seen: [],
  })
  await t.mutation(internal.users.linkPersonalSyncs, {
    subject,
    dailyTarget: 'z'.repeat(22),
    pair,
    pairName: 'Friends',
  })
  const connect = (enabled: boolean) =>
    t.mutation(internal.users.setConnectedTools, { subject, pair, enabled })
  await t.run((ctx) => ctx.db.patch(pair, { phase: 'verified', until: 0 }))
  await connect(true)
  const start = async (service: 'apple' | 'spotify') => {
    const auth = await viewer.action(api.connections.start, { service })
    const { spki, revision, issuedAt } = auth
    const details = service === 'apple' ? { user: 'new-apple' } : { code: 'auth-code', verifier }
    const box = await encryptGrant(spki, { service, revision, issuedAt, ...details })
    return { auth, box, finish: () => viewer.action(api.connections.finish, { service, box }) }
  }
  const read = async () => {
    const row = await t.run((ctx) => ctx.db.get(pair))
    expect(row?.reservedUntil ?? 0).toBe(0)
    expect(row?.phase).toBe('verified')
    return unseal(row!.grant)
  }
  const mock = vi.fn(async (input: string | URL, options?: RequestInit) => {
    const url = new URL(input)
    if (url.href === 'https://accounts.spotify.com/api/token') return Response.json(token)
    if (url.href === 'https://api.spotify.com/v1/me') return Response.json({ id: 'me' })
    if (
      url.href ===
      'https://api.spotify.com/v1/playlists/' +
        binding.spotify +
        '?fields=id,name,owner(id),public,collaborative'
    )
      return Response.json(spotify)
    if (url.href === 'https://api.music.apple.com/v1/me/library/playlists/' + binding.apple)
      return Response.json({ data: [apple] })
    throw Error('Unexpected call ' + options?.method)
  })
  vi.stubGlobal('fetch', mock)
  return { t, viewer, user, pair, connect, start, read, mock }
}

it('offers reconnect only to the current manager and only for a registered exact Spotify redirect', async () => {
  const { t, viewer, start, connect, mock } = await setup()
  const unknown = t.withIdentity({ subject: 'other', issuer: 'https://issuer.test' })
  for (const client of [t, unknown]) {
    expect(await client.query(api.connectionData.availability, {})).toBeNull()
    await expect(client.action(api.connections.start, { service: 'apple' })).rejects.toThrow('denied')
    await expect(
      client.action(api.connections.finish, { service: 'spotify', box: 'untrusted' }),
    ).rejects.toThrow('denied')
  }
  vi.stubEnv('SPOTIFY_RECONNECT_URI', 'https://untrusted.test/account?tool=connect')
  expect(await viewer.query(api.connectionData.availability, {})).toEqual({ apple: true, spotify: false })
  await expect(start('spotify')).rejects.toThrow('denied')
  const { finish } = await start('apple')
  await connect(false)
  await expect(finish()).rejects.toThrow('denied')
  expect(mock).not.toHaveBeenCalled()
})

it('limits the MusicKit browser token to the app and rotates only the same editable Apple playlist account', async () => {
  const { t, start, read, mock } = await setup()
  const { auth, finish, box } = await start('apple')
  if (auth.service !== 'apple') throw Error('Wrong service')
  const payload = JSON.parse(Buffer.from(auth.developerToken.split('.')[1]!, 'base64url').toString())
  expect(payload.origin).toEqual([accountOrigin])
  expect(payload.exp - payload.iat).toBeLessThanOrEqual(600)
  expect(JSON.stringify(auth)).not.toContain(grant.user)
  expect(box).not.toContain('new-apple')
  await finish()
  expect(mock).toHaveBeenCalledTimes(1)
  expect(mock.mock.calls[0]?.[1]).toMatchObject({
    method: 'GET',
    redirect: 'error',
    headers: { 'Music-User-Token': 'new-apple' },
  })
  expect(await read()).toEqual({ ...grant, user: 'new-apple' })
  expect((await t.run((ctx) => ctx.db.query('dailySync').unique()))?.grant).toBe('separate')
  await expect(finish()).rejects.toThrow('expired')
  expect(mock).toHaveBeenCalledTimes(1)
})

it.each([
  { data: [] },
  { data: [{ ...apple, id: 'p.different' }] },
  { data: [{ ...apple, attributes: { ...apple.attributes, name: 'Other' } }] },
  { data: [{ ...apple, attributes: { ...apple.attributes, canEdit: false } }] },
  { data: [{ ...apple, attributes: { ...apple.attributes, isCollaborative: true } }] },
  { data: [{ ...apple, attributes: { ...apple.attributes, isPublic: true } }] },
])('rejects incomplete or different Apple binding %#', async (response) => {
  const { start, read, mock } = await setup()
  const { finish } = await start('apple')
  mock.mockResolvedValueOnce(Response.json(response))
  await expect(finish()).rejects.toThrow()
  expect(await read()).toEqual(grant)
})

it('blocks an active cleanup before a token exchange, including one started mid-approval', async () => {
  const { t, user, start, mock } = await setup()
  const { finish } = await start('apple')
  await t.run((ctx) =>
    ctx.db.patch(user, {
      cleanup: {
        box: 'encrypted',
        purgeAt: Date.now() + 60_000,
        retryAt: 0,
        view: {
          ticket: 'x',
          phase: 'ready',
          name: 'Ready',
          expires: Date.now() + 60_000,
          playlistCount: 0,
          additions: 0,
          remaining: 0,
          reason: '',
          items: [],
        },
      },
    }),
  )
  await expect(finish()).rejects.toThrow('cleanup')
  await expect(start('apple')).rejects.toThrow('cleanup')
  expect(mock).not.toHaveBeenCalled()
})

it('exchanges a Spotify PKCE grant server-side, validates /me and playlist, and only replaces refresh', async () => {
  const { start, read, mock } = await setup()
  const { auth, finish } = await start('spotify')
  expect(auth).toMatchObject({ service: 'spotify', client: 'client', scopes: token.scope.split(' ') })
  expect(JSON.stringify(auth)).not.toContain(grant.refresh)
  await finish()
  expect(mock).toHaveBeenCalledTimes(3)
  const options = mock.mock.calls[0]![1]!
  expect(options).toMatchObject({ method: 'POST', redirect: 'error' })
  expect(Object.fromEntries(options.body as URLSearchParams)).toEqual({
    grant_type: 'authorization_code',
    code: 'auth-code',
    client_id: 'client',
    redirect_uri: spotifyReconnectUri,
    code_verifier: verifier,
  })
  for (const [, opts] of mock.mock.calls.slice(1))
    expect(opts).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer temporary' } })
  expect(await read()).toEqual({ ...grant, refresh: token.refresh_token })
})

it.each([
  [{ ...token, scope: 'playlist-read-private' }, spotify, 'me'],
  [{ ...token, scope: token.scope + ' user-library-read' }, spotify, 'me'],
  [token, { ...spotify, public: true }, 'me'],
  [token, { ...spotify, collaborative: true }, 'me'],
  [token, spotify, 'other'],
  [token, { ...spotify, owner: { id: 'other' } }, 'other'],
] as const)('rejects the wrong Spotify account, playlist or permissions %#', async (reply, list, id) => {
  const { start, read, mock } = await setup()
  const { finish } = await start('spotify')
  mock.mockImplementation(async (input) =>
    Response.json(
      new URL(input).pathname === '/api/token' ? reply : new URL(input).pathname === '/v1/me' ? { id } : list,
    ),
  )
  await expect(finish()).rejects.toThrow()
  expect(await read()).toEqual(grant)
})

it('rejects stale callbacks before provider access', async () => {
  const { start, mock } = await setup()
  const { finish } = await start('spotify')
  vi.setSystemTime(Date.now() + challengeDuration + 1)
  await expect(finish()).rejects.toThrow('expired')
  expect(mock).not.toHaveBeenCalled()
})

it('rechecks access after a provider read and refuses an account disabled mid-flight', async () => {
  const { start, mock, connect, read } = await setup()
  const { finish } = await start('apple')
  mock.mockImplementationOnce(async () => {
    await connect(false)
    return Response.json({ data: [apple] })
  })
  await expect(finish()).rejects.toThrow('denied')
  expect(await read()).toEqual(grant)
})

it('validates the same-tab callback and never accepts ambiguous code or state', () => {
  const now = Date.now()
  const pending = { state: 'nonce', verifier, spki: 'key', issuedAt: now, revision: 'rev' }
  const raw = JSON.stringify(pending)
  const params = new URLSearchParams('code=one&state=nonce')
  expect(spotifyCallback(params, raw, now - 5000)?.grant.code).toBe('one')
  expect(spotifyCallback(params, raw, now)?.grant).toMatchObject({ code: 'one', verifier, revision: 'rev' })
  expect(spotifyCallback(params, raw, now + challengeDuration + 1)).toBeNull()
  expect(spotifyCallback(params, null, now)).toBeNull()
  for (const value of [
    'code=one&state=other',
    'code=one&state=nonce&error=denied',
    'code=one&state=nonce&code=two',
    'state=nonce&code=one&state=other',
  ])
    expect(spotifyCallback(new URLSearchParams(value), raw, now)).toBeNull()
  expect(reconnectScopes([{ public: true }, { public: false }, { public: true }])).toEqual([
    'playlist-read-private',
    'playlist-modify-public',
    'playlist-modify-private',
  ])
})

it('keeps the shared Spotify cooldown and never retries an authorization code', async () => {
  const { t, start, read, mock } = await setup()
  const { finish } = await start('spotify')
  mock.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '3900' } }))
  await expect(finish()).rejects.toThrow('cooldown')
  const budget = await t.query(internal.searchBudget.status, {})
  expect(budget.providerUntil).toBeGreaterThanOrEqual(Date.now() + 3_900_000)
  expect(budget.providerUntil).toBeLessThan(Date.now() + 3_901_000)
  vi.setSystemTime(Date.now() + 1500)
  await expect(finish()).rejects.toThrow('cooldown')
  expect(mock).toHaveBeenCalledTimes(1)
  expect(await read()).toEqual(grant)
})

it('respects the family lease instead of racing syncs and cleanup', async () => {
  const { t, pair, start, mock } = await setup()
  const { finish } = await start('spotify')
  const reservedUntil = Date.now() + 5000
  await t.run((ctx) => ctx.db.patch(pair, { reservedUntil }))
  await expect(finish()).rejects.toThrow('busy')
  expect(mock).not.toHaveBeenCalled()
  expect((await t.run((ctx) => ctx.db.get(pair)))?.reservedUntil).toBe(reservedUntil)
})

it('won’t overwrite a newer credential after a successful provider check', async () => {
  const { t, pair, start, mock, read } = await setup()
  const { finish } = await start('apple')
  const newer = { ...grant, refresh: 'another-authorized-token' }
  mock.mockImplementationOnce(async () => {
    await t.run((ctx) => ctx.db.patch(pair, { grant: seal(newer) }))
    return Response.json({ data: [apple] })
  })
  await expect(finish()).rejects.toThrow('changed')
  expect(await read()).toEqual(newer)
})

it('requires just the scopes used by approved children and rejects stale child approvals', async () => {
  const { t, user, pair, start, mock, read } = await setup()
  const child = { ...binding, apple: 'p.next', spotify: 'z'.repeat(21) + '1' }
  const approval = seal({ binding: child, owner: grant.owner, public: true, appleVisibility: 'private' })
  const old = await start('spotify')
  const childId = await t.run((ctx) =>
    ctx.db.insert('playlistPairs', {
      apple: child.apple,
      spotify: child.spotify,
      grant: approval,
      cadence: 'manual',
      manager: user,
      parent: pair,
      anchor: { apple: 0, spotify: 0, digest: '0'.repeat(64) },
      generation: 1,
      phase: 'connected',
      due: 0,
      until: 0,
      checked: 0,
      addedApple: 0,
      addedSpotify: 0,
      held: 0,
      deferred: 0,
    }),
  )
  await expect(old.finish()).rejects.toThrow('expired')
  expect(mock).not.toHaveBeenCalled()
  const { auth, finish } = await start('spotify')
  expect(auth).toMatchObject({
    scopes: ['playlist-read-private', 'playlist-modify-private', 'playlist-modify-public'],
  })
  mock.mockResolvedValueOnce(Response.json({ ...token, scope: token.scope + ' playlist-modify-public' }))
  await finish()
  expect(await read()).toEqual({ ...grant, refresh: token.refresh_token })
  expect((await t.run((ctx) => ctx.db.get(childId)))?.grant).toBe(approval)
})

it('sanitizes provider errors without replacing credentials or exposing secrets', async () => {
  const { start, mock, read } = await setup()
  const { finish } = await start('apple')
  mock.mockRejectedValueOnce(Error('Music-User-Token: new-apple'))
  await expect(finish()).rejects.toThrow('unavailable')
  expect(await read()).toEqual(grant)
})

it('only migrates missing visibility for previously verified private Apple playlists', async () => {
  const { t, pair, read, start } = await setup()
  const { appleVisibility, ...legacy } = grant
  await t.run((ctx) => ctx.db.patch(pair, { grant: seal(legacy) }))
  await expect((await start('apple')).finish()).rejects.toThrow(/changed/)
  expect(await read()).toEqual(legacy)
  vi.advanceTimersByTime(1200)
  await t.run((ctx) => ctx.db.patch(pair, { checked: Date.now() }))
  await (await start('apple')).finish()
  expect(await read()).toEqual({ ...grant, user: 'new-apple' })
})
