import { code, identity, isCompilation, words } from './matcher'
import { differentMix, reviewableRecording } from './duplicateReview'
import type { AppleInventory, AppleSlot, Playlist } from './readers'
import type { RecoveryProposal } from './playlistRecovery'
import type { Track } from './types'

export type BatchView = {
  ticket: string
  phase: 'preview' | 'preparing' | 'paused' | 'ready' | 'checking' | 'partial' | 'done' | 'blocked'
  expires: number
  items: { artist: string; title: string; from: string; to: string; positions: number; saved: boolean }[]
  playlistCount: number
  additions: number
  remaining: number
  reason: string
  name: string
}
type Pair = { source: Track; target: Track }
type Affected = { id: string; name: string; digest: string; slots: { index: number; key: string }[] }
export type Batch = {
  name: string
  items: Pair[]
  affected: Affected[]
  shared?: string[]
  marker?: string
  bin?: string
  pending?: string
  staged?: boolean
}
export type Inventory = AppleInventory & { names: Playlist[] }
export class UnsafeBatch extends Error {}
export function requireSafe(
  ok: unknown,
  message = 'Your music changed. Keep the originals and scan again.',
): asserts ok {
  if (!ok) throw new UnsafeBatch(message)
}

const songId = (s: Track) => /^\d+$/.test(s.id)
function confirmed(t: Track) {
  return (
    songId(t) &&
    !!code(t) &&
    t.available &&
    typeof t.explicit === 'boolean' &&
    !!words(t.album) &&
    !!words(t.artist) &&
    !!words(t.title) &&
    !!t.seconds
  )
}
export function compatible(a: Track, b: Track) {
  return (
    confirmed(a) &&
    confirmed(b) &&
    a.explicit === b.explicit &&
    code(a) === code(b) &&
    !differentMix([a, b]) &&
    reviewableRecording(a, b)
  )
}
export function confirmsEdition(t: Track, current: Track | undefined) {
  return !!current && current.id === t.id && compatible(t, current) && words(t.album) === words(current.album)
}
function hit(t: Track, s: AppleSlot) {
  return t.id === s.id || (!!t.libraryId && t.libraryId === s.ref)
}
export function sameItem(t: Track, s: AppleSlot) {
  return (
    t.id === s.id &&
    (!t.libraryId || t.libraryId === s.ref) &&
    !!s.track?.available &&
    identity(t) === identity(s.track)
  )
}
export function coverage(inv: Inventory) {
  if (!inv.rows.has('') || new Set(inv.names.map((n) => n.id)).size !== inv.names.length) return false
  for (const n of inv.names) {
    const slots = inv.rows.get(n.id)
    if (!slots || (n.count !== undefined && n.count !== slots.length)) return false
  }
  // Unavailable or untitled entries still have usable library IDs. An unidentified slot could hide a match.
  for (const slots of inv.rows.values()) if (slots.some((s) => !s.id && !s.ref)) return false
  return true
}
const keyOf = (s: AppleSlot) => JSON.stringify([s.ref, s.id])
async function digest(keys: string[]) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(keys)))
  return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('')
}
export async function proposeBatch(inv: Inventory, proposals: RecoveryProposal[], name: string) {
  if (!coverage(inv)) return null
  const saved = inv.rows.get('')!
  const batch: Batch = { items: [], affected: [], name }
  const used = new Set<string>()
  const sources = new Map<string, number>()
  for (const { source } of proposals) sources.set(source.id, (sources.get(source.id) ?? 0) + 1)
  const affected = new Map<string, Affected>()
  const candidates = proposals
    .filter((p) => p.kind !== 'suggested')
    .sort(
      (a, b) =>
        Number(isCompilation(b.source)) - Number(isCompilation(a.source)) ||
        a.source.id.localeCompare(b.source.id),
    )
  for (const { source, target } of candidates) {
    if (batch.items.length === 25) break
    if (
      !source.libraryId ||
      !compatible(source, target) ||
      isCompilation(target) ||
      sources.get(source.id) !== 1 ||
      sources.has(target.id) ||
      used.has(code(source)) ||
      (target.library && !target.libraryId)
    )
      continue
    const from = saved.filter((s) => hit(source, s))
    const to = saved.filter((s) => hit(target, s))
    if (
      from.length !== 1 ||
      !sameItem(source, from[0]!) ||
      to.length !== (target.library ? 1 : 0) ||
      to.some((s) => !sameItem(target, s))
    )
      continue
    const places: { id: string; name: string; index: number }[] = []
    let unsafe = false
    for (const list of inv.names) {
      const slots = inv.rows.get(list.id)!
      const index = slots.findIndex((s) => hit(source, s))
      if (index < 0) continue
      if (
        !inv.writable.has(list.id) ||
        !/^p\.[a-zA-Z0-9_-]+$/.test(list.id) ||
        /^delete these\b/i.test(list.name.trim()) ||
        !sameItem(source, slots[index]!) ||
        slots.some((s, i) => hit(target, s) || (i !== index && hit(source, s)))
      ) {
        unsafe = true
        break
      }
      places.push({ id: list.id, name: list.name, index })
    }
    if (unsafe || new Set([...affected.keys(), ...places.map((p) => p.id)]).size > 25) continue
    for (const { id, name, index } of places) {
      const entry = affected.get(id) ?? {
        id,
        name,
        digest: await digest(inv.rows.get(id)!.map(keyOf)),
        slots: [],
      }
      entry.slots.push({ index, key: source.id })
      affected.set(id, entry)
    }
    used.add(code(source))
    batch.items.push({ source, target })
  }
  batch.affected = [...affected.values()]
  batch.shared = inv.names.flatMap((n) => (affected.has(n.id) && n.sharedId ? [n.sharedId] : []))
  return batch.items.length ? batch : null
}
export function preview(batch: Batch, ticket: string): BatchView {
  const items = batch.items.map(({ source, target }) => ({
    artist: source.artist,
    title: source.title,
    from: source.album,
    to: target.album,
    saved: target.library,
    positions: batch.affected.filter((l) => l.slots.some((s) => s.key === source.id)).length,
  }))
  return {
    ticket,
    items,
    name: batch.name,
    playlistCount: batch.affected.length,
    additions: items.reduce((n, t) => n + t.positions, 0),
    phase: 'preview',
    remaining: items.length,
    expires: Date.now() + 3600000,
    reason: '',
  }
}

