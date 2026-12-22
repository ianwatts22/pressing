import { expect, it } from 'vitest'
import {
  breakdown,
  selectBatch,
  checkBin,
  checkLibrary,
  checkList,
  checkLocations,
  compatible,
  coverage,
  preview,
  proposeBatch,
  UnsafeBatch,
  type Inventory,
} from './cleanupBatch'
import type { RecoveryProposal } from './playlistRecovery'
import type { Track } from './types'
import type { AppleSlot } from './readers'

const name = 'Delete These · Trial'
const first = 'p.first'
const second = 'p.second'
function pair(n: number): RecoveryProposal {
  const source: Track = {
    id: String(100 + n),
    libraryId: 'i.old' + n,
    artist: 'River',
    title: 'Tide ' + n,
    album: 'Beach Party',
    albumArtist: 'Various Artists',
    compilation: true,
    isrc: 'ZZABC26' + String(n).padStart(5, '0'),
    explicit: true,
    available: true,
    seconds: 225,
    version: '',
    library: true,
    inPlaylist: false,
    playlists: [],
    time: '',
  }
  const target: Track = {
    ...source,
    id: String(200 + n),
    libraryId: 'i.new' + n,
    albumArtist: 'River',
    album: 'Blue',
    compilation: false,
  }
  return { source, target, kind: 'strict' }
}
const a = pair(1),
  b = pair(2)
const other = pair(3).target
const saved = [a.source, a.target, b.source, b.target, other]
const slot = (track: Track): AppleSlot => ({ id: track.id, ref: track.libraryId ?? '', track })
const original = [b.source, other, a.source, other]
function inventory(one = original, two = [a.source], library = saved): Inventory {
  return {
    names: [
      { id: first, name: 'Morning' },
      { id: second, name: 'Morning' },
    ],
    writable: new Set([first, second]),
    rows: new Map([
      ['', library.map(slot)],
      [first, one.map(slot)],
      [second, two.map(slot)],
    ]),
  }
}
async function plan() {
  const batch = await proposeBatch(inventory(), [b, a], name)
  if (!batch) throw Error('Expected eligible batch')
  return batch
}

it('counts distinct playlists with identical names and preserves unrelated repeats', async () => {
  const batch = await plan()
  expect(preview(batch, 'ticket')).toMatchObject({
    name,
    phase: 'preview',
    playlistCount: 2,
    additions: 3,
    remaining: 2,
    items: [
      { positions: 2, saved: true },
      { positions: 1, saved: true },
    ],
  })
  expect(batch.affected.map((l) => l.id)).toEqual([first, second])
  const remaining = new Set([a.source.id, b.source.id])
  expect(await checkList(batch, batch.affected[0]!, original.map(slot), remaining)).toEqual([
    b.target.id,
    a.target.id,
  ])
  expect(
    await checkList(batch, batch.affected[0]!, [...original, b.target, a.target].map(slot), remaining),
  ).toEqual([])
})

it('excludes ambiguous source or target IDs, unknown ratings and non-strict proposals', async () => {
  expect(await proposeBatch(inventory(), [a, { ...a, target: b.target }], name)).toBeNull()
  for (const extra of [
    a.source,
    a.target,
    { ...other, libraryId: a.source.libraryId },
    { ...other, libraryId: a.target.libraryId },
  ])
    expect(await proposeBatch(inventory(original, [], [...saved, extra]), [a], name)).toBeNull()
  for (const patch of [
    { explicit: null },
    { explicit: false },
    { isrc: '' },
    { isrc: b.target.isrc },
    { seconds: 228 },
    { available: false },
    { title: 'Tide (Remix)' },
  ])
    expect(compatible(a.source, { ...a.target, ...patch })).toBe(false)
  expect(await proposeBatch(inventory(), [{ ...a, kind: 'suggested' }], name)).toBeNull()
  expect(
    await proposeBatch(inventory(), [a, { source: a.target, target: b.target, kind: 'suggested' }], name),
  ).toBeNull()
})
it('does not consolidate a repeated song, overlap an existing keeper or affect a restricted playlist', async () => {
  for (const list of [
    [a.source, a.source],
    [a.source, a.target],
    [{ ...a.source, libraryId: 'i.stale' }],
    [{ ...a.source, id: '899' }],
  ]) {
    expect(await proposeBatch(inventory(list), [a], name)).toBeNull()
  }
  const inv = inventory()
  inv.writable.delete(second)
  expect(await proposeBatch(inv, [a], name)).toBeNull()
  inv.writable.add(second)
  inv.names[1]!.name = '  DELETE THESE · Previous'
  expect(await proposeBatch(inv, [a], name)).toBeNull()
})

