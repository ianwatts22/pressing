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
