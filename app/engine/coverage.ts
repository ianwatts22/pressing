import type { Track } from './types'
import { code } from './matcher'

// One Spotify occurrence can cover only one Apple occurrence. Reassign an
// earlier match when it would otherwise consume another entry's only option.
export function matchedPositions(
  apple: Track[],
  spotify: Track[],
  agrees?: (apple: Track, spotify: Track) => boolean,
) {
  const groups = new Map<string, number[]>()
  for (const [index, item] of spotify.entries()) {
    if (!code(item) || !item.available || !item.seconds) continue
    const group = groups.get(code(item)) ?? []
    group.push(index)
    groups.set(code(item), group)
  }
  const taken = new Map<number, number>()
  function assign(i: number, visited: Set<number>): boolean {
    const t = apple[i]!
    if (!t.available || !t.seconds) return false
    for (const j of groups.get(code(t)) ?? []) {
      const s = spotify[j]!
      if (
        visited.has(j) ||
        Math.abs(t.seconds - s.seconds!) > 3 ||
        (t.explicit !== null && s.explicit !== t.explicit) ||
        (agrees && !agrees(t, s))
      )
        continue
      visited.add(j)
      const old = taken.get(j)
      if (old === undefined || assign(old, visited)) {
        taken.set(j, i)
        return true
      }
    }
    return false
  }
  const matched: number[] = []
  for (let i = 0; i < apple.length; i++) if (assign(i, new Set())) matched.push(i + 1)
  return { apple: matched, spotify: [...taken.keys()].map((i) => i + 1) }
}

export function coveredPositions(apple: Track[], spotify: Track[]) {
  return matchedPositions(apple, spotify).apple
}