it('requires complete ID coverage even in unrelated playlists, and checks reported counts', async () => {
  const inv = inventory()
  inv.rows.get(second)!.push({ id: '', ref: 'i.unrelated' })
  expect(coverage(inv)).toBe(true)
  inv.rows.get(second)!.push({ id: '', ref: '' })
  expect(await proposeBatch(inv, [b], name)).toBeNull()
  inv.rows.set(second, [])
  inv.names[1]!.count = 1
  expect(coverage(inv)).toBe(false)
  inv.names[1]!.count = 0
  inv.names.push(inv.names[1]!)
  expect(coverage(inv)).toBe(false)
})
it('limits a batch to 25 recordings', async () => {
  const all = Array.from({ length: 27 }, (_, i) => pair(i + 1))
  const inv = inventory(
    [],
    [],
    all.flatMap((p) => [p.source, p.target]),
  )
  expect((await proposeBatch(inv, all, name))?.items).toHaveLength(25)
})
it('requires a distinct saved copy after a catalog addition and rejects missing or changed keepers', async () => {
  const proposal: RecoveryProposal = {
    ...a,
    kind: 'catalog',
    target: { ...a.target, library: false, libraryId: undefined },
  }
  const inv = inventory([a.source], [], [a.source])
  const batch = (await proposeBatch(inv, [proposal], name))!
  expect(checkLibrary(batch, [slot(a.source)], false).missing).toEqual([a.target.id])
  expect(checkLibrary(batch, [slot(a.source), slot(a.target)], false).missing).toEqual([])
  for (const rows of [
    [],
    [slot(a.source)],
    [slot(proposal.target)],
    [slot({ ...a.target, explicit: false })],
    [slot({ ...a.target, available: false })],
    [slot({ ...a.target, libraryId: a.source.libraryId })],
    [slot(a.target), slot(a.target)],
  ]) {
    expect(() => checkLibrary(batch, rows, true)).toThrow(UnsafeBatch)
  }
  expect(checkLibrary(batch, [slot(a.target)], true).remaining.size).toBe(0)
})
it('detects stale membership, edit rights, renamed playlists and changed song identities', async () => {
  const batch = await plan()
  const remaining = checkLibrary(batch, saved.map(slot), false).remaining
  const changed = inventory()
  changed.names[0]!.name = 'Evening'
  const locked = inventory()
  locked.writable.delete(first)
  const missing = inventory()
  missing.names.pop()
  for (const inv of [
    changed,
    locked,
    missing,
    inventory(original, []),
    inventory(original, [a.source, b.source]),
    inventory(original, [a.source, a.source]),
    inventory(original, [{ ...a.source, explicit: false }]),
  ])
    expect(() => checkLocations(batch, inv, remaining)).toThrow(UnsafeBatch)
})
it('blocks partial appends, changed anchors, reordered replacements and wrong library IDs', async () => {
  const batch = await plan()
  const remaining = checkLibrary(batch, saved.map(slot), false).remaining
  for (const rows of [
    [...original, a.target],
    [...original, a.target, b.target],
    [...original, b.target, { ...a.target, libraryId: 'i.wrong' }],
    [...original, a.target, b.target, b.target],
    [other, b.source, a.source, other],
    [b.source, other, a.source, { ...other, libraryId: 'i.different' }],
  ]) {
    await expect(checkList(batch, batch.affected[0]!, rows.map(slot), remaining)).rejects.toThrow(UnsafeBatch)
  }
})
it('verifies exact bin membership before, during and after manual removal', async () => {
  const batch = await plan()
  const remaining = new Set([a.source.id, b.source.id])
  checkBin(batch, [b.source, a.source].map(slot), remaining)
  for (const items of [
    [a.source],
    [a.source, a.source],
    [a.source, b.target],
    [a.source, b.source, other],
    [a.source, { ...b.source, libraryId: 'i.different' }],
  ])
    expect(() => checkBin(batch, items.map(slot), remaining)).toThrow(UnsafeBatch)
  checkBin(batch, [slot(a.source)], new Set([a.source.id]))
  checkBin(batch, [], new Set())
  expect(() => checkBin(batch, [slot(b.source)], new Set())).toThrow(UnsafeBatch)
})
it('verifies partial and complete manual deletion with ordered survivors and all replacements', async () => {
  const batch = await plan()
  for (const removed of [[a.source], [b.source], [a.source, b.source]]) {
    const without = (tracks: Track[]) => tracks.filter((t) => !removed.includes(t))
    const inv = inventory(
      [...without(original), b.target, a.target],
      [...without([a.source]), a.target],
      without(saved),
    )
    const rows = inv.rows.get('')!
    expect(() => checkLibrary(batch, rows, false)).toThrow(UnsafeBatch)
    const { remaining, missing } = checkLibrary(batch, rows, true)
    expect(remaining.size).toBe(2 - removed.length)
    expect(missing).toEqual([])
    checkLocations(batch, inv, remaining)
    for (const list of batch.affected)
      expect(await checkList(batch, list, inv.rows.get(list.id)!, remaining)).toEqual([])
    expect(() => checkLocations(batch, inventory(), remaining)).toThrow(UnsafeBatch)
  }
})

