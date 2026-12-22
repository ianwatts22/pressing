import { applePlaylists, appleTracks, createReadSession, type AppleInventory } from './readers'
import {
  checkBin,
  checkLibrary,
  checkList,
  checkLocations,
  confirmsEdition,
  compatible,
  optionalCopy,
  unratedEdition,
  requireSafe,
  type Batch,
  type Inventory,
} from './cleanupBatch'
import { cleanupProvider, CleanupRateLimited } from './cleanupProvider'
import { words, isCompilation } from './matcher'

export function cleanupReads(developer: string, user: string, signal: AbortSignal, batch: Batch) {
  const only = new Set(
    batch.items
      .flatMap(({ source, target }) => [source.id, target.id, source.libraryId!, target.libraryId ?? ''])
      .filter(Boolean),
  )
  function reader() {
    const inv: AppleInventory = { rows: new Map(), writable: new Set(), only }
    const session = createReadSession(signal, inv)
    async function list(id: string) {
      const result = await appleTracks(developer, user, id || null, () => {}, session)
      requireSafe(!result.degradedCatalog, 'Apple couldn’t confirm all the recordings. Keep the originals.')
      return inv.rows.get(id)!
    }
    return { inv, session, list }
  }
  return {
    async inventory(): Promise<Inventory> {
      const { inv, session, list } = reader()
      const names = await applePlaylists(developer, user, session, true)
      const queue = names.map((n) => n.id)
      await list('')
      async function worker() {
        for (let id = queue.shift(); id; id = queue.shift()) await list(id)
      }
      await Promise.all([worker(), worker()])
      return { ...inv, names }
    },
    list: (id: string) => reader().list(id),
  }
}

type Reads = ReturnType<typeof cleanupReads>
type Provider = ReturnType<typeof cleanupProvider>

