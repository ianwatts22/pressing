const encoder = new TextEncoder()
const path = '/v1/identify'

export type Candidate = {
  id: string
  title: string
  artist: string
  album: string
  isrc: string
  seconds: number | null
  score: number
}

const object = (x: unknown): x is Record<string, unknown> => x != null && typeof x === 'object'
const clean = (x: unknown) => (typeof x === 'string' ? x.trim().slice(0, 512) : '')

function candidate(row: unknown): Candidate {
  if (!object(row)) throw Error('Bad music row')
  const id = clean(row.acrid)
  const title = clean(row.title)
  const artist = Array.isArray(row.artists)
    ? row.artists
        .filter(object)
        .map((a) => clean(a.name))
        .filter(Boolean)
        .join('; ')
    : ''
  const score = row.score
  if (!id || !title || !artist || typeof score !== 'number' || !(score >= 0 && score <= 100)) {
    throw Error('Incomplete music row')
  }
  return {
    id: 'acrcloud:' + id,
    title,
    artist,
    score,
    album: object(row.album) ? clean(row.album.name) : '',
    isrc: object(row.external_ids) ? clean(row.external_ids.isrc) : '',
    seconds: typeof row.duration_ms === 'number' && row.duration_ms > 0 ? row.duration_ms / 1000 : null,
  }
}

export function parseMusic(data: unknown): Candidate[] {
  if (!object(data) || !object(data.status)) throw Error('Invalid provider response')
  if (data.status.code === 1001) return []
  if (
    data.status.code !== 0 ||
    !object(data.metadata) ||
    !Array.isArray(data.metadata.music) ||
    !data.metadata.music.length
  )
    throw Error('Recognition failed')
  return data.metadata.music
    .map(candidate)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
}

export async function bounded(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) return null
  const reader = body.getReader()
  const buffer = new Uint8Array(limit)
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return buffer.slice(0, size)
    if (value.length > limit - size) {
      await reader.cancel()
      return null
    }
    buffer.set(value, size)
    size += value.length
  }
}

export async function identify(clip: Uint8Array<ArrayBuffer>, env: Env) {
  const timestamp = String(Math.floor(Date.now() / 1000))
  // ACRCloud Identify v1 signs precisely these six lines using HMAC-SHA1.
  const message = `POST
${path}
${env.ACR_ACCESS_KEY}
audio
1
${timestamp}`
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(env.ACR_ACCESS_SECRET),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message))
  const form = new FormData()
  form.append('access_key', env.ACR_ACCESS_KEY)
  form.append('data_type', 'audio')
  form.append('signature_version', '1')
  form.append('timestamp', timestamp)
  form.append('signature', btoa(String.fromCharCode(...new Uint8Array(signature))))
  form.append('sample_bytes', String(clip.length))
  form.append('sample', new Blob([clip], { type: 'audio/wav' }), 'window.wav')
  const response = await fetch('https://' + env.ACR_HOST + path, {
    method: 'POST',
    body: form,
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw Error('Provider request failed')
  const bytes = await bounded(response.body, 512 * 1024)
  if (!bytes) throw Error('Missing or oversized provider response')
  return parseMusic(JSON.parse(new TextDecoder().decode(bytes)))
}
