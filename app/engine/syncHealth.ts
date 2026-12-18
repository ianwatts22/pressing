type Status = {
  running: boolean
  pending: boolean
  outcome: string
  enabled: boolean
  spotifyPauseUntil?: number
  recoveryAt?: number
  coverage?: {
    apple: number
    matched: number
    repeats?: number[]
    planned: number
    at: number
    spotify: number
  }
}

export function recordingGaps(state: Status) {
  const c = state.coverage
  if (!c || state.pending) return null
  const missing = Math.max(0, c.apple - c.matched - (c.repeats?.length ?? 0))
  const queued = state.recoveryAt && state.enabled ? Math.min(c.planned, missing) : 0
  const planned = !queued && state.outcome === 'preview' ? Math.min(c.planned, missing) : 0
  return { missing, queued, planned, review: missing - queued - planned }
}

// Only project aggregates. Never forward account IDs, positions, or provider response text.
export function syncSummary(
  state: (Status & { checkedAt: number; retryAt: number; budgetResetAt?: number }) | null,
) {
  if (!state) return { connected: false }
  const gaps = recordingGaps(state)
  const c = state.coverage
  return {
    connected: true,
    enabled: state.enabled,
    phase: state.running ? 'checking' : state.pending ? 'unconfirmed' : state.outcome,
    checkedAt: state.checkedAt,
    retryAt: Math.max(state.retryAt, state.budgetResetAt ?? 0, state.spotifyPauseUntil ?? 0) || null,
    recoveryAt: state.recoveryAt ?? null,
    lastComparison:
      c && gaps ? { at: c.at, apple: c.apple, spotify: c.spotify, matched: c.matched, ...gaps } : null,
  }
}
