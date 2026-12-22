import { previewLimit } from './cleanupLimits'
import { albumFamily, editionName, confirmedShortRelease } from './editions'
import { code, identity, isCompilation, words } from './matcher'
import { differentMix, reviewableRecording, reviewAdvice } from './duplicateReview'
import type { AppleInventory, AppleSlot, Playlist } from './readers'
import type { RecoveryProposal } from './playlistRecovery'
import type { Track } from './types'

export type BatchView = {
  kept?: number[]
  coverageBreakdown?: GroupReport
  ticket: string
  phase: 'preview' | 'preparing' | 'paused' | 'ready' | 'checking' | 'partial' | 'done' | 'blocked'
  expires: number
  items: {
    artist: string
    title: string
    from: string
    to: string
    positions: number
    unrated?: boolean
    saved: boolean
    fromArt?: string
    toArt?: string
    reason?: string
    lists?: string[]
    overlaps?: string[]
  }[]
  playlistCount: number
  additions: number
  remaining: number
  reason: string
  name: string
}
type Pair = { unrated?: boolean; source: Track; target: Track; fromArt?: string; toArt?: string }
type Affected = {
  id: string
  name: string
  sharedId?: string
  digest: string
  slots: { index: number; key: string; existing?: number }[]
}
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
// Missing ratings are never converted to clean. Only offer a separately selected pair
// when both editions already exist in the library and all four records agree.
const exactText = (str: string) => str.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ')
function unratedMatch(a: Track, b: Track) {
  return (
    [a, b].every(
      (t) =>
        t.explicit === null &&
        songId(t) &&
        !!words(t.title) &&
        !!words(t.artist) &&
        !!words(t.album) &&
        !!t.releaseSlot,
    ) &&
    a.seconds === b.seconds &&
    exactText(a.title) === exactText(b.title) &&
    exactText(a.artist) === exactText(b.artist) &&
    exactText(a.version) === exactText(b.version) &&
    !differentMix([a, b]) &&
    reviewableRecording(a, b)
  )
}
export function optionalCopy(source: Track, target: Track) {
  return (
    source.library &&
    target.library &&
    !!source.libraryId &&
    !!target.libraryId &&
    source.libraryId !== target.libraryId &&
    unratedEdition(source, target)
  )
}
export function unratedEdition(source: Track, target: Track) {
  return (
    unratedMatch(source, target) &&
    reviewAdvice(target, [source]).choice === 'prefer' &&
    (isCompilation(source) ||
      (confirmedShortRelease(source) && ['Album', 'Deluxe'].includes(editionName(target))) ||
      (editionName(source) === 'Album' &&
        editionName(target) === 'Deluxe' &&
        albumFamily(source.album) === albumFamily(target.album)))
  )
}
function sameAlbum(a: Track, b: Track) {
  if (words(a.album) === words(b.album)) return true
  // Apple sometimes omits the format suffix on the library copy of a single.
  const base = (s: string) => words(s.replace(/\s+[-–—]\s+single$/i, ''))
  return a.isSingle === true && b.isSingle === true && !!base(a.album) && base(a.album) === base(b.album)
}
export function confirmsEdition(t: Track, current: Track | undefined, unrated = false) {
  if (!current || current.id !== t.id || !sameAlbum(t, current)) return false
  if (!unrated) return compatible(t, current)
  return (
    unratedMatch(t, current) &&
    t.releaseSlot === current.releaseSlot &&
    isCompilation(t) === isCompilation(current) &&
    words(t.albumArtist) === words(current.albumArtist)
  )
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
export type GroupReport = {
  groups: number
  eligible: number
  planned: number
  baseline: number
  overlaps: number
  unrated?: number
  unratedLater?: number
  catalog: number
  excluded: { reason: string; count: number }[]
}
export type Inspection = {
  unratedEligible?: number
  reasons: Map<string, string>
  synced: Set<string>
  protectedCopy?: (song: string) => boolean
}
export function breakdown(inspect: Inspection, batch: Batch | null): GroupReport {
  const counts = new Map<string, number>()
  let eligible = 0
  for (const reason of inspect.reasons.values()) {
    if (reason === '') eligible++
    else counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  const unrated = batch?.items.filter((i) => i.unrated).length ?? 0
  const unratedLater = (inspect.unratedEligible ?? 0) - unrated
  const planned = batch?.items.filter((i) => !i.unrated && inspect.reasons.has(code(i.source))) ?? []
  const overlaps = planned.filter((i) =>
    batch!.affected.some((l) => l.slots.some((s) => s.key === i.source.id && s.existing !== undefined)),
  ).length
  return {
    groups: inspect.reasons.size,
    eligible,
    planned: planned.length,
    overlaps,
    baseline: planned.length - overlaps,
    ...(unrated ? { unrated } : {}),
    ...(unratedLater > 0 ? { unratedLater } : {}),
    catalog: (batch?.items.length ?? 0) - planned.length - unrated,
    excluded: [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
  }
}
type Place = { id: string; name: string; sharedId?: string; index: number; existing?: number }
function indexPositions(inv: Inventory, proposals: VerifiedPair[]) {
  const wanted = new Set<string>()
  for (const { source, target } of proposals) {
    for (const t of [source, target]) {
      wanted.add('id:' + t.id)
      if (t.libraryId) wanted.add('ref:' + t.libraryId)
    }
  }
  const lists = new Map<string, Map<string, number[]>>()
  for (const [list, rows] of inv.rows) {
    const index = new Map<string, number[]>()
    lists.set(list, index)
    rows.forEach((slot, i) => {
      for (const key of ['id:' + slot.id, 'ref:' + slot.ref]) {
        if (!wanted.has(key)) continue
        const found = index.get(key)
        if (found) found.push(i)
        else index.set(key, [i])
      }
    })
  }
  return (list: string, track: Track) => {
    const index = lists.get(list)!
    const catalog = index.get('id:' + track.id) ?? []
    const refs = track.libraryId && index.get('ref:' + track.libraryId)
    return refs ? [...new Set([...catalog, ...refs])] : catalog
  }
}
function locations(
  inv: Inventory,
  { source, target, unrated }: Pair,
  sources: Map<string, number>,
  positions: ReturnType<typeof indexPositions>,
  review?: Inspection,
): string | Place[] {
  if (!source.libraryId || (target.library && !target.libraryId)) return 'Missing Apple library ID'
  if (!(unrated ? optionalCopy(source, target) : compatible(source, target)) || isCompilation(target))
    return 'Recording or release mismatch'
  if (
    albumFamily(source.album) === albumFamily(target.album) &&
    /\b(deluxe|expanded|bonus tracks?)\b/.test(words(source.album)) &&
    !/\b(deluxe|expanded|bonus tracks?)\b/.test(words(target.album))
  )
    return 'Would replace a deluxe edition with a standard album'
  if (sources.get(source.id) !== 1 || sources.has(target.id)) return 'Conflicting replacement choices'
  const saved = inv.rows.get('')!
  const from = positions('', source).map((i) => saved[i]!)
  const to = positions('', target).map((i) => saved[i]!)
  if (
    from.length !== 1 ||
    !sameItem(source, from[0]!) ||
    to.length !== (target.library ? 1 : 0) ||
    to.some((s) => !sameItem(target, s))
  )
    return 'Saved edition could not be verified'
  const places: Place[] = []
  for (const { id, name, sharedId } of inv.names) {
    const slots = inv.rows.get(id)!
    const found = positions(id, source)
    if (!found.length) continue
    const index = found[0]!
    if (review?.synced.has(id) || (sharedId && review?.synced.has(sharedId))) return 'In an active sync'
    if (!inv.writable.has(id) || !/^p\.[a-zA-Z0-9_-]+$/.test(id))
      return name === 'Favorite Songs' ? 'In Favorite Songs' : 'Public, shared or read-only playlist'
    if (/^delete these\b/i.test(name.trim())) return 'In a previous cleanup playlist'
    if (!sameItem(source, slots[index]!)) return 'Playlist and library copies disagree'
    const present = positions(id, target)
    const existing = present[0] ?? -1
    if (found.length > 1 || present.length > 1) return 'Same edition repeated in a playlist'
    if (existing >= 0 && (!review || !target.library || !sameItem(target, slots[existing]!)))
      return 'Existing playlist copy could not be verified'
    places.push({ id, name, sharedId, index, existing: existing >= 0 ? existing : undefined })
  }
  return places
}
export type VerifiedPair = RecoveryProposal & Pick<Pair, 'fromArt' | 'toArt' | 'unrated'>
export async function proposeBatch(
  inv: Inventory,
  proposals: VerifiedPair[],
  name: string,
  review?: Inspection,
) {
  if (!coverage(inv)) {
    if (review) for (const k of review.reasons.keys()) review.reasons.set(k, 'Incomplete playlist coverage')
    return null
  }
  const batch: Batch = { items: [], affected: [], name }
  const used = new Set<string>()
  const sources = new Map<string, number>()
  for (const { source } of proposals) sources.set(source.id, (sources.get(source.id) ?? 0) + 1)
  const affected = new Map<string, Affected>()
  const positions = indexPositions(inv, proposals)
  const candidates = proposals
    .flatMap((p) => {
      if (p.kind === 'suggested') return []
      if (review?.protectedCopy?.(p.source.id)) {
        const k = code(p.source)
        if (review.reasons.get(k)) review.reasons.set(k, 'Kept by you')
        return []
      }
      const places = locations(inv, p, sources, positions, review)
      const k = code(p.source)
      if (typeof places === 'string') {
        if (review?.reasons.get(k)) review.reasons.set(k, places)
        return []
      }
      if (places.length > 25) {
        if (review?.reasons.get(k)) review.reasons.set(k, 'Affects more than 25 playlists')
        return []
      }
      if (review?.reasons.has(k)) review.reasons.set(k, '')
      return [{ p, places, overlap: places.some((l) => l.existing !== undefined) }]
    })
    .sort(
      (a, b) =>
        Number(!!a.p.unrated) - Number(!!b.p.unrated) ||
        Number(a.overlap) - Number(b.overlap) ||
        Number(isCompilation(b.p.source)) - Number(isCompilation(a.p.source)) ||
        a.p.source.id.localeCompare(b.p.source.id),
    )
  if (review)
    review.unratedEligible = new Set(candidates.filter((c) => c.p.unrated).map((c) => code(c.p.source))).size
  for (const {
    p: { source, target, fromArt, toArt, unrated },
    places,
  } of candidates) {
    if (batch.items.length === (review ? previewLimit : 25)) break
    if (used.has(code(source)) || new Set([...affected.keys(), ...places.map((p) => p.id)]).size > 25)
      continue
    for (const { id, name, sharedId, index, existing } of places) {
      const entry = affected.get(id) ?? {
        id,
        name,
        sharedId,
        digest: await digest(inv.rows.get(id)!.map(keyOf)),
        slots: [],
      }
      entry.slots.push({ index, key: source.id, existing })
      affected.set(id, entry)
    }
    used.add(code(source))
    batch.items.push({ source, target, fromArt, toArt, ...(unrated ? { unrated } : {}) })
  }
  batch.affected = [...affected.values()]
  batch.shared = batch.affected.flatMap((l) => (l.sharedId ? [l.sharedId] : []))
  if (!batch.items.length) return null
  // Reserve space for encryption, checkpoints and the user's other data, including scan history.
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
  function fits(plan: Batch) {
    const raw = bytes(plan)
    return raw <= 350000 && (raw * 4) / 3 + bytes(preview(plan, '')) <= 600000
  }
  if (fits(batch)) return batch
  // Keep the largest prefix that fits. Shortening by half could discard safe,
  // rated recommendations just because a last optional pair pushed us over.
  let lower = 0,
    upper = batch.items.length
  let result: Batch | null = null
  while (upper - lower > 1) {
    const n = Math.floor((upper + lower) / 2)
    const trial = withItems(batch, batch.items.slice(0, n))
    if (fits(trial)) {
      lower = n
      result = trial
    } else upper = n
  }
  return result
}
export function selectBatch(batch: Batch, selection?: number[]) {
  if (!selection) {
    requireSafe(
      !batch.items.some((i) => i.unrated) &&
        batch.items.length <= 25 &&
        !batch.affected.some((l) => l.slots.some((s) => s.existing !== undefined)),
    )
    return batch
  }
  const picked = new Set(selection)
  requireSafe(
    selection.length > 0 &&
      selection.length <= 25 &&
      selection.length === picked.size &&
      selection.every((i) => Number.isSafeInteger(i) && i >= 0 && i < batch.items.length),
  )
  return withItems(
    batch,
    batch.items.filter((_, i) => picked.has(i)),
  )
}
function withItems(batch: Batch, items: Pair[]) {
  const keys = new Set(items.map((i) => i.source.id))
  const affected = batch.affected
    .map((l) => ({ ...l, slots: l.slots.filter((s) => keys.has(s.key)) }))
    .filter((l) => l.slots.length)
  return { ...batch, items, affected, shared: affected.flatMap((l) => (l.sharedId ? [l.sharedId] : [])) }
}
function explanation(source: Track, target: Track) {
  if (isCompilation(source)) return 'Artist release instead of a compilation'
  if (editionName(target) === 'Deluxe' && editionName(source) !== 'Deluxe')
    return 'Deluxe album · same recording'
  if (confirmedShortRelease(source) && editionName(target) !== 'Single / EP')
    return 'Album version of the single'
  return 'Same recording and rating · within one second'
}
export function preview(batch: Batch, ticket: string): BatchView {
  const items = batch.items.map(({ source, target, fromArt, toArt, unrated }) => {
    const lists = batch.affected
      .filter((l) => l.slots.some((s) => s.key === source.id && s.existing === undefined))
      .map((l) => l.id)
    const overlaps = batch.affected
      .filter((l) => l.slots.some((s) => s.key === source.id && s.existing !== undefined))
      .map((l) => l.name)
    return {
      artist: source.artist,
      title: source.title,
      from: source.album,
      to: target.album,
      fromArt,
      toArt,
      lists,
      overlaps,
      ...(unrated ? { unrated } : {}),
      reason: unrated
        ? 'Same code, credits and runtime. Neither copy lists a content rating.'
        : explanation(source, target),
      saved: target.library,
      positions: lists.length,
    }
  })
  return {
    ticket,
    items,
    name: batch.name,
    playlistCount: new Set(items.flatMap((i) => i.lists)).size,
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
    .map(({ index, key, existing }) => ({
      index,
      existing,
      ...batch.items.find((i) => i.source.id === key)!,
    }))
  const removed = entries.filter((e) => !remaining.has(e.source.id))
  for (const { existing, target } of entries) {
    if (existing === undefined) continue
    const slot = rows[existing - removed.filter((e) => e.index < existing).length]
    requireSafe(slot && sameItem(target, slot), 'An existing preferred copy changed. Keep the originals.')
  }
  const append = entries.filter((e) => e.existing === undefined)
  const added =
    append.length > 0 &&
    append.every(({ target }, i) => {
      const slot = rows[rows.length - append.length + i]
      return slot && sameItem(target, slot)
    })
  const original = added ? rows.slice(0, -append.length) : rows
  const keys = original.map(keyOf)
  for (const { index, source } of removed)
    keys.splice(index, 0, keyOf({ id: source.id, ref: source.libraryId! }))
  requireSafe((await digest(keys)) === list.digest, 'Playlist order or contents changed. Keep the originals.')
  return added ? [] : append.map((e) => e.target.id)
}

export function checkBin(batch: Batch, rows: AppleSlot[], remaining: Set<string>) {
  const expected = batch.items.filter((i) => remaining.has(i.source.id))
  requireSafe(
    rows.length === expected.length &&
      expected.every(({ source }) => rows.filter((s) => sameItem(source, s)).length === 1),
    'The cleanup playlist no longer matches the verified originals. Do not delete anything.',
  )
}
