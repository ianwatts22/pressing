import type { PlaylistSnapshot } from './consolidate'
import { differentMix, references, reviewableRecording } from './duplicateReview'
import { code, identity, isCompilation } from './matcher'
import type { Track } from './types'

export type RecoveryProposal = {
  source: Track
  target: Track
  kind: 'strict' | 'suggested' | 'catalog'
}

type Slot = {
  position: number
  before: string
  after: string
  evidence: string
  kind: RecoveryProposal['kind']
}

type PlaylistRecovery = {
  id: string
  name: string
  blockers: string[]
  before: (string | null)[][]
  aliases: (string | null)[][]
  keepers: (string | null)[][]
  changes: Slot[]
}

export type RecoveryPlan = {
  coverageComplete: boolean
  blocked: boolean
  blockers: string[]
  slots: number
  blockedSlots: number
  playlists: PlaylistRecovery[]
}

const stable = (id: string) => !!id.trim() && id === id.trim() && !id.startsWith('local-row-')
const valid = (t: Track) => stable(t.id) && (!t.libraryId || stable(t.libraryId))

function evidence(t: Track) {
  return JSON.stringify([identity(t), t.available, t.releaseSlot, t.barcode, t.barcodeSlot, t.isSingle])
}

function sameClaim(a: Track, b: Track) {
  return (!a.libraryId || !b.libraryId || a.libraryId === b.libraryId) && evidence(a) === evidence(b)
}

// Keep large ordered snapshots below the Convex array length limit.
function chunks(ids: (string | null)[]) {
  const result: (string | null)[][] = []
  for (let i = 0; i < ids.length; i += 4096) result.push(ids.slice(i, i + 4096))
  return result
}

function positions(list: PlaylistSnapshot) {
  const { tracks, skipped, skippedPositions = [] } = list
  const holes = new Set(skippedPositions)
  const length = tracks.length + skipped
  if (
    holes.size !== skipped ||
    skippedPositions.length !== skipped ||
    skippedPositions.some((n) => !Number.isInteger(n) || n < 1 || n > length)
  )
    return null
  let index = 0
  return Array.from({ length }, (_, i) => (holes.has(i + 1) ? null : tracks[index++]!))
}

const uncertain = 'Some playlist entries are unreadable.'
const stale = 'A saved track and its playlist entry disagree.'
const conflict = 'A replacement has conflicting or ambiguous IDs.'

export function playlistRecovery(
  saved: Track[],
  lists: PlaylistSnapshot[],
  proposals: RecoveryProposal[],
  coverageComplete: boolean,
): RecoveryPlan {
  const blockers = new Set<string>()
  if (!coverageComplete) blockers.add('Library or playlist coverage is incomplete.')
  const { unique, repeated } = references(saved)
  const byId = new Map<string, RecoveryProposal>()
  const rejected = new Set<string>()
  const sources = new Set(proposals.map((p) => p.source.id))
  const ambiguous = (t: Track) =>
    !valid(t) || repeated.has(t.id) || (!!t.libraryId && repeated.has(t.libraryId))
  for (const p of proposals) {
    const { source, target, kind } = p
    const from = unique.get(source.id)
    const to = unique.get(target.id)
    const existing = byId.get(source.id)
    if (
      !from ||
      !sameClaim(from, source) ||
      ambiguous(source) ||
      ambiguous(from) ||
      (to && ambiguous(to)) ||
      ambiguous(target) ||
      (to ? !sameClaim(to, target) : kind !== 'catalog') ||
      (target.libraryId && unique.has(target.libraryId) && unique.get(target.libraryId) !== to) ||
      sources.has(target.id) ||
      (existing && !sameClaim(existing.target, target))
    ) {
      rejected.add(source.id)
      blockers.add(conflict)
      continue
    }
    if (
      !source.available ||
      !target.available ||
      isCompilation(target) ||
      (kind === 'strict' && target.explicit === null) ||
      source.explicit !== target.explicit ||
      differentMix([source, target]) ||
      !code(source) ||
      !code(target) ||
      (code(source) === code(target) && !reviewableRecording(source, target))
    ) {
      rejected.add(source.id)
      blockers.add('A proposed recording could not be verified.')
      continue
    }
    if (!existing || existing.kind === 'catalog' || kind === 'strict') byId.set(source.id, p)
  }
  for (const id of rejected) byId.delete(id)
  const targets = new Map<string, Track>()
  for (const { target } of byId.values()) {
    const earlier = targets.get(target.id)
    if (earlier && !sameClaim(earlier, target)) blockers.add(conflict)
    targets.set(target.id, target)
  }
  const seen = new Set<string>()
  const playlists: PlaylistRecovery[] = []
  let slots = 0
  let blockedSlots = 0
  for (const list of lists) {
    if (!stable(list.id) || seen.has(list.id)) {
      coverageComplete = false
      blockers.add('A playlist ID is missing or repeated.')
      continue
    }
    seen.add(list.id)
    const ordered = positions(list)
    if (!ordered) {
      coverageComplete = false
      blockers.add('Skipped playlist positions are unknown.')
      continue
    }
    const issues = new Set<string>()
    if (list.skipped || list.degradedCatalog) issues.add(uncertain)
    const changes: Slot[] = []
    const keepers = ordered.map((): string | null => null)
    ordered.forEach((track, index) => {
      if (!track) return
      if (!valid(track) || !track.available) issues.add(uncertain)
      const alias = unique.get(track.libraryId ?? track.id)
      const keeper = targets.get(track.id) ?? (alias && targets.get(alias.id))
      if (keeper) keepers[index] = evidence(track)
      if (keeper && (!sameClaim(keeper, track) || (alias && alias.id !== keeper.id))) issues.add(stale)
      const p = byId.get(track.id) ?? (alias && byId.get(alias.id))
      if (!p) return
      if (alias && alias.id !== p.source.id) issues.add(stale)
      const original = unique.get(p.source.id)!
      if (!sameClaim(original, track)) issues.add(stale)
      if (code(p.source) !== code(p.target)) issues.add('Recording codes differ.')
      changes.push({
        position: index + 1,
        before: track.id,
        evidence: evidence(track),
        after: p.target.id,
        kind: p.kind,
      })
    })
    if (changes.length > 8192) {
      issues.add('Too many changes for a complete preview.')
      changes.length = 0
      coverageComplete = false
    }
    for (const issue of issues) blockers.add(issue)
    if (issues.has(uncertain)) coverageComplete = false
    if (!changes.length) continue
    slots += changes.length
    if (issues.size) blockedSlots += changes.length
    playlists.push({
      id: list.id,
      name: list.name,
      blockers: [...issues],
      keepers: chunks(keepers),
      before: chunks(ordered.map((t) => t?.id ?? null)),
      aliases: chunks(ordered.map((t) => t?.libraryId ?? null)),
      changes,
    })
  }
  return {
    coverageComplete,
    blocked: blockers.size > 0,
    blockers: [...blockers],
    slots,
    blockedSlots,
    playlists,
  }
}

