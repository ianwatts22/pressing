import { useSyncExternalStore } from 'react'
import { type Priority, priorities } from '../../engine/consolidatePreferences'

const key = 'pts.editionSettings'
const defaults = { priority: 'deluxe' as Priority, compareExplicit: true, temporary: false }
type Settings = typeof defaults

function read(): Settings {
  if (typeof window === 'undefined') return defaults
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (
      stored &&
      typeof stored.priority === 'string' &&
      Object.hasOwn(priorities, stored.priority) &&
      typeof stored.compareExplicit === 'boolean'
    )
      return { priority: stored.priority, compareExplicit: stored.compareExplicit, temporary: false }
  } catch {
    return { ...defaults, temporary: true }
  }
  return defaults
}

let current = read()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const useEditionSettings = () =>
  useSyncExternalStore(
    subscribe,
    () => current,
    () => defaults,
  )

function save({ priority, compareExplicit }: Settings) {
  current = { priority, compareExplicit, temporary: false }
  try {
    localStorage.setItem(key, JSON.stringify({ priority, compareExplicit }))
  } catch {
    current.temporary = true
  }
  listeners.forEach((listener) => listener())
}

export function EditionSettings() {
  const settings = useEditionSettings()
  return (
    <details className="cleanup">
      <summary>
        Release preferences · {priorities[settings.priority]}
        {settings.compareExplicit && ' · Compare explicit edits'}
      </summary>
      <label>
        When you’ve saved multiple copies
        <select
          value={settings.priority}
          onChange={(e) => save({ ...settings, priority: e.target.value as Priority })}
        >
          {Object.entries(priorities).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Clean and explicit versions
        <select
          value={String(settings.compareExplicit)}
          onChange={(e) => save({ ...settings, compareExplicit: e.target.value === 'true' })}
        >
          <option value="true">Show explicit alternatives for review</option>
          <option value="false">Keep the same rating</option>
        </select>
      </label>
      <p>
        We suggest saved copies first. Among them, albums come before singles unless you prefer fewer playlist
        changes. Different edits stay separate. Your choices affect this preview only.
      </p>
      <small>
        {settings.temporary ? 'Settings last until this tab reloads.' : 'Settings saved in this browser.'}
      </small>
    </details>
  )
}
