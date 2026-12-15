import type { Track } from './types'
import { code } from './matcher'

// One Spotify occurrence can cover only one Apple occurrence. Reassign an
// earlier match when it would otherwise consume another entry's only option.
export function coveredPositions(apple: Track[], spotify: Track[]) {
  const groups = new Map<string, Track[]>()
  for (const item of spotify) {
    if (!code(item) || !item.available || !item.seconds) continue
    const group = groups.get(code(item)) ?? []
    group.push(item)
    groups.set(code(item), group)
  }
  const taken = new Map<Track, number>()
  function assign(i: number, visited: Set<Track>): boolean {
    const t = apple[i]!
    if (!t.available || !t.seconds) return false
    for (const s of groups.get(code(t)) ?? []) {
      if (
        visited.has(s) ||
        Math.abs(t.seconds - s.seconds!) > 3 ||
        (t.explicit !== null && s.explicit !== t.explicit)
      )
        continue
      visited.add(s)
      const old = taken.get(s)
      if (old === undefined || assign(old, visited)) {
        taken.set(s, i)
        return true
      }
    }
    return false
  }
  const matched: number[] = []
  for (let i = 0; i < apple.length; i++) if (assign(i, new Set())) matched.push(i + 1)
  return matched
}
