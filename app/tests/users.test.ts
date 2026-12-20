import { it, expect, vi } from 'vitest'
import { convexTest } from 'convex-test'
import schema from '../convex/schema'
import { api, internal } from '../convex/_generated/api'

const modules = import.meta.glob('../convex/**/*.ts')

it('requires an authenticated identity to register', async () => {
  const t = convexTest(schema, modules)
  expect(await t.query(api.users.current)).toBeNull()
  await expect(t.mutation(api.users.ensure)).rejects.toThrow('Sign in required')
})

it('binds one account to the issuer and subject, even with the same email', async () => {
  const t = convexTest(schema, modules)
  const identity = { subject: 'user_a', issuer: 'https://example.org', email: 'test@example.org' }
  const first = t.withIdentity(identity)
  const other = t.withIdentity({ ...identity, subject: 'user_b' })
  const anotherIssuer = t.withIdentity({ ...identity, issuer: 'https://different.example.org' })
  const id = await first.mutation(api.users.ensure)
  expect(await first.mutation(api.users.ensure)).toBe(id)
  expect(await other.query(api.users.current)).toBeNull()
  expect(await anotherIssuer.query(api.users.current)).toBeNull()
  expect(await other.mutation(api.users.ensure)).not.toBe(id)
  expect(await first.query(api.users.current)).toBe(id)
  expect(await t.query(api.users.current)).toBeNull()
  expect(await t.run((ctx) => ctx.db.query('users').collect())).toHaveLength(2)
})

it('exposes only job status to the linked account and drops disconnected jobs', async () => {
  const issuer = 'https://issuer.example'
  vi.stubEnv('CLERK_JWT_ISSUER_DOMAIN', issuer)
  try {
    const t = convexTest(schema, modules)
    const identity = { issuer, subject: 'user_a', email: 'a@example.org' }
    const viewer = t.withIdentity(identity)
    const other = t.withIdentity({ ...identity, subject: 'user_b' })
    const foreign = t.withIdentity({ ...identity, issuer: 'https://other.example' })
    await other.mutation(api.users.ensure)
    const pair = await t.run((ctx) =>
      ctx.db.insert('playlistPairs', {
        apple: 'apple',
        spotify: 'spotify',
        grant: 'private',
        cadence: 'weekly',
        anchor: { apple: 0, spotify: 0, digest: 'private' },
        phase: 'unchanged',
        due: 0,
        generation: 1,
        until: 0,
        checked: 123,
        addedApple: 0,
        addedSpotify: 0,
        held: 2,
        deferred: 0,
      }),
    )
    await t.mutation(internal.daily.connect, {
      source: 'test',
      market: 'us',
      target: 'destination',
      owner: 'test',
      grant: 'private',
      seen: [],
    })
    const args = { subject: identity.subject, pair, dailyTarget: 'destination', pairName: 'Friends' }
    await expect(t.mutation(internal.users.linkPersonalSyncs, args)).rejects.toThrow(
      'Account has not signed in',
    )
    await viewer.mutation(api.users.ensure)
    await expect(
      t.mutation(internal.users.linkPersonalSyncs, { ...args, dailyTarget: 'wrong' }),
    ).rejects.toThrow('targets')
    expect(await viewer.query(api.users.syncStatus)).toEqual([])
    const result = await t.mutation(internal.users.linkPersonalSyncs, args)
    expect(result).toEqual([
      {
        name: 'dial',
        cadence: 'daily',
        twoWay: false,
        checked: 0,
        state: 'connected',
        held: 0,
      },
      { name: 'Friends', cadence: 'weekly', twoWay: true, checked: 123, state: 'unchanged', held: 2 },
    ])
    expect(await viewer.query(api.users.syncStatus)).toEqual(result)
    for (const client of [other, foreign, t]) expect(await client.query(api.users.syncStatus)).toEqual([])
    const replacement = await t.run(async (ctx) => {
      const row = (await ctx.db.get(pair))!
      const { _id, _creationTime, ...data } = row
      return ctx.db.insert('playlistPairs', { ...data, phase: 'reconnect', due: Number.MAX_SAFE_INTEGER })
    })
    const relink = { ...args, pair: replacement }
    await expect(t.mutation(internal.users.linkPersonalSyncs, relink)).rejects.toThrow('Different syncs')
    await t.run((ctx) => ctx.db.delete(pair))
    expect(await viewer.query(api.users.syncStatus)).toEqual([result[0]])
    expect((await t.mutation(internal.users.linkPersonalSyncs, relink))[1]).toMatchObject({
      cadence: 'paused',
      state: 'reconnect',
    })
    await t.mutation(internal.pairs.control, { id: replacement, command: 'daily' })
    expect((await viewer.query(api.users.syncStatus))[1]?.cadence).toBe('daily')
    await t.run(async (ctx) => {
      await ctx.db.patch(replacement, { phase: 'pending', due: Number.MAX_SAFE_INTEGER, until: 123 })
      const daily = await ctx.db.query('dailySync').unique()
      await ctx.db.patch(daily!._id, {
        checkedAt: 123,
        recentRuns: [{ at: 123, mode: 'daily', requests: [], incidents: [], outcome: 'unchanged' }],
      })
    })
    const [renewed, expired] = await viewer.query(api.users.syncStatus)
    expect(renewed?.checked).toBe(123)
    expect(expired).toMatchObject({ cadence: 'paused', state: 'pending', checkingUntil: 123 })
    for (const phase of ['unchanged', 'pending', 'changed']) {
      await t.run((ctx) => ctx.db.patch(replacement, { cadence: 'manual', phase, until: 0 }))
      expect((await viewer.query(api.users.syncStatus))[1]?.cadence).toBe(
        phase === 'unchanged' ? 'manual' : 'paused',
      )
    }
  } finally {
    vi.unstubAllEnvs()
  }
})
