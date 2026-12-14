import { retryAfterMs } from './operations'

export type Provider = 'Apple Music' | 'Spotify'
type Endpoint = 'playlist' | 'catalog' | 'search' | 'profile' | 'token' | 'append'
type Reason = 'quota' | 'rate_limit' | 'server' | 'denied' | 'invalid' | 'network'
type Incident = {
  provider: Provider
  endpoint: Endpoint
  status: number | null
  reason: Reason
  at: number
  retryAfterMs: number | null
  delayMs: number
  retry: boolean
}
type RequestCount = { provider: Provider; endpoint: Endpoint; count: number }
export type SyncDiagnostics = { requests: RequestCount[]; incidents: Incident[] }

// Each run shares one signal across all of its Apple and Spotify read sessions.
type Run = SyncDiagnostics & { retryAt: number; denied: boolean }
const runs = new WeakMap<AbortSignal, Run>()
export function monitorSync(signal: AbortSignal): Run {
  const stats: Run = { requests: [], incidents: [], retryAt: 0, denied: false }
  runs.set(signal, stats)
  return stats
}

export function beginRequest(signal: AbortSignal | undefined, provider: Provider, endpoint: Endpoint) {
  const stats = signal && runs.get(signal)
  if (!stats) return
  const entry = stats.requests.find((r) => r.provider === provider && r.endpoint === endpoint)
  if (entry) entry.count++
  else stats.requests.push({ provider, endpoint, count: 1 })
  return (response: Response | null, reason: Reason, delayMs = 0, retry = false) => {
    const at = Date.now()
    if (!retry && reason === 'denied') stats.denied = true
    if (!retry && delayMs && (reason === 'quota' || reason === 'rate_limit' || reason === 'server'))
      stats.retryAt = Math.max(stats.retryAt, at + delayMs)
    stats.incidents.push({
      provider,
      endpoint,
      status: response?.status ?? null,
      reason,
      at,
      retryAfterMs: response ? retryAfterMs(response) : null,
      delayMs,
      retry,
    })
    if (stats.incidents.length > 12) stats.incidents.shift()
  }
}

export async function quotaExceeded(response: Response) {
  const body = await response.json().catch(() => null)
  return body?.error?.reason === 'QUOTA_EXCEEDED'
}
