import { convexTest } from 'convex-test'
import { afterEach, it, expect, vi } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { seal } from '../engine/privateGrant'
import schema from '../convex/schema'
import { api, internal } from '../convex/_generated/api'
import { scanSummary } from '../convex/maintenanceSummary'
const modules = import.meta.glob('../convex/**/*.ts')
const week = 7 * 86400000
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ format: 'der', type: 'pkcs8' })
  .toString('base64')
const appleKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  .privateKey.export({ format: 'pem', type: 'pkcs8' })
  .toString()
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
async function setup() {
  vi.useFakeTimers()
  const issuer = 'https://issuer.example',
    subject = 'user_test'
  vi.stubEnv('CLERK_JWT_ISSUER_DOMAIN', issuer)
  vi.stubEnv('DIAL_ENCRYPTION_KEY', privateKey)
  vi.stubEnv('APPLE_MUSIC_TEAM_ID', 'test')
  vi.stubEnv('APPLE_MUSIC_KEY_ID', 'test')
  vi.stubEnv('APPLE_MUSIC_PRIVATE_KEY', appleKey)
  const t = convexTest(schema, modules)
  const viewer = t.withIdentity({ issuer, subject })
  const user = await viewer.mutation(api.users.ensure, {})
  const binding = { apple: 'p.test', spotify: 'a'.repeat(22), appleName: 'a', spotifyName: 'b' }
  const grant = seal({ binding, user: 'apple', client: 'abc', refresh: 'ok', public: false, owner: 'me' })
  const pair = await t.mutation(internal.pairs.enroll, {
    apple: binding.apple,
    spotify: binding.spotify,
    grant,
    anchor: { apple: 0, spotify: 0, digest: 'f'.repeat(64) },
    cadence: 'manual',
  })
  await t.mutation(internal.daily.connect, {
    source: 'p.day',
    target: 'z'.repeat(22),
    grant: 'abc',
    owner: 'me',
    market: 'us',
    seen: [],
  })
  await t.mutation(internal.users.linkPersonalSyncs, {
    subject,
    dailyTarget: 'z'.repeat(22),
    pair,
    pairName: 'Pair',
  })
  const connect = (enabled: boolean) =>
    t.mutation(internal.users.setConnectedTools, { subject, pair, enabled })
  await t.run((ctx) => ctx.db.patch(pair, { until: 0, phase: 'verified' }))
  await connect(true)
  const status = () => viewer.query(api.maintenance.status, {})
  const enable = (enabled: boolean) => viewer.mutation(api.maintenance.configure, { enabled })
  const scan = async (id: string, skipped = 0) => {
    const lease = await viewer.mutation(internal.users.beginRead, { scan: true, planning: true })
    const summary = scanSummary(pair, {
      recordingGroups: 1,
      compilationEntries: 1,
      skipped,
      degraded: 0,
      duplicateExamples: [{ recordingCode: id }],
      details: [{ fromId: '123' }],
    })
    await viewer.mutation(internal.users.checkpointCleanup, {
      id: pair,
      until: lease.until,
      grant,
      initial: true,
      value: null,
      summary,
    })
    await viewer.mutation(internal.users.endRead, { id: pair, until: lease.until, scan: true })
  }
  return { t, viewer, user, pair, grant, connect, status, enable, scan }
}
it('supports opt in only for connected accounts, reuses fresh scans and clears private history on disconnect', async () => {
  const { t, user, enable, scan, status, connect } = await setup()
  expect(await t.query(api.maintenance.status, {})).toBeNull()
  await expect(t.mutation(api.maintenance.configure, { enabled: true })).rejects.toThrow()
  await scan('111222333')
  const now = (await status())!.history[0]!.at
  const configured = await t.mutation(internal.maintenance.enableAndCheck, { user })
  expect(configured.reused).toBe(true)
  expect(configured.next).toBeGreaterThan(now + week - 3600000)
  expect(configured.next).toBeLessThanOrEqual(now + week)
  await enable(true)
  expect(await t.mutation(internal.maintenance.claim, { user })).toBeNull()
  expect(await status()).toMatchObject({
    enabled: true,
    history: [{ kind: 'scan', duplicates: 1, compilations: 1 }],
  })
  vi.setSystemTime(now + 31000)
  await scan('444555666')
  expect((await status())?.history[0]).toMatchObject({ newDuplicates: 1, newCompilations: 0 })
  expect(JSON.stringify(await t.run((ctx) => ctx.db.get(user)))).not.toContain('444555666')
  await connect(false)
  expect(await status()).toBeNull()
  await connect(true)
  expect(await status()).toMatchObject({ enabled: false, history: [] })
})
it('reads Apple library only and does not claim the same check twice', async () => {
  const { t, user, enable, status } = await setup()
  const read = vi.fn(async (input: string | URL, init: RequestInit) => {
    expect(new URL(input).pathname).toEqual('/v1/me/library/songs')
    expect(init.method).toBe('GET')
    return Response.json({ data: [] })
  })
  vi.stubGlobal('fetch', read)
  await enable(true)
  await t.action(internal.maintenanceRunner.check, { user })
  await t.action(internal.maintenanceRunner.check, { user })
  expect(read).toHaveBeenCalledTimes(1)
  expect(await status()).toMatchObject({
    enabled: true,
    running: false,
    history: [{ kind: 'weekly', duplicates: 0, compilations: 0 }],
  })
})
it('defers for provider cooldowns and drops results after opt-out', async () => {
  const { t, user, pair, grant, enable, status } = await setup()
  await enable(true)
  const later = Date.now() + 86400000
  await t.run((ctx) => ctx.db.patch(user, { appleRetryAt: later }))
  expect(await t.mutation(internal.maintenance.claim, { user })).toBeNull()
  expect((await status())?.next).toEqual(later)
  vi.setSystemTime(later)
  const lease = await t.mutation(internal.maintenance.claim, { user })
  expect(lease).toBeTruthy()
  await enable(false)
  await t.mutation(internal.maintenance.finish, { pair, until: lease!.until, user, grant })
  expect(await status()).toMatchObject({ enabled: false, history: [] })
  expect((await t.run((ctx) => ctx.db.get(pair)))?.reservedUntil).toBeUndefined()
})
it('persists the provider retry deadline and records one failure without replacing a prior plan', async () => {
  const { t, user, enable, status } = await setup()
  const read = vi.fn(async () => new Response(null, { status: 429, headers: { 'Retry-After': '90000' } }))
  vi.stubGlobal('fetch', read)
  const before = Date.now()
  await enable(true)
  await t.action(internal.maintenanceRunner.check, { user })
  const state = await status()
  expect(state?.history).toMatchObject([{ kind: 'failed' }])
  expect(state?.next).toBeGreaterThanOrEqual(before + 90000000)
  expect((await t.run((ctx) => ctx.db.get(user)))?.appleRetryAt).toBeGreaterThanOrEqual(before + 90000000)
  expect(read).toHaveBeenCalledTimes(1)
})

