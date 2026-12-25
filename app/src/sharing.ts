import * as z from 'zod/mini'
import { parseTracks, type Batch } from '../engine'
import type { Id } from '../convex/_generated/dataModel'

export type Mode = 'snapshot' | 'sync'
export type LinkRef = { id: Id<'shares'>; key: string }
export type SavedLink = LinkRef & {
  name: string
  mode: Mode
  revision: number
  expiresAt: number
  editKey?: string
}

const text = (max: number, min = 0) => z.string().check(z.minLength(min), z.maxLength(max))
const track = z.strictObject({
  title: text(350, 1),
  artist: text(350, 1),
  album: text(350),
  time: text(16),
  seconds: z.nullable(z.number().check(z.minimum(0), z.maximum(86400))),
  isrc: text(24),
  explicit: z.nullable(z.boolean()),
  version: text(350),
  compilation: z.boolean(),
})
const payload = z.strictObject({
  v: z.literal(1),
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(90)),
  kind: z.enum(['playlist', 'set']),
  tracks: z.array(track).check(z.minLength(1), z.maxLength(1000)),
})
export type SharedPlaylist = z.infer<typeof payload>

export function shareData(batch: Batch, omitted: Set<number> = new Set()): SharedPlaylist {
  return payload.parse({
    v: 1,
    name: batch.name,
    kind: batch.scope[1] === 'DJ set' ? 'set' : 'playlist',
    tracks: batch.source.flatMap(
      ({ title, artist, album, isrc, time, seconds, explicit, version, compilation }, index) =>
        omitted.has(index)
          ? []
          : [{ title, artist, album, isrc, time, seconds, explicit, version, compilation }],
    ),
  })
}

export function fromShare(data: SharedPlaylist, id: string): Batch {
  return {
    name: data.name,
    scope: ['received/' + id, data.kind === 'set' ? 'DJ set' : 'Shared playlist', 'Apple Music', 'US'],
    source: parseTracks(JSON.stringify(data.tracks)).map((track) => ({
      ...track,
      id: 'shared/' + (track.isrc || track.artist + ' / ' + track.title),
    })),
    destination: [],
  }
}

export function newKey() {
  return [...crypto.getRandomValues(new Uint8Array(32))]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('')
}

function aes(key: string) {
  if (!/^[0-9a-f]{64}$/.test(key)) throw Error('Incomplete link')
  const bytes = Uint8Array.from(key.match(/../g)!, (s) => Number.parseInt(s, 16))
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function seal(playlist: SharedPlaylist, key: string): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plain = new TextEncoder().encode(JSON.stringify(payload.parse(playlist)))
  if (plain.byteLength + 28 > 192 * 1024) throw Error('Playlist is too large. Share a smaller set.')
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(key), plain)
  const bytes = new Uint8Array(iv.length + encrypted.byteLength)
  bytes.set(iv)
  bytes.set(new Uint8Array(encrypted), iv.length)
  return bytes.buffer
}

export async function unseal(ciphertext: ArrayBuffer, key: string): Promise<SharedPlaylist> {
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: ciphertext.slice(0, 12) },
    await aes(key),
    ciphertext.slice(12),
  )
  return payload.parse(JSON.parse(new TextDecoder().decode(decrypted)))
}

export function hashOf({ id, key }: LinkRef) {
  return '#listen=' + id + '.' + key
}
export function readHash(hash: string): LinkRef | null {
  const match = /^#listen=([a-z0-9]{15,60})\.([a-f0-9]{64})$/.exec(hash)
  return match ? { id: match[1] as Id<'shares'>, key: match[2]! } : null
}

export function shareUrl(link: LinkRef) {
  return location.origin + location.pathname + hashOf(link)
}

export function summarizeChange(previous: Batch['source'], next: Batch['source']) {
  const counts = new Map<string, number>()
  const key = (t: Batch['source'][number]) =>
    JSON.stringify([t.artist, t.title, t.album, t.isrc, t.version, t.explicit])
  for (const t of previous) counts.set(key(t), (counts.get(key(t)) ?? 0) + 1)
  let added = 0
  for (const t of next) {
    const left = counts.get(key(t)) ?? 0
    if (!left) added++
    else counts.set(key(t), left - 1)
  }
  const removed = previous.length - next.length + added
  return added || removed
    ? added + ' added, ' + removed + ' removed.'
    : 'Track order or details changed.'
}
