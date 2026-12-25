import { expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { api } from '../convex/_generated/api'
import type { Doc, Id } from '../convex/_generated/dataModel'
import schema from '../convex/schema'

const modules = import.meta.glob('../convex/**/*.ts')
const issuer = 'https://issuer.example'
const entry = (at: number) => ({
  at,
  trigger: 'scheduled' as const,
  outcome: 'verified',
  addedApple: at,
  addedSpotify: 0,
  held: 0,
  deferred: 0,
  requests: [{ provider: 'Spotify' as const, endpoint: 'search' as const, count: at }],
  incidents: [
    {
      provider: 'Spotify' as const,
      endpoint: 'search' as const,
      status: 429,
      reason: 'rate_limit' as const,
      at,
      retryAfterMs: 1000,
      delayMs: 1000,
      retry: true,
    },
  ],
})

async function setup() {
  const t = convexTest(schema, modules)
  const user = (name: string) =>
    t.run((ctx) => ctx.db.insert('users', { tokenIdentifier: issuer + '|' + name, connectedTools: true }))
  const [owner, stranger] = [await user('owner'), await user('stranger')]
  let made = 0
  const pair = (fields: Partial<Doc<'playlistPairs'>>) =>
    t.run((ctx) =>
      ctx.db.insert('playlistPairs', {
        apple: 'p.' + made++,
        spotify: 'spotify' + made,
        grant: 'private',
        cadence: 'daily',
        anchor: { apple: 1, spotify: 1, digest: 'private' },
        phase: 'verified',
        due: 0,
        generation: 1,
        until: 0,
        checked: 1,
        addedApple: 0,
        addedSpotify: 0,
        held: 0,
        deferred: 0,
        history: [entry(made + 20), entry(made + 10), entry(made)],
        ...fields,
      }),
    )
  const root = await pair({ manager: owner })
  const child = await pair({ manager: owner, parent: root })
  const link = (id: Id<'users'>) =>
    t.run((ctx) => ctx.db.patch(id, { syncs: { pair: root, pairName: 'Main' } }))
  await link(owner)
  const as = (subject: string) => t.withIdentity({ issuer, subject, tokenIdentifier: issuer + '|' + subject })
  return { t, owner, stranger, pair, root, child, link, as }
}

it('lists the latest result of each pair and loads its history separately', async () => {
  const { as, root, pair, owner } = await setup()
  const fresh = await pair({ manager: owner, parent: root, history: undefined })
  const viewer = as('owner')
  const full = await viewer.query(api.users.syncStatus, {})
  const list = await viewer.query(api.users.syncList, {})
  expect(list).toEqual(
    full.map(({ history, ...row }) => {
      if (!history) return row
      const { requests, incidents, ...latest } = history[0]!
      return { ...row, latest, recorded: 3 }
    }),
  )
  expect(list.map((row) => row.recorded)).toEqual([3, 3, undefined])
  expect(JSON.stringify(list)).not.toMatch(/requests|incidents|private/)
  for (const row of full)
    expect(await viewer.query(api.users.syncHistory, { id: row.pairId! })).toEqual(row.history ?? [])
  expect(await viewer.query(api.users.syncHistory, { id: fresh })).toEqual([])
})

it('returns history only where syncStatus shows it to the same account', async () => {
  const { t, as, owner, stranger, pair, root, child, link } = await setup()
  const ids = [
    root,
    child,
    await pair({ manager: stranger, parent: root }),
    await pair({ parent: root }),
    await pair({ manager: owner }),
    await pair({ manager: stranger }),
    await pair({ manager: owner, parent: child }),
  ]
  const clients = { owner: as('owner'), stranger: as('stranger'), nobody: as('nobody'), signedOut: t }
  // How many histories each account can open.
  async function visible() {
    const seen: Record<string, number> = {}
    for (const [name, client] of Object.entries(clients)) {
      const rows = await client.query(api.users.syncStatus, {})
      seen[name] = 0
      for (const id of ids) {
        const allowed = rows.find((row) => row.pairId === id)?.history ?? []
        expect(await client.query(api.users.syncHistory, { id })).toEqual(allowed)
        if (allowed.length) seen[name]++
      }
    }
    return seen
  }
  const none = { owner: 0, stranger: 0, nobody: 0, signedOut: 0 }
  expect(await visible()).toEqual({ ...none, owner: 2 })
  // A status link to someone else's pair never opens its history.
  await link(stranger)
  expect(await visible()).toEqual({ ...none, owner: 2 })
  await t.run((ctx) => ctx.db.patch(owner, { connectedTools: undefined }))
  expect(await visible()).toEqual(none)
  await t.run((ctx) => ctx.db.patch(owner, { connectedTools: true }))
  await t.run((ctx) => ctx.db.patch(root, { manager: undefined }))
  expect(await visible()).toEqual(none)
  await t.run((ctx) => ctx.db.patch(root, { manager: stranger }))
  expect(await visible()).toEqual({ ...none, stranger: 2 })
  await t.run((ctx) => ctx.db.patch(root, { manager: owner, parent: ids[4] }))
  expect(await visible()).toEqual({ ...none, owner: 2 })
  await t.run((ctx) => ctx.db.delete(child))
  expect(await visible()).toEqual({ ...none, owner: 1 })
  await t.run((ctx) => ctx.db.patch(owner, { syncs: undefined }))
  expect(await visible()).toEqual(none)
})
