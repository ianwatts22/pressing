import { it, expect, vi, afterEach } from 'vitest'
import { convexTest } from 'convex-test'
import schema from '../convex/schema'
import { internal } from '../convex/_generated/api'
const modules = import.meta.glob('../convex/**/*.ts')
const key = 'a'.repeat(64)
const choice = 'b'.repeat(64)
const later = 'c'.repeat(64)
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})
it('stores only a private decision with stale-write protection, lookup and forget', async () => {
  vi.useFakeTimers()
  const t = convexTest(schema, modules)
  const prefs = internal.preferences
  expect((await t.query(prefs.lookup, { key })).choice).toBeNull()
  await expect(t.mutation(prefs.update, { key, choice: 'track-name', expected: null })).rejects.toThrow()
  expect(await t.mutation(prefs.update, { key, choice, expected: null })).toBe(true)
  expect((await t.query(prefs.lookup, { key })).choice).toBe(choice)
  expect((await t.query(prefs.lookup, { key: later })).choice).toBeNull()
  expect(await t.mutation(prefs.update, { key, choice: later, expected: null })).toBe(false)
  expect(await t.mutation(prefs.update, { key, choice: later, expected: choice })).toBe(true)
  expect((await t.query(prefs.lookup, { key })).choice).toBe(later)
  expect(await t.mutation(prefs.update, { key, choice: null, expected: later })).toBe(true)
  expect((await t.query(prefs.lookup, { key })).choice).toBeNull()
})
it('expires old choices without allowing scheduled deletion to remove replacements', async () => {
  vi.useFakeTimers()
  const t = convexTest(schema, modules)
  const prefs = internal.preferences
  const day = 86400000
  await t.mutation(prefs.update, { key, choice, expected: null })
  const old = await t.run((ctx) => ctx.db.query('releasePreferences').first())
  vi.setSystemTime(Date.now() + 10 * day)
  await t.mutation(prefs.update, { key, choice: later, expected: choice })
  const current = await t.run((ctx) => ctx.db.query('releasePreferences').first())
  vi.setSystemTime(Date.now() + 81 * day)
  await t.mutation(prefs.expire, { id: old!._id })
  await t.mutation(prefs.expire, { id: current!._id })
  expect((await t.query(prefs.lookup, { key })).choice).toBe(later)
  vi.setSystemTime(Date.now() + 10 * day)
  await t.mutation(prefs.expire, { id: current!._id })
  expect((await t.query(prefs.lookup, { key })).choice).toBeNull()
  expect(await t.run((ctx) => ctx.db.query('releasePreferences').first())).toBeNull()
})
