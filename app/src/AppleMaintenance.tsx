import { useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { CalendarDays } from 'lucide-react'
import { api } from '../convex/_generated/api'
import type { CleanupEvent } from '../convex/maintenanceData'

function when(time: number) {
  return new Date(time).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function findings(event: CleanupEvent) {
  const { newDuplicates, newCompilations, duplicates, compilations, items, remaining, partial } = event
  if (event.kind === 'scan' || event.kind === 'weekly') {
    const counts = [
      duplicates !== undefined && duplicates + ' duplicate ' + (duplicates === 1 ? 'group' : 'groups'),
      compilations !== undefined &&
        compilations + ' compilation ' + (compilations === 1 ? 'track' : 'tracks'),
      newDuplicates && newDuplicates + ' new duplicate ' + (newDuplicates === 1 ? 'group' : 'groups'),
      newCompilations && newCompilations + ' new compilation ' + (newCompilations === 1 ? 'track' : 'tracks'),
      partial && 'Partial scan',
    ]
    return counts.filter(Boolean).join(' · ')
  }
  if (event.kind === 'partial')
    return remaining === undefined
      ? 'Recheck your library'
      : remaining + (remaining === 1 ? ' old copy left' : ' old copies left')
  if (event.kind === 'failed') return 'Try a manual scan'
  return items !== undefined ? items + (items === 1 ? ' track' : ' tracks') : ''
}

const labels = {
  weekly: 'Weekly scan',
  scan: 'Manual scan',
  ready: 'Ready for manual removal',
  partial: 'Removal incomplete',
  done: 'Cleanup verified',
  paused: 'Preparation paused',
  blocked: 'Verification blocked',
  failed: 'Weekly scan failed',
}

export function AppleMaintenance({ expanded = false }: { expanded?: boolean }) {
  const status = useQuery(api.maintenance.status, {})
  const reset = useMutation(api.users.resetKeptEditions)
  const [resetting, setResetting] = useState(false)
  const [resetError, setResetError] = useState(false)
  const configure = useMutation(api.maintenance.configure)
  const [updating, setUpdating] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!status) return null
  const { enabled, running, next, history } = status
  async function toggle() {
    setUpdating(true)
    setFailed(false)
    try {
      await configure({ enabled: !enabled })
    } catch {
      setFailed(true)
    } finally {
      setUpdating(false)
    }
  }
  return (
    <section className="appleSchedule" aria-label="Library maintenance">
      <div className="weeklySetting">
        <CalendarDays size={20} aria-hidden />
        <div>
          <strong>Weekly Apple Music scan</strong>
          <small>
            {running
              ? 'Scan in progress'
              : enabled && next
                ? 'Next scan · ' +
                  new Date(next).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                : 'Check for duplicates and compilation tracks'}{' '}
            · Read only
          </small>
        </div>
        <button
          role="switch"
          aria-label="Weekly Apple Music scan"
          aria-checked={enabled}
          disabled={updating}
          onClick={toggle}
        >
          <span />
        </button>
      </div>
      {failed && <p role="alert">Couldn’t change your schedule. Try again.</p>}
      {!!status.kept && (
        <details>
          <summary>Kept copies · {status.kept}</summary>
          <p>
            These editions stay out of cleanup plans. Resetting applies to your next scan. The current plan
            stays the same.
          </p>
          <button
            disabled={resetting}
            onClick={async () => {
              setResetting(true)
              setResetError(false)
              try {
                await reset({})
              } catch {
                setResetError(true)
              } finally {
                setResetting(false)
              }
            }}
          >
            Reset kept copies
          </button>
          {resetError && <p role="alert">Try again once the current check finishes.</p>}
        </details>
      )}
      <details open={expanded}>
        <summary>Cleanup history {history.length > 0 && <span>· {history.length}</span>}</summary>
        {!history.length ? (
          <p>Your scans and cleanup results will appear here.</p>
        ) : (
          <ul>
            {history.map((event, i) => (
              <li key={i}>
                <div>
                  <strong>{labels[event.kind]}</strong>
                  <time dateTime={new Date(event.at).toISOString()}>{when(event.at)}</time>
                </div>
                <small>{findings(event)}</small>
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  )
}