function inspection() {
  return {
    reasons: new Map([
      [a.source.isrc, 'Unverified'],
      [b.source.isrc, 'Unverified'],
    ]),
    synced: new Set<string>(),
  }
}
it('separates existing editions from appends and verifies the correct slot after partial removals', async () => {
  const review = inspection()
  const rows = [b.source, a.source, other, a.target]
  const inv = inventory(rows, [a.source])
  const batch = (await proposeBatch(inv, [a, b], name, review))!
  expect(breakdown(review, batch)).toEqual({
    groups: 2,
    baseline: 1,
    eligible: 2,
    planned: 2,
    catalog: 0,
    excluded: [],
    overlaps: 1,
  })
  expect(preview(batch, 'ticket').items).toMatchObject([
    { positions: 1, overlaps: [] },
    { positions: 1, overlaps: ['Morning'], lists: [second] },
  ])
  expect(() => selectBatch(batch)).toThrow(UnsafeBatch)
  const picked = selectBatch(batch, [1])
  expect(preview(picked, 'ticket')).toMatchObject({ playlistCount: 1, additions: 1, remaining: 1 })
  const list = picked.affected.find((l) => l.id === first)!
  expect(await checkList(picked, list, rows.map(slot), new Set([a.source.id]))).toEqual([])
  expect(await checkList(picked, list, [b.source, other, a.target].map(slot), new Set())).toEqual([])
  await expect(checkList(picked, list, [b.source, other].map(slot), new Set())).rejects.toThrow()
  await expect(
    checkList(picked, list, [b.source, other, { ...a.target, available: false }].map(slot), new Set()),
  ).rejects.toThrow()
  const mixed = batch.affected.find((l) => l.id === first)!
  expect(await checkList(batch, mixed, rows.map(slot), new Set([a.source.id, b.source.id]))).toEqual([
    b.target.id,
  ])
  expect(
    await checkList(batch, mixed, [a.source, other, a.target, b.target].map(slot), new Set([a.source.id])),
  ).toEqual([])
  expect(await checkList(batch, mixed, [other, a.target, b.target].map(slot), new Set())).toEqual([])
})
it('holds repeats and playlist aliases even with overlap handling enabled', async () => {
  for (const playlist of [
    [a.source, a.source, a.target],
    [a.target, a.target, a.source],
    [a.source, { ...a.target, libraryId: 'bad' }],
  ]) {
    expect(await proposeBatch(inventory(playlist), [a], name, inspection())).toBeNull()
  }
  const review = inspection()
  review.synced.add('pl.secret')
  const inv = inventory([b.source, b.source], [a.source, a.target])
  inv.names[1]!.sharedId = 'pl.secret'
  expect(await proposeBatch(inv, [a, b], name, review)).toBeNull()
  expect(breakdown(review, null).excluded).toEqual(
    expect.arrayContaining([
      { count: 1, reason: 'In an active sync' },
      { count: 1, reason: 'Same edition repeated in a playlist' },
    ]),
  )
})
it('limits confirmed selections, rejects stale indexes and removes all unselected playlists', async () => {
  const all = Array.from({ length: 27 }, (_, i) => pair(i + 1))
  const batch = (await proposeBatch(
    inventory(
      [a.source],
      [b.source],
      all.flatMap((p) => [p.source, p.target]),
    ),
    all,
    name,
    inspection(),
  ))!
  expect(batch.items).toHaveLength(27)
  for (const pick of [undefined, [], [0, 0], [0, 27], [-1], [1.1], Array.from({ length: 26 }, (_, i) => i)])
    expect(() => selectBatch(batch, pick)).toThrow()
  expect(selectBatch(batch, [1]).affected.map((p) => p.id)).toEqual([second])
})
it('holds deluxe editions even when Apple marks them as compilations', async () => {
  const p = pair(4)
  p.source.album = 'Blue (Deluxe Version)'
  const review = { reasons: new Map([[p.source.isrc, 'Unverified']]), synced: new Set<string>() }
  const batch = await proposeBatch(inventory([], [], [p.source, p.target]), [p], name, review)
  expect(batch).toBeNull()
  expect(breakdown(review, batch).excluded).toEqual([
    { reason: 'Would replace a deluxe edition with a standard album', count: 1 },
  ])
})

