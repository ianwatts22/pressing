type Event =
  | 'monitoring_ready'
  | 'provider_incident'
  | 'provider_recovered'
  | 'sync_verified'
  | '$exception'
  | 'landing_viewed'
  | 'studio_opened'
  | 'brand_preview_viewed'
  | 'playlist_imported'
  | 'playlist_import_failed'
  | 'match_reviewed'
  | 'comparison_completed'
  | 'plan_exported'
  | 'tracklist_exported'
  | 'share_started'
  | 'share_published'
  | 'share_failed'
  | 'share_opened'
  | 'share_open_failed'
  | 'share_followed'
  | 'share_link_copied'
  | 'share_native_handoff'
  | 'share_revoked'
  | 'share_revoke_failed'
  | 'service_search_opened'
  | 'demo_switched'

type Details = {
  phase?: string
  outcome?: string
  backoff?: string
  retry?: boolean
  mode?: string
  kind?: string
  origin?: string
  service?: string
  from?: string
  to?: string
  action?: string
  result?: string
  size?: number
  existing?: boolean
  add?: number
  reuse?: number
  present?: number
  review?: number
}

const services = [
  'Spotify',
  'Apple Music',
  'SoundCloud',
  'YouTube Music',
  'DJ set',
  'Tracklist',
  'Shared playlist',
] as const
const choices = {
  mode: ['snapshot', 'sync', 'update'],
  kind: ['playlist', 'set'],
  origin: ['home', 'demo', 'new', 'shared', 'direct', 'library'],
  service: ['Spotify', 'Apple Music', 'SoundCloud', 'YouTube Music', 'Local'],
  phase: [
    'authorize',
    'directory',
    'library',
    'catalog',
    'playlist',
    'write',
    'verify',
    'preview',
    'background',
    'audit',
    'runtime',
  ],
  outcome: [
    'rate_limit',
    'quota',
    'network',
    'server',
    'denied',
    'invalid',
    'unconfirmed',
    'recovered',
    'complete',
  ],
  backoff: ['none', 'under_5s', '5_to_30s', 'over_30s'],
  from: services,
  to: services,
  action: ['select', 'skip', 'clear'],
  result: [
    'success',
    'validation',
    'storage',
    'network',
    'rejected',
    'unavailable',
    'too_large',
    'decode',
    'decrypt',
  ],
} as const

function bucket(size: number) {
  if (!Number.isFinite(size) || size < 0) return undefined
  if (size === 0) return '0'
  if (size <= 10) return '1-10'
  if (size <= 100) return '11-100'
  if (size <= 1000) return '101-1000'
  return '1001+'
}

export function safeProperties(details: Details = {}) {
  const properties: Record<string, string | boolean> = {}
  for (const field of Object.keys(choices) as Array<keyof typeof choices>) {
    const value = details[field]
    if (typeof value === 'string' && (choices[field] as readonly string[]).includes(value))
      properties[field] = value
  }
  if (typeof details.retry === 'boolean') properties.retry = details.retry
  if (typeof details.existing === 'boolean') properties.existing = details.existing
  for (const field of ['size', 'add', 'reuse', 'present', 'review'] as const) {
    const value = details[field]
    if (typeof value === 'number') {
      const size = bucket(value)
      if (size) properties[field] = size
    }
  }
  return properties
}

let sessionId: string | undefined
function anonymousSession() {
  if (sessionId) return sessionId
  try {
    const stored = sessionStorage.getItem('passtheset.analytics.session')
    if (stored && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(stored)) {
      sessionId = stored
      return sessionId
    }
  } catch {
    /* Storage may be disabled. */
  }
  try {
    sessionId = crypto.randomUUID()
    try {
      sessionStorage.setItem('passtheset.analytics.session', sessionId)
    } catch {
      /* The ID stays in memory for this page. */
    }
  } catch {
    return null
  }
  return sessionId
}

function endpoint() {
  const host = import.meta.env.VITE_POSTHOG_HOST?.trim()
  const key = import.meta.env.VITE_POSTHOG_KEY?.trim()
  if (!host || !key) return null
  try {
    const url = new URL(host)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    )
      return null
    return { url: url.origin + '/i/v0/e/', key }
  } catch {
    return null
  }
}

export function capture(event: Event, details?: Details) {
  void deliver(event, details)
}

export async function deliver(event: Event, details?: Details): Promise<boolean> {
  if (typeof window === 'undefined') return false
  const config = endpoint()
  if (!config) return false
  const distinctId = anonymousSession()
  if (!distinctId) return false
  const safe = safeProperties(details)
  const exception =
    event === '$exception'
      ? {
          $exception_list: [
            {
              type: 'PlaylistOperationError',
              value: [safe.service, safe.phase, safe.outcome].join(' / '),
              mechanism: { type: 'generic', handled: true },
            },
          ],
        }
      : {}
  const body = {
    api_key: config.key,
    event,
    distinct_id: distinctId,
    timestamp: new Date().toISOString(),
    properties: {
      $process_person_profile: false,
      $geoip_disable: true,
      app: 'pass-the-set',
      ...safe,
      ...exception,
    },
  }
  try {
    const response = await fetch(config.url, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    })
    return response.ok
  } catch {
    return false
  }
}
