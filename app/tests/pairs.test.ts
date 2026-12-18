import { it, expect, afterEach, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { generateKeyPairSync } from 'node:crypto'
import { internal } from '../convex/_generated/api'
import schema from '../convex/schema'
import { seal } from '../engine/privateGrant'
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
  expect(await run()).toMatchObject({ phase: 'verified', addedApple: 1, addedSpotify: 1 })
  expect(provider.append).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(86400000)
  await t.mutation(api.tick, {})
  expect(await run()).toMatchObject({ phase: 'unchanged' })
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
