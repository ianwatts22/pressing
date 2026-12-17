import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { internal } from '../convex/_generated/api'
import { generateKeyPairSync } from 'node:crypto'
import schema from '../convex/schema'
import { encryptGrant } from '../src/personal/auth'
import { soundCloudRedirect } from '../engine/soundcloud'
import { cloudTracks } from '../engine/soundcloudSync'
import { unseal } from '../engine/privateGrant'

const modules = import.meta.glob('../convex/**/*.ts')
const { soundcloud } = internal
const key = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'der' })
  .toString('base64')
const urn = 'soundcloud:playlists:428'
const transport = vi.fn<typeof fetch>()
beforeEach(() => {
  vi.stubGlobal('fetch', transport)
  vi.stubEnv('PASS_THE_SET_SOUNDCLOUD_APPROVED', 'true')
  vi.stubEnv('SOUNDCLOUD_CLIENT_ID', 'synthetic-client')
  vi.stubEnv('SOUNDCLOUD_CLIENT_SECRET', 'synthetic-secret')
  vi.stubEnv('DIAL_ENCRYPTION_KEY', key)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  transport.mockReset()
})

async function connect() {
  const t = convexTest(schema, modules)
  const settings = await t.action(soundcloud.config, {})
  expect(settings).toEqual({ clientId: 'synthetic-client', key: expect.any(String) })
  const verifier = 'x'.repeat(64)
  const pending = await encryptGrant(settings!.key, { code: 'synthetic-code', verifier })
  transport.mockResolvedValueOnce(
    Response.json({ access_token: 'synthetic-access', expires_in: 3600, refresh_token: 'unused' }),
  )
  const result = await t.action(soundcloud.request, { command: 'connect', grant: pending })
  const [url, init] = transport.mock.calls[0]!
  expect(url).toBe('https://secure.soundcloud.com/oauth/token')
  expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({
    code: 'synthetic-code',
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: soundCloudRedirect,
    client_id: 'synthetic-client',
    client_secret: 'synthetic-secret',
  })
  const grant = result.grant!
  expect(result.expires).toBeGreaterThan(Date.now())
  expect(result.expires).toBeLessThanOrEqual(Date.now() + 3600000)
  expect(grant).toBeTruthy()
  expect(grant).not.toContain('synthetic-access')
  expect(unseal(grant)).toEqual({
    provider: 'soundcloud',
    token: 'synthetic-access',
    expires: result.expires,
  })
  return { t, grant }
}

it('needs explicit approval and app credentials before any request', async () => {
  const t = convexTest(schema, modules)
  vi.stubEnv('PASS_THE_SET_SOUNDCLOUD_APPROVED', undefined)
  expect(await t.action(soundcloud.config, {})).toBeNull()
  expect(await t.action(soundcloud.request, { command: 'connect', grant: 'fixture' })).toMatchObject({
    error: 'SoundCloud is disabled.',
  })
  vi.stubEnv('PASS_THE_SET_SOUNDCLOUD_APPROVED', 'true')
  vi.stubEnv('SOUNDCLOUD_CLIENT_SECRET', undefined)
  expect(await t.action(soundcloud.config, {})).toBeNull()
  expect(transport).not.toHaveBeenCalled()
})

it('reads playlist summaries first, then follows only same-playlist pages and keeps repetitions', async () => {
  const { t, grant } = await connect()
  const song = {
    urn: 'soundcloud:tracks:12',
    title: 'Sample',
    metadata_artist: 'Artist',
    user: { username: 'Uploader' },
  }
  const path = '/playlists/' + urn + '/tracks'
  transport
    .mockResolvedValueOnce(
      Response.json({
        collection: [{ urn, title: 'Set', track_count: 2, secret_token: 'unused', tracks: [song] }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ collection: [song], next_href: 'https://api.soundcloud.com' + path + '?cursor=next' }),
    )
    .mockResolvedValueOnce(Response.json({ collection: [song], next_href: null }))
  expect(await t.action(soundcloud.request, { command: 'read', grant })).toEqual({
    rows: [{ urn, title: 'Set', count: 2 }],
    partial: false,
  })
  const index = new URL(String(transport.mock.calls[1]![0]))
  expect(index.pathname).toBe('/me/playlists')
  expect(index.searchParams.get('show_tracks')).toBe('false')
  expect(index.searchParams.get('linked_partitioning')).toBe('true')
  const track = { urn: song.urn, title: 'Sample', artist: 'Artist', uploader: 'Uploader' }
  expect(await t.action(soundcloud.request, { command: 'read', grant, urn })).toEqual({
    rows: [track, track],
    partial: false,
  })
  for (const [url, init] of transport.mock.calls.slice(1)) {
    expect(new URL(String(url)).origin).toBe('https://api.soundcloud.com')
    expect(init?.method ?? 'GET').toBe('GET')
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('Authorization')).toBe('OAuth synthetic-access')
  }
})

it('reports unreadable rows, rejects unexpected paging destinations, and never retries 429s', async () => {
  const { t, grant } = await connect()
  const read = () => t.action(soundcloud.request, { command: 'read', grant })
  transport
    .mockResolvedValueOnce(Response.json({ collection: [null] }))
    .mockResolvedValueOnce(
      Response.json({ collection: [], next_href: 'https://example.invalid/me/playlists' }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
  expect(await read()).toEqual({ rows: [], partial: true })
  expect((await read()).error).toMatch(/unexpected/)
  const now = Date.now()
  expect((await read()).retryAt).toBeGreaterThanOrEqual(now + 60000)
  expect(transport).toHaveBeenCalledTimes(4)
})

it('only revokes app access on explicit disconnect', async () => {
  const { t, grant } = await connect()
  transport.mockResolvedValueOnce(new Response(null, { status: 204 }))
  expect(await t.action(soundcloud.request, { command: 'disconnect', grant })).toEqual({})
  expect(transport).toHaveBeenLastCalledWith(
    'https://api.soundcloud.com/disconnect',
    expect.objectContaining({ method: 'POST' }),
  )
})

it('passes match evidence from the gated reader to the planner without treating uploaders as artists', async () => {
  const { t, grant } = await connect()
  const track = {
    urn: 'soundcloud:tracks:900',
    title: 'Sample',
    user: { username: 'Label' },
    duration: 210000,
    isrc: 'ZZPTS2600001',
    access: 'playable',
  }
  transport.mockResolvedValueOnce(
    Response.json({ collection: [track, { ...track, metadata_artist: 'Singer' }] }),
  )
  const result = await t.action(soundcloud.request, { command: 'read', grant, urn })
  const rows = cloudTracks(result, 2)
  expect(rows[0]).toMatchObject({ artist: '', uploader: 'Label' })
  expect(rows[1]).toMatchObject({
    artist: 'Singer',
    uploader: 'Label',
    seconds: 210,
    available: true,
    isrc: track.isrc,
  })
})