// Verify every original position, including unrelated songs, before simulating a corrected copy.
export function previewReplay(plan: RecoveryPlan, current: PlaylistSnapshot): string[] | null {
  if (plan.blocked || !plan.coverageComplete || current.skipped || current.degradedCatalog) return null
  const snapshot = plan.playlists.find((p) => p.id === current.id)
  if (!snapshot || snapshot.blockers.length || snapshot.name !== current.name) return null
  const before = snapshot.before.flat()
  const aliases = snapshot.aliases.flat()
  const keepers = snapshot.keepers?.flat()
  const ordered = positions(current)
  if (
    !ordered ||
    ordered.length !== before.length ||
    aliases.length !== before.length ||
    keepers?.length !== before.length ||
    ordered.some(
      (t, i) =>
        !t ||
        !valid(t) ||
        !t.available ||
        t.id !== before[i] ||
        (keepers[i] !== null && evidence(t) !== keepers[i]) ||
        (t.libraryId ?? null) !== aliases[i],
    )
  )
    return null
  const result = current.tracks.map((t) => t.id)
  const seen = new Set<number>()
  for (const change of snapshot.changes) {
    const i = change.position - 1
    if (i < 0 || i >= result.length || seen.has(i)) return null
    seen.add(i)
    if (
      !Number.isInteger(i) ||
      result[i] !== change.before ||
      !stable(change.after) ||
      evidence(current.tracks[i]!) !== change.evidence
    )
      return null
    result[i] = change.after
  }
  return result
}

// The account screen needs counts, never the full contents of affected playlists.
export function playlistImpact(plan: RecoveryPlan | null) {
  if (!plan) return null
  return {
    slots: plan.slots,
    blocked: plan.blocked,
    playlists: plan.playlists.map(({ id, name, changes }) => ({ id, name, count: changes.length })),
  }
}

// Bound the operator-only snapshot separately from the account summary and song details.
export function boundedRecovery(plan: RecoveryPlan | null, budget = 6_000_000) {
  if (!plan) return null
  for (const playlist of plan.playlists) {
    budget -= new TextEncoder().encode(JSON.stringify(playlist)).length
    if (budget < 0 || plan.playlists.length > 8192)
      return {
        ...plan,
        blocked: true,
        coverageComplete: false,
        blockedSlots: plan.slots,
        playlists: [],
        blockers: [...plan.blockers, 'Snapshot omitted because it exceeds the response budget.'],
      }
  }
  return plan
}