export function checkLibrary(batch: Batch, saved: AppleSlot[], after: boolean) {
  const remaining = new Set<string>()
  const missing: string[] = []
  for (const { source, target } of batch.items) {
    const from = saved.filter((s) => hit(source, s))
    const to = saved.filter((s) => hit(target, s))
    requireSafe(from.length <= 1 && to.length <= 1)
    if (from.length) {
      requireSafe(sameItem(source, from[0]!))
      remaining.add(source.id)
    } else requireSafe(after, 'An original disappeared. Recheck the library before proceeding.')
    if (to.length)
      requireSafe(
        sameItem(target, to[0]!) && to[0]!.ref && to[0]!.ref !== source.libraryId,
        'A replacement changed. Keep the originals.',
      )
    else {
      requireSafe(!target.library && !after, 'A preferred copy is missing. Keep your originals.')
      missing.push(target.id)
    }
  }
  return { remaining, missing }
}

export function checkLocations(batch: Batch, inv: Inventory, remaining: Set<string>) {
  requireSafe(coverage(inv), 'Apple returned incomplete playlist coverage. Keep the originals.')
  for (const list of inv.names) {
    if (list.id === batch.bin) continue
    const planned = batch.affected.find((p) => p.id === list.id)
    for (const { source } of batch.items) {
      const hits = inv.rows.get(list.id)!.filter((s) => hit(source, s))
      const expected = remaining.has(source.id) && planned?.slots.some((s) => s.key === source.id)
      requireSafe(
        hits.length === (expected ? 1 : 0) && hits.every((s) => sameItem(source, s)),
        'Playlist membership changed. Keep the originals and check your playlists.',
      )
    }
  }
  for (const list of batch.affected)
    requireSafe(
      inv.names.some((n) => n.id === list.id && n.name === list.name) && inv.writable.has(list.id),
      'An affected playlist is missing or no longer private and editable.',
    )
}

// Reconstruct the original sequence from survivors, excluding only the exact append this plan requested.
export async function checkList(batch: Batch, list: Affected, rows: AppleSlot[], remaining: Set<string>) {
  const entries = [...list.slots]
    .sort((a, b) => a.index - b.index)
    .map(({ index, key }) => ({
      index,
      ...batch.items.find((i) => i.source.id === key)!,
    }))
  const removed = entries.filter((e) => !remaining.has(e.source.id))
  const added = entries.every(({ target }, i) => {
    const slot = rows[rows.length - entries.length + i]
    return slot && sameItem(target, slot)
  })
  const original = added ? rows.slice(0, -entries.length) : rows
  const keys = original.map(keyOf)
  for (const { index, source } of removed)
    keys.splice(index, 0, keyOf({ id: source.id, ref: source.libraryId! }))
  requireSafe((await digest(keys)) === list.digest, 'Playlist order or contents changed. Keep the originals.')
  return added ? [] : entries.map((e) => e.target.id)
}

export function checkBin(batch: Batch, rows: AppleSlot[], remaining: Set<string>) {
  const expected = batch.items.filter((i) => remaining.has(i.source.id))
  requireSafe(
    rows.length === expected.length &&
      expected.every(({ source }) => rows.filter((s) => sameItem(source, s)).length === 1),
    'The cleanup playlist no longer matches the verified originals. Do not delete anything.',
  )
}