it('returns a usable preview even when metadata would exceed the encrypted plan budget', async () => {
  const proposals = Array.from({ length: 100 }, (_, i) => {
    const p = pair(i)
    p.source.album = '響'.repeat(500)
    return { ...p, fromArt: 'a'.repeat(1024), toArt: 'b'.repeat(1024) }
  })
  const review = {
    reasons: new Map(proposals.map((p) => [p.source.isrc, 'Unverified'])),
    synced: new Set<string>(),
  }
  const inv = inventory(
    [],
    [],
    proposals.flatMap((p) => [p.source, p.target]),
  )
  const batch = (await proposeBatch(inv, proposals, name, review))!
  expect(breakdown(review, batch).eligible).toBe(100)
  expect(batch.items.length).toBeGreaterThan(0)
  expect(batch.items.length).toBeLessThan(100)
  expect(new TextEncoder().encode(JSON.stringify(batch)).length).toBeLessThanOrEqual(350000)
})
it('budgets the displayed playlist names alongside the sealed plan', async () => {
  const proposals = Array.from({ length: 100 }, (_, i) => pair(i))
  const review = {
    reasons: new Map(proposals.map((p) => [p.source.isrc, 'Unverified'])),
    synced: new Set<string>(),
  }
  const tracks = proposals.flatMap((p) => [p.source, p.target])
  const inv = inventory([], [], tracks)
  for (let i = 0; i < 25; i++) {
    const id = 'p.list' + i
    inv.names.push({ id, name: '響'.repeat(100) })
    inv.writable.add(id)
    inv.rows.set(id, tracks.map(slot))
  }
  const batch = (await proposeBatch(inv, proposals, name, review))!
  expect(breakdown(review, batch).eligible).toBe(100)
  expect(batch.items.length).toBeGreaterThan(0)
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
  expect((bytes(batch) * 4) / 3 + bytes(preview(batch, ''))).toBeLessThanOrEqual(600000)
})