it('clears consent and findings when the private launcher disconnects a root', async () => {
  const { t, user, pair, scan, enable } = await setup()
  await scan('AAA')
  await enable(true)
  expect(await t.mutation(internal.pairs.control, { id: pair, command: 'disconnect' })).toBe(true)
  const owner = await t.run((ctx) => ctx.db.get(user))
  expect(owner?.connectedTools).toBe(false)
  expect(owner?.nextAudit).toBeUndefined()
  expect(owner?.findings).toBeUndefined()
  expect(owner?.cleanupHistory).toBeUndefined()
})
it('reports new findings on partial reads without forgetting temporarily missing recordings', async () => {
  const { scan, status } = await setup()
  await scan('AAA')
  vi.setSystemTime(Date.now() + 31000)
  await scan('BBB', 1)
  expect((await status())?.history[0]).toMatchObject({ newDuplicates: 1, partial: true })
  vi.setSystemTime(Date.now() + 31000)
  await scan('AAA')
  expect((await status())?.history[0]).toMatchObject({ newDuplicates: 0, partial: false })
})
it('suppresses deltas after an overflowing partial union until a full baseline is restored', async () => {
  const { t, user, scan, status } = await setup()
  await t.run((ctx) =>
    ctx.db.patch(user, {
      findings: { duplicates: Array.from({ length: 2000 }, (_, i) => 'r:' + i), compilations: [] },
    }),
  )
  await scan('AAA', 1)
  expect((await t.run((ctx) => ctx.db.get(user)))?.findings?.incomplete).toBe(true)
  vi.setSystemTime(Date.now() + 31000)
  await scan('BBB')
  expect((await status())?.history[0]?.newDuplicates).toBeUndefined()
  vi.setSystemTime(Date.now() + 31000)
  await scan('CCC')
  expect((await status())?.history[0]?.newDuplicates).toBe(1)
})
