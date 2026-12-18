import { useState, useEffect, useRef } from 'react'
import { pairProviders, type Access, type Binding } from '../../engine/pairProviders'
import { governSearch } from '../../engine/searchGate'
import { dailyCommand } from './dailyClient'
import { authorizeSpotify, pairGrant } from './auth'
import { anchorFor, type Lists } from '../../engine/pairSync'

type Preview = {
  backlog: number
  reasons: Record<string, number>
  deferred: number
  retryAt: number
  toApple: number
  toSpotify: number
  held: number
  repeats: number
  appleVisibility: string
  public: boolean
  owner: string
}
const pendingKey = 'pts.pendingPair'
type Pending = {
  binding: Binding
  cadence: string
  owner: string
  appleVisibility: string
  public: boolean
  anchor: Awaited<ReturnType<typeof anchorFor>>
  expires: number
}
export function PairPanel({
  binding,
  access,
  lists,
  client,
}: {
  binding: Binding
  access: Access
  lists: Lists
  client: string
}) {
  const [cadence, setCadence] = useState('daily')
  async function authorize(preview: Preview) {
    const pending: Pending = {
      binding,
      cadence,
      owner: preview.owner,
      public: preview.public,
      appleVisibility: preview.appleVisibility,
      anchor: await anchorFor(lists),
      expires: Date.now() + 1800000,
    }
    sessionStorage.setItem(pendingKey, JSON.stringify(pending))
    sessionStorage.setItem('pts.discovery', '1')
    await authorizeSpotify(client, false, undefined, false, preview.public ? 'public' : 'private')
  }
  const [preview, setPreview] = useState<Preview>()
  const [message, note] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  async function verify() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    note('Verifying both catalogs…')
    try {
      const signal = controller.signal
      const budget = await dailyCommand('pairBudget')
      let available = Math.floor(budget.remaining / 2)
      governSearch(signal, {
        claim: async () =>
          available-- > 0
            ? dailyCommand('search')
            : {
                ok: false,
                reason: 'budget',
                waitMs: Math.max(1000, budget.resetAt - Date.now()),
              },
        block: (ms) => dailyCommand('searchPause', { delay: String(ms) }),
      })
      const provider = pairProviders(binding, access, signal)
      const owners = await provider.owners()
      const { additions, reasons, held, repeats, deferred, retryAt, backlog } = await provider.plan(lists)
      setPreview({
        backlog,
        reasons,
        toApple: additions.apple.length,
        toSpotify: additions.spotify.length,
        held,
        repeats,
        deferred,
        retryAt,
        ...owners,
      })
      note('')
    } catch (e) {
      note(
        e instanceof Error && /^(Spotify did|Apple Music did|Our Spotify|Spotify searches)/.test(e.message)
          ? e.message
          : 'Verification incomplete. No changes made.',
      )
    } finally {
      active.current = null
    }
  }
  return (
    <div>
      {preview ? (
        <>
          <p>
            Verified · +{preview.toApple} Apple Music ({preview.appleVisibility}) · +{preview.toSpotify}{' '}
            Spotify {preview.public ? '(public)' : '(private)'}
          </p>
          <p>
            {preview.held} for review · {preview.repeats} covered repeats
          </p>
          {preview.backlog > 0 && <p>{preview.backlog} left for later batches</p>}
          {preview.deferred > 0 && (
            <p>
              {preview.deferred} held for the worker to check · preview budget refresh{' '}
              {new Date(preview.retryAt).toLocaleString()}
            </p>
          )}
          {preview.held > 0 && (
            <details>
              <summary>Why tracks were held</summary>
              {Object.entries(preview.reasons).map(([reason, n]) => (
                <p key={reason}>
                  {reason} · {n}
                </p>
              ))}
            </details>
          )}
          <p>Keep both covers and existing order. Append only.</p>
          <select aria-label="Sync frequency" value={cadence} onChange={(e) => setCadence(e.target.value)}>
            <Frequencies />
          </select>
          <button onClick={() => void authorize(preview).catch(() => note('Reconnect to continue.'))}>
            Connect for two-way sync
          </button>
        </>
      ) : (
        <button className="light" disabled={!!active.current} onClick={() => void verify()}>
          Preview merge
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  )
}

function Frequencies() {
  return (
    <>
      <option value="daily">Daily</option>
      <option value="weekly">Weekly</option>
      <option value="manual">Manual</option>
    </>
  )
}
export type Linked = {
  id: string
  apple: string
  spotify: string
  cadence: string
  phase: string
  addedApple: number
  addedSpotify: number
  held: number
  deferred: number
  checked: number
}
type Playlist = { id: string; name: string }
function pendingPair(): Pending | null {
  try {
    const pending = JSON.parse(sessionStorage.getItem(pendingKey) ?? 'null')
    if (pending?.expires > Date.now()) return pending
  } catch {
    /* No saved setup */
  }
  return null
}
export function PairControls({
  client,
  apple,
  sources,
  targets,
  linked = [],
  onLinked,
  unavailable,
  setUnavailable,
}: {
  client: string
  apple: string
  sources: Playlist[]
  targets: Playlist[]
  linked?: Linked[]
  onLinked: (rows: Linked[]) => void
  unavailable: boolean
  setUnavailable: (failed: boolean) => void
}) {
  const [pending, setPending] = useState(pendingPair)
  const [message, note] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!client) return
    let stopped = false,
      timer: number | undefined
    async function load() {
      try {
        const rows = await dailyCommand('pairs')
        if (stopped) return
        if (!Array.isArray(rows)) throw Error()
        setUnavailable(false)
        onLinked(rows)
        if (rows.some((r) => r.phase === 'checking')) timer = window.setTimeout(load, 10000)
      } catch {
        if (!stopped) setUnavailable(true)
      }
    }
    void load()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [client, revision, onLinked, setUnavailable])
  function clear() {
    sessionStorage.removeItem(pendingKey)
    setPending(null)
  }
  async function act(action: () => Promise<unknown>) {
    setBusy(true)
    note('')
    try {
      if (!(await action())) throw Error()
    } catch {
      note('Could not confirm the request. Check the pair status before retrying.')
    } finally {
      refresh((n) => n + 1)
      setBusy(false)
    }
  }
  async function link() {
    if (!pending || pending.expires < Date.now() || !apple) throw Error()
    const { binding, owner, public: visible, cadence, anchor } = pending
    if (
      !sources.some((s) => s.id === binding.spotify && s.name === binding.spotifyName) ||
      !targets.some((a) => a.id === binding.apple && a.name === binding.appleName)
    )
      throw Error()
    const grant = await pairGrant(await dailyCommand('key'), client, apple, {
      binding,
      owner,
      public: visible,
      appleVisibility: pending.appleVisibility,
    })
    const result = await dailyCommand('link', {
      source: binding.apple,
      target: binding.spotify,
      cadence,
      anchor,
      grant,
    })
    if (result) clear()
    return result
  }
  if (!pending && !linked.length && !message && !unavailable) return null
  return (
    <section className="suggestions">
      <h2>Linked playlists</h2>
      {pending && (
        <div>
          <strong>
            {pending.binding.appleName} ↔ {pending.binding.spotifyName}
          </strong>
          <p>
            {pending.cadence} · Apple Music {pending.appleVisibility} · Spotify{' '}
            {pending.public ? 'public' : 'private'} · verified additions only. Keep both covers and order.
            Convex saves encrypted connections.
          </p>
          {apple ? (
            <button disabled={busy || unavailable} onClick={() => void act(link)}>
              Start two-way sync
            </button>
          ) : (
            <p>Connect Apple Music below to finish.</p>
          )}
          <button disabled={busy} className="light" onClick={clear}>
            Cancel
          </button>
        </div>
      )}
      {linked.map((row) => {
        const control = (operation: string) =>
          void act(() => dailyCommand('pairControl', { id: row.id, operation }))
        const name =
          targets.find((t) => t.id === row.apple)?.name ??
          sources.find((s) => s.id === row.spotify)?.name ??
          'Pair ' + row.spotify.slice(-5)
        return (
          <div className="pairRow" key={row.id}>
            <div>
              <strong>{name}</strong>
              <p>
                {row.phase === 'pending'
                  ? 'Write unconfirmed. Check both playlists before reconnecting.'
                  : row.phase === 'changed'
                    ? 'Playlist changed. Disconnect and compare again.'
                    : row.phase}
              </p>
              {row.checked > 0 && (
                <p>
                  {new Date(row.checked).toLocaleString()} · +{row.addedApple} Apple · +{row.addedSpotify}{' '}
                  Spotify · {row.held} for review · {row.deferred} waiting
                </p>
              )}
            </div>
            <div>
              <select
                aria-label={'Frequency for ' + name}
                disabled={busy || unavailable}
                value={row.cadence}
                onChange={(e) => control(e.target.value)}
              >
                <Frequencies />
              </select>
              <button
                disabled={busy || unavailable || ['pending', 'checking', 'changed'].includes(row.phase)}
                onClick={() => control('sync')}
              >
                Sync now
              </button>
              <button disabled={busy || unavailable} className="light" onClick={() => control('disconnect')}>
                Disconnect
              </button>
            </div>
          </div>
        )
      })}
      {message && <p role="status">{message}</p>}
      {unavailable && <p role="status">Linked playlists unavailable.</p>}
      {unavailable && (
        <button
          className="light"
          onClick={() => {
            refresh((n) => n + 1)
          }}
        >
          Try again
        </button>
      )}
    </section>
  )
}
