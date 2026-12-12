import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import { convexTest } from 'convex-test'
import schema from '../convex/schema'
import { api } from '../convex/_generated/api'
import {
  newKey,
  seal,
  unseal,
  shareData,
  summarizeChange,
  hashOf,
  readHash,
  fromShare,
  type Mode,
} from '../src/sharing'
import { demo } from '../engine'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})
const modules = import.meta.glob('../convex/**/*.ts')
const setup = async (mode: Mode = 'sync') => {
  const t = convexTest(schema, modules),
    editKey = newKey(),
    key = newKey()
  const data = shareData(demo())
  const ciphertext = await seal(data, key)
  const { id } = await t.mutation(api.shares.publish, { mode, editKey, ciphertext })
  return { t, id, key, data, ciphertext, editKey }
}

test('only the explicit track fields travel, no library or saved identifiers', () => {
  const batch = demo()
  batch.source[0]!.playlists = ['secret']
  batch.source[0]!.id = 'private-id'
  const shared = shareData(batch, new Set([1]))
  expect(shared.tracks).toHaveLength(11)
  expect(JSON.stringify(shared)).not.toMatch(
    /private-id|secret|library|Spotify|Apple Music|Sweet Life|inPlaylist/,
  )
  expect(fromShare(shared, 'xyz').destination).toEqual([])
})
test('read link round trips the playlist without the editing credential', async () => {
  const { t, id, key, data, editKey } = await setup()
  const hash = hashOf({ id, key })
  expect(readHash(hash)).toEqual({ id, key })
  expect(readHash(hash.slice(0, -1))).toBeNull()
  expect(hash).not.toContain(editKey)
  const read = await t.query(api.shares.read, { id })
  expect(read).not.toHaveProperty('editDigest')
  expect(await unseal(read!.ciphertext, key)).toEqual(data)
  await expect(unseal(read!.ciphertext, newKey())).rejects.toThrow()
})
test('owner can revise once per revision and revoke, readers cannot', async () => {
  const { t, id, key, ciphertext, editKey } = await setup()
  const update = { id, ciphertext, revision: 1, editKey }
  await expect(t.mutation(api.shares.revise, { ...update, editKey: key })).rejects.toThrow()
  await expect(t.mutation(api.shares.revoke, { id, editKey: key })).rejects.toThrow()
  const result = await t.mutation(api.shares.revise, update)
  expect(result.revision).toBe(2)
  await expect(t.mutation(api.shares.revise, update)).rejects.toThrow()
  await t.mutation(api.shares.revoke, { id, editKey })
  expect(await t.query(api.shares.read, { id })).toBeNull()
})
test('snapshot cannot be edited and expiry holds even before garbage collection', async () => {
  const { t, id, ciphertext, editKey } = await setup('snapshot')
  await expect(t.mutation(api.shares.revise, { id, ciphertext, revision: 1, editKey })).rejects.toThrow()
  await t.run(async (ctx) => ctx.db.patch('shares', id, { expiresAt: 0 }))
  expect(await t.query(api.shares.read, { id })).toBeNull()
})
test('limit payload and reject malformed key', async () => {
  const t = convexTest(schema, modules)
  await expect(
    t.mutation(api.shares.publish, {
      mode: 'sync',
      editKey: newKey(),
      ciphertext: new ArrayBuffer(200000),
    }),
  ).rejects.toThrow()
  await expect(
    t.mutation(api.shares.publish, { mode: 'sync', editKey: 'x', ciphertext: new ArrayBuffer(94) }),
  ).rejects.toThrow()
})

test('reordering preserves a saved track identity, repeated entries count independently', () => {
  const data = shareData(demo())
  const a = fromShare(data, 'first')
  const b = fromShare({ ...data, tracks: [...data.tracks].reverse() }, 'first')
  expect(b.source.at(-1)?.id).toEqual(a.source[0]?.id)
  expect(summarizeChange(a.source, b.source)).toContain('order')
  expect(summarizeChange([...a.source, a.source[0]!], b.source)).toBe('0 added, 1 removed.')
})
