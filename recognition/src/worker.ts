import { bounded, identify } from './provider.ts'

const encoder = new TextEncoder()
const digest = (data: Uint8Array<ArrayBuffer>) => crypto.subtle.digest('SHA-256', data)
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const fail = (error: string, status: number) => json({ error }, status)
const clipLength = 44 + 16000 * 2 * 10

// Use one canonical WAV layout so tags, paths, and other media never leave the device.
function validWav(clip: Uint8Array) {
  if (clip.length !== clipLength) return false
  const header = new DataView(clip.buffer, clip.byteOffset, 44)
  const u32 = (offset: number) => header.getUint32(offset, true)
  const u16 = (offset: number) => header.getUint16(offset, true)
  const tag = (offset: number) => new TextDecoder().decode(clip.subarray(offset, offset + 4))
  return (
    tag(0) === 'RIFF' &&
    u32(4) === clipLength - 8 &&
    tag(8) === 'WAVE' &&
    tag(12) === 'fmt ' &&
    u32(16) === 16 &&
    u16(20) === 1 &&
    u16(22) === 1 &&
    u32(24) === 16000 &&
    u32(28) === 32000 &&
    u16(32) === 2 &&
    u16(34) === 16 &&
    tag(36) === 'data' &&
    u32(40) === clipLength - 44
  )
}

async function handle(request: Request, env: Env): Promise<Response> {
  if (new URL(request.url).pathname !== '/identify') return fail('unknown_endpoint', 404)
  if (request.method !== 'POST') return fail('post_required', 405)
  if (
    !env.PRESSING_SCAN_TOKEN ||
    !env.ACR_ACCESS_KEY ||
    !env.ACR_ACCESS_SECRET ||
    !/^identify-[a-z0-9-]+\.acrcloud\.com$/.test(env.ACR_HOST)
  )
    return fail('worker_not_configured', 503)
  const [provided, expected] = await Promise.all([
    digest(encoder.encode(request.headers.get('authorization') ?? '')),
    digest(encoder.encode('Bearer ' + env.PRESSING_SCAN_TOKEN)),
  ])
  if (!crypto.subtle.timingSafeEqual(provided, expected)) return fail('unauthorized', 401)
  if (request.headers.get('content-type') !== 'audio/wav') return fail('wav_required', 415)
  const clip = await bounded(request.body, clipLength)
  if (!clip || !validWav(clip)) return fail('invalid_window', 400)

  const hash = new Uint8Array(await digest(clip))
  const key = 'v1/' + Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') + '.json'
  const previous = await env.RESULTS.get(key)
  if (previous) {
    const age = Date.now() - previous.uploaded.getTime()
    const pending = previous.customMetadata?.state === 'pending'
    if (pending && age < 60000) return fail('window_in_progress', 409)
    if (!pending && age < 86400000) return json({ cached: true, candidates: await previous.json() })
  }

  // Reserve the clip before a billable request. A failed reservation can be reclaimed after one minute.
  const claim = await env.RESULTS.put(key, crypto.randomUUID(), {
    onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: '*' },
    customMetadata: { state: 'pending' },
  })
  if (!claim) return fail('window_in_progress', 409)
  let candidates
  try {
    candidates = await identify(clip, env)
  } catch {
    return fail('recognition_failed', 502)
  }
  const saved = await env.RESULTS.put(key, JSON.stringify(candidates), {
    onlyIf: { etagMatches: claim.etag },
    customMetadata: { state: 'complete' },
  })
  if (!saved) return fail('cache_write_conflict', 409)
  return json({ cached: false, candidates })
}

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await handle(request, env)
    } catch {
      return fail('worker_unavailable', 503)
    }
  },
} satisfies ExportedHandler<Env>