it('allows a missing single suffix only on the same independently confirmed single ID', async () => {
  const { confirmsEdition } = await import('./cleanupBatch')
  const song = { ...a.target, isSingle: true }
  expect(confirmsEdition(song, { ...song, album: 'Blue - Single' })).toBe(true)
  for (const change of [
    { id: '900' },
    { isSingle: undefined },
    { album: 'Blue - EP' },
    { album: 'Blue Deluxe' },
    { album: 'Blue (Remaster)' },
    { explicit: null },
  ]) {
    expect(confirmsEdition(song, { ...song, album: 'Blue - Single', ...change })).toBe(false)
  }
})
it('limits unlisted ratings to two saved copies with identical credits, recording, duration and release evidence', async () => {
  const { optionalCopy, confirmsEdition } = await import('./cleanupBatch')
  const source = { ...a.source, explicit: null, releaseSlot: '2023-10-10/1/1' }
  const target = { ...a.target, explicit: null, releaseSlot: '2022-10-10/1/1' }
  expect(optionalCopy(source, target)).toBe(true)
  expect(compatible(source, target)).toBe(false)
  expect(confirmsEdition(source, source)).toBe(false)
  expect(confirmsEdition(source, source, true)).toBe(true)
  expect(confirmsEdition(source, { ...source, releaseSlot: target.releaseSlot }, true)).toBe(false)
  for (const change of [
    { isrc: 'USAAA1000012' },
    { library: false },
    { available: false },
    { explicit: true },
    { explicit: false },
    { version: 'Radio edit' },
    { artist: 'Guest' },
    { album: 'Album (DJ Mix)' },
    { seconds: 226 },
    { releaseSlot: undefined },
    { libraryId: 'i.old1' },
    { compilation: true },
  ]) {
    expect(optionalCopy(source, { ...target, ...change })).toBe(false)
  }
})

it('holds competing title albums and rechecks current single evidence independently of saved copies', async () => {
  const { optionalCopy, unratedEdition } = await import('./cleanupBatch')
  const source = {
    ...a.source,
    albumArtist: 'River',
    compilation: false,
    explicit: null,
    album: a.source.title,
    releaseSlot: '2023-10-10/1/1',
  }
  const target = { ...a.target, explicit: null, releaseSlot: '2022-10-10/1/1' }
  expect(optionalCopy(source, target)).toBe(false)
  expect(optionalCopy({ ...source, isSingle: true }, target)).toBe(true)
  expect(unratedEdition({ ...source, isSingle: false }, target)).toBe(false)
  expect(unratedEdition({ ...source, album: source.album + ' - Single' }, target)).toBe(true)
  expect(unratedEdition({ ...source, album: source.album + ' - Single', isSingle: false }, target)).toBe(
    false,
  )
})

it('keeps all the rated choices and fits optional ones up to the display and byte limits without enlarging writes', async () => {
  const proposals = Array.from({ length: 260 }, (_, i) => {
    const p = pair(i)
    p.target.id = String(1000 + i)
    if (i < 61) return p
    const both = { explicit: null, releaseSlot: '2020-03-02/1/2' }
    return { ...p, unrated: true, source: { ...p.source, ...both }, target: { ...p.target, ...both } }
  })
  const inv = inventory(
    [],
    [],
    proposals.flatMap((p) => [p.source, p.target]),
  )
  const review = {
    reasons: new Map(proposals.slice(0, 61).map((p) => [p.source.isrc, 'Unverified'])),
    synced: new Set<string>(),
  }
  const batch = (await proposeBatch(inv, proposals, name, review))!
  const counts = breakdown(review, batch)
  expect(counts.planned).toBe(61)
  expect(batch.items.length).toBeGreaterThan(100)
  expect(batch.items.length).toBeLessThanOrEqual(250)
  expect(counts.unrated! + counts.unratedLater!).toBe(199)
  expect(selectBatch(batch, [100]).items[0]?.unrated).toBe(true)
  expect(() =>
    selectBatch(
      batch,
      Array.from({ length: 26 }, (_, i) => i),
    ),
  ).toThrow()
})
