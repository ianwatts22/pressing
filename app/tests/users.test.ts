import { it, expect } from 'vitest'
import { convexTest } from 'convex-test'
import schema from '../convex/schema'
import { api } from '../convex/_generated/api'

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
