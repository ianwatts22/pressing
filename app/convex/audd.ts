'use node'
import { v } from 'convex/values'
import { internalAction } from './_generated/server'
import { internal } from './_generated/api'
import { z } from 'zod'

const credit = z.object({
  artist: z.string().trim().min(1).max(512),
  title: z.string().trim().min(1).max(512),
})
const reply = z.object({ status: z.literal('success'), result: credit.nullable() })
const hit = v.object({ artist: v.string(), title: v.string() })
const issue = v.union(
  v.literal('limited'),
  v.literal('unavailable'),
  v.literal('credentials'),
  v.literal('rejected'),
)
type Failure = typeof issue.type
type Result =
  { status: 'checked'; match: z.infer<typeof credit> | null; cached: boolean } | { status: Failure }

// Only accept the canonical mono, 16 kHz, ten-second WAV made by scan.mjs.
function decode(encoded: string) {
  const size = 320044
  if (encoded.length !== Math.ceil(size / 3) * 4) throw Error('Invalid clip size')
  const bytes = Buffer.from(encoded, 'base64')
  const header = '5249464624e2040057415645666d74201000000001000100803e0000007d0000020010006461746100e20400'
  if (bytes.length !== size || bytes.subarray(0, 44).toString('hex') !== header)
    throw Error('Invalid clip format')
  return bytes
}

async function recognize(token: string, bytes: Buffer<ArrayBufferLike>) {
  const form = new FormData()
  form.set('api_token', token)
  form.set('file', new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }), 'clip.wav')
  const res = await fetch('https://api.audd.io/', {
    method: 'POST',
    body: form,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  if (res.status === 429) return 'limited'
  if (res.status === 401 || res.status === 403) return 'credentials'
  if (!res.ok) return 'unavailable'
  const parsed = reply.safeParse(await res.json())
  if (!parsed.success) return 'rejected'
  return parsed.data.result
}

export const identify = internalAction({
  args: {
    videoId: v.string(),
    revision: v.string(),
    start: v.number(),
    offset: v.number(),
    control: v.boolean(),
    wav: v.string(),
  },
  returns: v.union(
    v.object({ status: v.literal('checked'), match: v.union(hit, v.null()), cached: v.boolean() }),
    v.object({ status: issue }),
  ),
  handler: async (ctx, { wav, ...cue }): Promise<Result> => {
    const token = process.env.AUDD_API_TOKEN
    if (!token) throw Error('AudD is not configured')
    const bytes = decode(wav)
    const slot = await ctx.runMutation(internal.djData.beginAudio, cue)
    if (slot.cached) return { status: 'checked', match: slot.match, cached: true }
    // Transport failures may still be billable. No automatic retry or raw provider error logging.
    const result = await recognize(token, bytes).catch(() => 'unavailable' as const)
    await ctx.runMutation(internal.djData.finishAudio, { ...cue, until: slot.until, result })
    return typeof result === 'string'
      ? { status: result }
      : { status: 'checked', match: result, cached: false }
  },
})
