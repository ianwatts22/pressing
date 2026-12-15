export type Service = 'Apple Music' | 'Spotify' | 'Local'
type Phase =
  | 'authorize'
  | 'directory'
  | 'library'
  | 'catalog'
  | 'playlist'
  | 'write'
  | 'verify'
  | 'preview'
  | 'background'
  | 'audit'
  | 'runtime'
type Outcome =
  | 'rate_limit'
  | 'quota'
  | 'network'
  | 'server'
  | 'denied'
  | 'invalid'
  | 'unconfirmed'
  | 'recovered'
  | 'complete'
type Notice = { service: Service; phase: Phase; outcome: Outcome; delay: number; retry: boolean }
const listeners = new Set<(notice: Notice) => void>()
export function onOperation(listener: (notice: Notice) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function report(service: Service, phase: Phase, outcome: Outcome, delay = 0, retry = false) {
  for (const listen of listeners) {
    try {
      listen({ service, phase, outcome, delay, retry })
    } catch {
      /* Diagnostics must never affect the operation. */
    }
  }
}

export function phaseOf(url: URL): Phase {
  const path = url.pathname
  if (path.endsWith('/playlists')) return 'directory'
  if (path.includes('/playlists/')) return 'playlist'
  if (path.includes('/catalog/') || path.endsWith('/search')) return 'catalog'
  if (path.endsWith('/me') || path.endsWith('/storefront')) return 'authorize'
  return 'library'
}
export function retryAfterMs(response: Response) {
  const retry = response.headers.get('Retry-After')?.trim()
  if (!retry) return null
  if (/^\d+$/.test(retry)) {
    const delay = Number(retry) * 1000
    return Number.isSafeInteger(delay) ? delay : null
  }
  const date = new Date(retry)
  if (!Number.isFinite(date.getTime()) || date.toUTCString() !== retry) return null
  return Math.max(0, date.getTime() - Date.now())
}
export function retryDelay(response: Response, fallback: number) {
  return retryAfterMs(response) ?? fallback
}

// Share a provider cooldown between read sessions and across reloads in this tab.
export function cooldown(service: Service, delay = 0) {
  if (typeof window === 'undefined') return delay
  const key = 'pts.cooldown.' + service
  try {
    const now = Date.now()
    const until = Math.max(Number(sessionStorage.getItem(key)) || 0, now + delay)
    if (until > now) sessionStorage.setItem(key, String(until))
    else sessionStorage.removeItem(key)
    return until - now
  } catch {
    return delay
  }
}
export function checkWrite(service: Service) {
  const ms = cooldown(service)
  if (ms > 0)
    throw Error(service + ' is rate limited. Wait ' + Math.ceil(ms / 1000) + ' seconds before trying again.')
}
export function writeResult(service: Service, response: Response) {
  if (response.ok) return
  if (response.status === 429) {
    const delay = retryDelay(response, 30000)
    cooldown(service, delay)
    report(service, 'write', 'rate_limit', delay)
  } else
    report(
      service,
      'write',
      response.status >= 500
        ? 'server'
        : response.status === 401 || response.status === 403
          ? 'denied'
          : 'invalid',
    )
}
