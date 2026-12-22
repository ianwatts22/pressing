import { code, words } from './matcher'
import { pairPositions, complete, titleKey, coveredRepeats, type Lists } from './pairSync'

export function pairDiagnostics({ apple, spotify }: Lists) {
  const covered = pairPositions({ apple, spotify })
  const sides = { apple, spotify }
  function report(side: keyof Lists) {
    const other = side === 'apple' ? 'spotify' : 'apple'
    const tracks = sides[side]
    const remaining = new Set(covered[side])
    const repeats = coveredRepeats(tracks, covered[side])
    for (const n of repeats) remaining.add(n)
    const group = (key: (t: Lists['apple'][number]) => string) => {
      const index = new Map<string, Lists['apple']>()
      for (const t of sides[other]) {
        const k = key(t)
        if (!k) continue
        const existing = index.get(k)
        if (existing) existing.push(t)
        else index.set(k, [t])
      }
      return index
    }
    const byCode = group(code),
      byTitle = group(titleKey)
    const keys = new Set(byCode.keys())
    const counts: Record<string, number> = {}
    const bump = (reason: string) => {
      counts[reason] = (counts[reason] ?? 0) + 1
    }
    for (const [i, t] of tracks.entries()) {
      if (remaining.has(i + 1)) continue
      const sameCode = byCode.get(code(t)) ?? []
      const sameTitle = byTitle.get(titleKey(t)) ?? []
      const picks = sameCode.length ? sameCode : sameTitle
      const reason = !code(t)
        ? 'noCode'
        : sameCode.length
          ? 'sameCode'
          : keys.has(code(t))
            ? 'repeat'
            : !complete(t)
              ? 'incomplete'
              : sameTitle.length
                ? 'sameTitle'
                : 'lookup'
      if (reason === 'lookup') keys.add(code(t))
      if (!picks.length) {
        bump(reason)
        continue
      }
      if (picks.length > 1) {
        bump(reason + '-multiple')
        continue
      }
      const s = picks[0]!
      const delta = t.seconds && s.seconds ? Math.abs(t.seconds - s.seconds) : Infinity
      const a = side === 'apple' ? t : s
      const sp = side === 'apple' ? s : t
      const mismatch =
        !s.available || !t.available
          ? 'unavailable'
          : (a.explicit !== null && sp.explicit === null) || (a.explicit === null && sp.explicit === true)
            ? 'ratingMissing'
            : !complete(t) || !complete(s)
              ? 'incomplete'
              : t.explicit !== null && s.explicit !== null && t.explicit !== s.explicit
                ? 'rating'
                : delta > 3
                  ? 'duration'
                  : delta > 1
                    ? 'closeDuration'
                    : !words(s.artist) || words(s.artist) !== words(t.artist)
                      ? 'credit'
                      : !words(s.title) ||
                          words(t.title) !== words(s.title) ||
                          words(t.version) !== words(s.version)
                        ? 'version'
                        : !words(s.album) || words(s.album) !== words(t.album)
                          ? 'release'
                          : 'aligned'
      bump(reason + '-' + mismatch)
    }
    return {
      entries: tracks.length,
      covered: covered[side].length,
      repeats: repeats.length,
      remaining: counts,
    }
  }
  return { apple: report('apple'), spotify: report('spotify') }
}
