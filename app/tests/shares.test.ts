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
const song = {
  title: 'Losing You',
  artist: 'Solange',
  album: 'True',
  time: '04:11',
  seconds: 251,
  isrc: 'USABC2300001',
  explicit: false,
  version: '',
  compilation: false,
}
const list = { v: 1, name: 'Friday', kind: 'playlist', tracks: [song] }
const withTrack = (change: object) => ({ ...list, tracks: [{ ...song, ...change }] })
const without = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key))
const accepts = (value: unknown) =>
  seal(value as Parameters<typeof seal>[0], newKey()).then(
    () => true,
    () => false,
  )
test('a shared playlist accepts the full range of each field', async () => {
  for (const value of [
    list,
    { ...list, kind: 'set', name: 'x'.repeat(90) },
    { ...list, name: ' ' + 'x'.repeat(90) + '\n' },
    { ...list, tracks: Array(1000).fill(song) },
    withTrack({ title: 'x', artist: 'x', album: '', time: '', isrc: '' }),
    withTrack({ title: 'x'.repeat(350), artist: 'x'.repeat(350), album: 'x'.repeat(350) }),
    withTrack({ version: 'x'.repeat(350), time: 'x'.repeat(16), isrc: 'x'.repeat(24) }),
    withTrack({ seconds: 0 }),
    withTrack({ seconds: 86400 }),
    withTrack({ seconds: 251.5 }),
    withTrack({ seconds: null, explicit: null }),
    withTrack({ explicit: true, compilation: true }),
  ])
    expect(await accepts(value), JSON.stringify(value).slice(0, 200)).toBe(true)
})
test('a shared playlist rejects unknown, missing, mistyped and oversized fields', async () => {
  const bad: unknown[] = [
    null,
    [],
    'playlist',
    { ...list, owner: 'me' },
    { ...list, v: 2 },
    { ...list, v: '1' },
    { ...list, kind: 'album' },
    { ...list, name: '' },
    { ...list, name: ' \n\t ' },
    { ...list, name: 'x'.repeat(91) },
    { ...list, name: 7 },
    { ...list, tracks: [] },
    { ...list, tracks: Array(1001).fill(song) },
    { ...list, tracks: { 0: song } },
    { ...list, tracks: [null] },
    ...Object.keys(list).map((key) => without(list, key)),
    ...Object.keys(song).map((key) => ({ ...list, tracks: [without(song, key)] })),
    ...Object.keys(song).map((key) => withTrack({ [key]: undefined })),
    ...Object.keys(song).map((key) => withTrack({ [key]: ['x'] })),
    ...['title', 'artist'].map((key) => withTrack({ [key]: '' })),
    ...['title', 'artist', 'album', 'version'].map((key) => withTrack({ [key]: 'x'.repeat(351) })),
    ...['title', 'artist', 'album', 'version', 'time', 'isrc', 'compilation'].map((key) =>
      withTrack({ [key]: null }),
    ),
    withTrack({ time: 'x'.repeat(17) }),
    withTrack({ isrc: 'x'.repeat(25) }),
    ...[-1, 86401, NaN, Infinity, '251'].map((seconds) => withTrack({ seconds })),
    withTrack({ explicit: 'yes' }),
    withTrack({ playlists: ['private'] }),
  ]
  for (const value of bad) expect(await accepts(value), JSON.stringify(value)?.slice(0, 200)).toBe(false)
})
test('opening a link trims the name and rejects a payload with unknown fields', async () => {
  const key = newKey()
  const open = async (value: unknown) => {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const raw = Uint8Array.from(key.match(/../g)!, (s) => Number.parseInt(s, 16))
    const secret = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
    const text = new TextEncoder().encode(JSON.stringify(value))
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, secret, text)
    return unseal(new Uint8Array([...iv, ...new Uint8Array(sealed)]).buffer, key)
  }
  expect(await open({ ...list, name: '  Friday ' })).toEqual(list)
  await expect(open({ ...list, owner: 'me' })).rejects.toThrow()
  await expect(open(withTrack({ playlists: ['private'] }))).rejects.toThrow()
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