export async function runCleanup(
  batch: Batch,
  prepare: boolean,
  reads: Reads,
  provider: Provider,
  checkpoint: () => Promise<void>,
  linked: Set<string>,
) {
  const { items, affected } = batch
  const originals = items.map((i) => i.source.id)
  function checkLinks(inv: Inventory) {
    const ids = new Set([...batch.affected.map((l) => l.id), batch.bin])
    batch.shared = inv.names.flatMap((n) => (ids.has(n.id) && n.sharedId ? [n.sharedId] : []))
    requireSafe(!batch.shared.some((id) => linked.has(id)), 'A playlist is now synced. Keep the originals.')
  }
  const before = await reads.inventory()
  checkLinks(before)
  const prior = checkLibrary(batch, before.rows.get('')!, !!batch.staged)
  const { remaining } = prior
  checkLocations(batch, before, remaining)
  const directory = before.names.filter((n) => words(n.name) === words(batch.name))
  if (!batch.bin && batch.pending === 'create' && batch.marker && directory.length === 1) {
    const list = directory[0]!
    requireSafe(
      list.name === batch.name &&
        before.writable.has(list.id) &&
        before.rows.get(list.id)?.length === 0 &&
        !linked.has(list.id) &&
        (!list.sharedId || !linked.has(list.sharedId)),
      'Could not verify the new playlist. Keep the originals.',
    )
    await provider.assertPrivate(list.id, batch.name, batch.marker)
    batch.bin = list.id
    checkLinks(before)
    await checkpoint()
  }
  requireSafe(
    batch.bin ? directory.length === 1 && directory[0]!.id === batch.bin : directory.length === 0,
    'The cleanup playlist name is missing or in use. Keep the originals.',
  )
  const catalog = await provider.catalog(items.flatMap(({ source, target }) => [source.id, target.id]))
  for (const { source, target, unrated } of items) {
    const from = catalog.find((song) => song.id === source.id)
    const to = catalog.find((song) => song.id === target.id)
    requireSafe(
      from &&
        to &&
        (unrated ? optionalCopy(source, target) && unratedEdition(from, to) : compatible(from, to)),
      'The current recordings differ. Keep the originals.',
    )
    for (const t of [source, target]) {
      const current = catalog.find((song) => song.id === t.id)
      requireSafe(
        current && confirmsEdition(t, current, unrated) && (t === source || !isCompilation(current)),
        'Apple’s catalog no longer confirms these editions. Keep the originals.',
      )
    }
  }
  const todo = new Map<string, string[]>()
  for (const list of affected) {
    await provider.assertPrivate(list.id, list.name)
    const missing = await checkList(batch, list, before.rows.get(list.id)!, remaining)
    if (missing.length) todo.set(list.id, missing)
  }
  const binRows = batch.bin ? before.rows.get(batch.bin)! : []
  if (batch.bin) {
    await provider.assertPrivate(batch.bin, batch.name)
    if (binRows.length || batch.staged) checkBin(batch, binRows, remaining)
  }
  if (batch.staged) {
    requireSafe(
      batch.bin && !todo.size && !prior.missing.length,
      'A replacement is missing. Keep the originals.',
    )
    checkBin(batch, await reads.list(batch.bin), remaining)
    return remaining.size
  }
  requireSafe(prepare, 'Preparation did not finish. Keep the originals.')
  // A lost response is not permission to repeat a POST. Continue only after seeing its effect.
  if (batch.pending) {
    const key = batch.pending
    const resolved =
      key === 'save'
        ? !prior.missing.length
        : key === 'create'
          ? !!batch.bin
          : key === 'stage'
            ? !!binRows.length
            : !todo.has(key)
    requireSafe(resolved, 'Apple hasn’t confirmed the last change. Keep the originals and recheck later.')
    batch.pending = undefined
  }
  async function write(key: string, operation: () => Promise<void>) {
    const sent = provider.dispatchCount
    batch.pending = key
    try {
      await operation()
    } catch (e) {
      // A rejected POST didn't apply. Ambiguous failures still require readback.
      if (provider.dispatchCount === sent || e instanceof CleanupRateLimited) batch.pending = undefined
      throw e
    }
    batch.pending = undefined
    await checkpoint()
  }
  let saved = before.rows.get('')!
  if (prior.missing.length) {
    await write('save', async () => {
      await provider.save(prior.missing)
      saved = await reads.list('')
      const result = checkLibrary(batch, saved, false)
      if (result.missing.length) throw Error('Not visible yet')
    })
  }

  requireSafe(!checkLibrary(batch, saved, false).missing.length)
  for (const { target } of items) target.libraryId = saved.find((s) => s.id === target.id)!.ref
  for (const list of affected) {
    if (!todo.has(list.id)) continue
    const ids = await checkList(batch, list, await reads.list(list.id), remaining)
    if (!ids.length) continue
    await write(list.id, async () => {
      await provider.append(list.id, list.name, ids)
      if ((await checkList(batch, list, await reads.list(list.id), remaining)).length)
        throw Error('Not visible yet')
    })
  }
  if (!batch.bin) {
    batch.marker ??= 'Pass the Set cleanup · ' + crypto.randomUUID().slice(0, 12)
    await write('create', async () => {
      const id = await provider.create(batch.name, batch.marker)
      requireSafe(!before.rows.has(id))
      batch.bin = id
    })
  }
  const bin = batch.bin!
  const empty = await reads.list(bin)
  if (empty.length) checkBin(batch, empty, remaining)
  else
    await write('stage', async () => {
      await provider.append(bin, batch.name, originals)
      const rows = await reads.list(bin)
      if (!rows.length) throw Error('Not visible yet')
      checkBin(batch, rows, remaining)
    })
  // Re-read membership, including playlists outside the plan, before showing destructive instructions.
  const final = await reads.inventory()
  checkLinks(final)
  const check = checkLibrary(batch, final.rows.get('')!, false)
  requireSafe(!check.missing.length)
  checkLocations(batch, final, check.remaining)
  requireSafe(
    final.names.filter((n) => words(n.name) === words(batch.name)).length === 1 &&
      final.names.some((n) => n.id === bin && n.name === batch.name),
  )
  await provider.assertPrivate(bin, batch.name)
  checkBin(batch, await reads.list(bin), check.remaining)
  for (const list of affected)
    requireSafe(!(await checkList(batch, list, final.rows.get(list.id)!, check.remaining)).length)
  batch.staged = true
  return items.length
}
