import { useSyncExternalStore } from 'react'
import { onOperation, report } from '../../engine/operations'
import { deliver } from '../analytics'

const enabled =
  import.meta.env.VITE_PRIVATE_MONITORING === '1' &&
  !!import.meta.env.VITE_POSTHOG_KEY &&
  !!import.meta.env.VITE_POSTHOG_HOST
let entries: string[] = []
const updates = new Set<() => void>()
const labels = {
  rate_limit: 'Rate limited',
  quota: 'Quota exhausted',
  server: 'Service error',
  network: 'Connection error',
  denied: 'Access denied',
  invalid: 'Check failed',
  unconfirmed: 'Verification needed',
  recovered: 'Recovered',
  complete: 'Verified',
}
let delivery = 'Checking anonymous reporting…'
async function capture(...args: Parameters<typeof deliver>) {
  const accepted = await deliver(...args)
  delivery = accepted
    ? 'PostHog accepted the last anonymous status. Names, IDs and music stay private.'
    : 'PostHog delivery unconfirmed. Check recent activity in this tab.'
  updates.forEach((update) => update())
}
export function startMonitoring() {
  if (enabled) capture('monitoring_ready', { service: 'Local', phase: 'runtime', outcome: 'complete' })
  const sent = new Map<string, number>()
  onOperation(({ service, phase, outcome, delay, retry }) => {
    const wait = delay > 0 ? ' · ' + (retry ? 'Retry in ' : 'Wait ') + Math.ceil(delay / 1000) + 's' : ''
    const message = [new Date().toLocaleTimeString(), service, phase, labels[outcome]].join(' · ') + wait
    entries = [message, ...entries].slice(0, 20)
    updates.forEach((update) => update())
    if (!enabled) return
    const backoff = !delay ? 'none' : delay < 5000 ? 'under_5s' : delay <= 30000 ? '5_to_30s' : 'over_30s'
    const key = [service, phase, outcome, retry, backoff].join('/')
    const now = Date.now()
    if (now - (sent.get(key) ?? 0) < 30000) return
    sent.set(key, now)
    const details = { service, phase, outcome, retry, backoff }
    capture(
      outcome === 'complete'
        ? 'sync_verified'
        : outcome === 'recovered'
          ? 'provider_recovered'
          : 'provider_incident',
      details,
    )
    if (
      phase === 'runtime' ||
      outcome === 'unconfirmed' ||
      outcome === 'quota' ||
      (!retry && ['server', 'network'].includes(outcome))
    )
      capture('$exception', details)
  })
  window.addEventListener('error', () => report('Local', 'runtime', 'invalid'))
  window.addEventListener('unhandledrejection', () => report('Local', 'runtime', 'invalid'))
}
function subscribe(update: () => void) {
  updates.add(update)
  return () => {
    updates.delete(update)
  }
}
export function Diagnostics() {
  const events = useSyncExternalStore(subscribe, () => entries)
  const deliveryStatus = useSyncExternalStore(subscribe, () => delivery)
  if (!enabled && !events.length) return null
  return (
    <section className="cleanup" aria-label="Connection diagnostics">
      <b>Connection diagnostics</b>
      <p>{events[0] ?? 'No issues reported in this tab.'}</p>
      {events.length > 1 && (
        <details>
          <summary>Recent checks</summary>
          {events.slice(1).map((e, i) => (
            <small key={i}>{e}</small>
          ))}
        </details>
      )}
      <small>{enabled ? deliveryStatus : 'Visible only in this tab.'}</small>
    </section>
  )
}
