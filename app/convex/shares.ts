import { v, ConvexError } from 'convex/values'
import { internalMutation, mutation, query, type MutationCtx } from './_generated/server'
import { internal } from './_generated/api'
import { mode } from './schema'
import type { Id } from './_generated/dataModel'

const lifetime = 30 * 86_400_000
const writeArgs = { id: v.id('shares'), editKey: v.string() }
const summary = { revision: v.number(), expiresAt: v.number() }

function checkSize(ciphertext: ArrayBuffer) {
  if (ciphertext.byteLength < 29 || ciphertext.byteLength > 192 * 1024)
    throw new ConvexError('Playlist is too large. Try fewer tracks.')
}

async function digest(secret: string) {
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new ConvexError('Invalid editing key.')
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function editable(ctx: MutationCtx, id: Id<'shares'>, editKey: string) {
  const share = await ctx.db.get('shares', id)
  if (!share || share.expiresAt <= Date.now() || share.editDigest !== (await digest(editKey)))
    throw new ConvexError('This link is unavailable for editing.')
  return share
}

// Bound anonymous publication volume during the small public preview.
async function reserve(ctx: MutationCtx) {
  const bucket = Math.floor(Date.now() / 3_600_000)
  const found = await ctx.db
    .query('publishLimit')
    .withIndex('by_bucket', (q) => q.eq('bucket', bucket))
    .unique()
  if (!found) {
    const id = await ctx.db.insert('publishLimit', { bucket, count: 1 })
    await ctx.scheduler.runAfter(7_200_000, internal.shares.cleanBucket, { id })
  } else {
    if (found.count >= 100) throw new ConvexError('The preview is at capacity. Try again next hour.')
    await ctx.db.patch('publishLimit', found._id, { count: found.count + 1 })
  }
}

export const publish = mutation({
  args: { mode, editKey: v.string(), ciphertext: v.bytes() },
  returns: v.object({ id: v.id('shares'), ...summary }),
  handler: async (ctx, { mode, editKey, ciphertext }) => {
    checkSize(ciphertext)
    const editDigest = await digest(editKey)
    await reserve(ctx)
    const now = Date.now()
    const expiresAt = now + lifetime
    const id = await ctx.db.insert('shares', {
      mode,
      ciphertext,
      editDigest,
      revision: 1,
      updatedAt: now,
      expiresAt,
    })
    await ctx.scheduler.runAt(expiresAt, internal.shares.expire, { id })
    return { id, revision: 1, expiresAt }
  },
})

export const read = query({
  args: { id: v.id('shares') },
  returns: v.union(
    v.null(),
    v.object({ ...summary, updatedAt: v.number(), mode, ciphertext: v.bytes() }),
  ),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get('shares', id)
    if (!row || row.expiresAt <= Date.now()) return null
    const { ciphertext, mode, updatedAt, revision, expiresAt } = row
    return { ciphertext, mode, updatedAt, revision, expiresAt }
  },
})

export const revise = mutation({
  args: { ...writeArgs, revision: v.number(), ciphertext: v.bytes() },
  returns: v.object(summary),
  handler: async (ctx, { id, editKey, revision, ciphertext }) => {
    checkSize(ciphertext)
    const share = await editable(ctx, id, editKey)
    if (share.mode !== 'sync') throw new ConvexError('Snapshot links cannot change.')
    if (share.revision !== revision)
      throw new ConvexError('This playlist changed. Reload before updating it.')
    await reserve(ctx)
    await ctx.db.patch('shares', id, { ciphertext, revision: revision + 1, updatedAt: Date.now() })
    return { revision: revision + 1, expiresAt: share.expiresAt }
  },
})

export const revoke = mutation({
  args: writeArgs,
  returns: v.null(),
  handler: async (ctx, { id, editKey }) => {
    await editable(ctx, id, editKey)
    await ctx.db.delete('shares', id)
    return null
  },
})

export const expire = internalMutation({
  args: { id: v.id('shares') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const share = await ctx.db.get('shares', id)
    if (share && share.expiresAt <= Date.now()) await ctx.db.delete('shares', id)
    return null
  },
})

export const cleanBucket = internalMutation({
  args: { id: v.id('publishLimit') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    await ctx.db.delete('publishLimit', id)
    return null
  },
})
