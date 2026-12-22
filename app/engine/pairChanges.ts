import { code } from './matcher'
import type { Side } from './pairSync'
import type { Track } from './types'
import { anchorFor } from './pairSync'

type Lists = { apple: Track[]; spotify: Track[] }
type Snapshot = Awaited<ReturnType<typeof pairSnapshot>>

// A pair of digests distinguishes order changes from changes in membership, including repeats.
async function digest(tracks: Track[]) {
  const sorted = [...tracks].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const hash = async (apple: Track[]) => (await anchorFor({ apple, spotify: [] })).digest
  return { ordered: await hash(tracks), multiset: await hash(sorted) }
}

export async function pairSnapshot(lists: Lists) {
  return { apple: await digest(lists.apple), spotify: await digest(lists.spotify) }
}

export async function describeChanges(
  previous: { apple: number; spotify: number },
  snapshot: Snapshot | undefined,
  lists: Lists,
) {
  const changes = []
  for (const side of ['apple', 'spotify'] as const) {
    const before = previous[side]
    const now = lists[side].length
    const old = snapshot?.[side]
    const current = await digest(lists[side])
    if (old?.ordered === current.ordered) continue
    const kind =
      now < before
        ? 'shorter'
        : !old
          ? 'unknown'
          : old.multiset === current.multiset
            ? 'reordered'
            : now > before && (await digest(lists[side].slice(0, before))).ordered === old.ordered
              ? 'added'
              : 'edited'
    changes.push({ side, before, now, kind } as const)
  }
  return changes
}

export async function appendReceipt(side: Side, tracks: Track[]) {
  const keys = tracks.map((track) => ({ ...track, id: JSON.stringify([side, track.id, code(track)]) }))
  return { side, count: tracks.length, digest: (await anchorFor({ apple: keys, spotify: [] })).digest }
}

export async function verifyTail(
  previous: { apple: number; spotify: number; digest: string },
  lists: Lists,
  expected: Awaited<ReturnType<typeof appendReceipt>>,
) {
  const other = expected.side === 'apple' ? 'spotify' : 'apple'
  if (previous[other] !== lists[other].length || !expected.count) return false
  const tail = lists[expected.side].slice(previous[expected.side])
  if (tail.length !== expected.count || tail.some((t) => !t.available || !code(t))) return false
  const actual = await appendReceipt(expected.side, tail)
  return actual.digest === expected.digest
}
