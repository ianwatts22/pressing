import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

export const mode = v.union(v.literal('snapshot'), v.literal('sync'))

export default defineSchema({
  shares: defineTable({
    mode,
    editDigest: v.string(),
    ciphertext: v.bytes(),
    revision: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
  }),
  publishLimit: defineTable({ bucket: v.number(), count: v.number() }).index('by_bucket', ['bucket']),
})
