import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { internal } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import schema from '../convex/schema'

const modules = import.meta.glob('../convex/**/*.ts')
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

// Limits reads per transaction to 16 MiB, as a deployment does.
function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const manager = (token: string, fields: { box?: string; appleRetryAt?: number } = {}) =>
    t.run((ctx) =>
      ctx.db.insert('users', {
        tokenIdentifier: token,
        appleRetryAt: fields.appleRetryAt,
        ...(fields.box
          ? {
              cleanup: {
                view: {
                  ticket: token,
                  phase: 'preview' as const,
                  name: 'Plan',
                  expires: 0,
                  playlistCount: 1,
                  additions: 0,
                  remaining: 0,
                  reason: '',
                  items: [],
                },
                box: fields.box,
                retryAt: 0,
                purgeAt: Date.now() + 86400000,
              },
            }
          : {}),
      }),
    )
  const pair = (n: number, manager?: Id<'users'>, parent?: Id<'playlistPairs'>) =>
    t.run((ctx) =>
      ctx.db.insert('playlistPairs', {
        apple: 'p.' + n,
        spotify: String(n).padStart(22, 'a'),
        grant: 'private',
        cadence: 'daily',
        anchor: { apple: 1, spotify: 1, digest: 'digest' },
        phase: 'verified',
        due: Date.now() - 1000,
        generation: 1,
        until: 0,
        checked: 1,
        addedApple: 0,
        addedSpotify: 0,
        held: 0,
        deferred: 0,
        manager,
        parent,
      }),
    )
  const dial = (target: string, seen: string[] = []) =>
    t.mutation(internal.daily.connect, {
      source: 'pl.dial',
      market: 'us',
      target,
      owner: 'me',
      grant: 'private',
      seen,
    })
  const get = (id: Id<'playlistPairs'>) => t.run((ctx) => ctx.db.get(id))
  return { t, manager, pair, dial, get }
}

it('starts a full day of pairs when the dial and a cleanup plan are large', async () => {
  const { t, manager, pair, dial, get } = setup()
  await dial(
    'z'.repeat(22),
    Array.from({ length: 5000 }, (_, i) => String(i).padStart(64, '0')),
  )
  const owner = await manager('a', { box: 'x'.repeat(500000) })
  const root = await pair(0, owner)
  const children = []
  for (let i = 1; i < 100; i++) children.push(await pair(i, owner, root))
  await t.mutation(internal.pairs.tick, {})
  expect(await get(root)).toMatchObject({ phase: 'checking', generation: 2, waiting: children })
  expect(await get(children[98]!)).toMatchObject({ phase: 'verified', generation: 1 })
})

it('still refuses to run a pair that writes to the dial playlist', async () => {
  const { t, pair, dial } = setup()
  await dial('1'.padStart(22, 'a'))
  await pair(1)
  await expect(t.mutation(internal.pairs.tick, {})).rejects.toThrow('Already linked')
})

it('keeps the cooldown of each account separate within one tick', async () => {
  const { t, manager, pair, get } = setup()
  const until = Date.now() + 3600000
  const limited = await manager('a', { appleRetryAt: until })
  const clear = await manager('b')
  const root = await pair(0, limited)
  const ids = [root, await pair(1, clear), await pair(2, limited, root), await pair(3)]
  await t.mutation(internal.pairs.tick, {})
  expect((await Promise.all(ids.map(get))).map((row) => [row?.phase, row?.retryAt])).toEqual([
    ['cooldown', until],
    ['checking', undefined],
    ['cooldown', until],
    ['checking', undefined],
  ])
})

it('holds queued pairs on an Apple cooldown saved by the run that releases them', async () => {
  const { t, manager, pair, get } = setup()
  const owner = await manager('a')
  const root = await pair(0, owner)
  const queued = [await pair(1, owner, root), await pair(2, owner, root)]
  await t.mutation(internal.pairs.tick, {})
  const appleRetryAt = Date.now() + 3600000
  await t.mutation(internal.pairs.finish, {
    id: root,
    generation: 2,
    phase: 'cooldown',
    addedApple: 0,
    addedSpotify: 0,
    held: 0,
    deferred: 0,
    cursor: 0,
    appleRetryAt,
    retryAt: appleRetryAt,
  })
  for (const id of queued)
    expect(await get(id)).toMatchObject({ phase: 'cooldown', generation: 1, retryAt: appleRetryAt })
})
