import { useEffect, useState } from 'react'
import { holdSummary } from '../engine/holdReasons'
import { ConvexError } from 'convex/values'
import { useAction, useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { History, RefreshCw } from 'lucide-react'
import { api } from '../convex/_generated/api'
import { Modal } from './parts'

type Row = FunctionReturnType<typeof api.users.syncList>[number]
type Entry = NonNullable<Row['latest']>
const providers = { apple: 'Apple Music', spotify: 'Spotify' }
const feedback = {
  busy: 'Another check is running. Try again when it finishes.',
  recent: 'Wait five minutes between manual checks.',
  cooldown: 'Waiting for the service to allow more requests.',
  paused: 'Resolve this pause before syncing again.',
  started: '',
}
const runLabels = {
  inspect: 'Read-only review',
  resume: 'Resume check',
  keepOrder: 'Keep current order',
  reconcile: 'Playlist comparison',
  verify: 'Readback',
  manual: 'Manual',
  initial: 'First sync',
  scheduled: 'Scheduled',
  retry: 'Catalog retry',
  backlog: 'Continued',
  matcher: 'Updated matching',
}
function date(time: number) {
  return new Date(time).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
function outcome(entry: Entry) {
  const updates = [
    entry.addedApple && '+' + entry.addedApple + ' Apple Music',
    entry.addedSpotify && '+' + entry.addedSpotify + ' Spotify',
  ].filter(Boolean)
  const state: Record<string, string> = {
    restored:
      entry.trigger === 'keepOrder'
        ? 'Order accepted'
        : entry.trigger === 'resume'
          ? 'Sync resumed'
          : 'Original order restored',
    changed: 'Paused for changes',
    pending: 'Write unconfirmed',
    cooldown: 'Service limit',
    failed: 'Check failed',
    reconnect: 'Reconnect required',
  }
  if (state[entry.outcome]) updates.push(state[entry.outcome]!)
  return updates.join(' · ') || 'No additions'
}

function HeldTracks({ row }: { row: Row }) {
  const fetchReport = useAction(api.pairRunner.heldTracks)
  const [report, setReport] = useState<FunctionReturnType<typeof api.pairRunner.heldTracks>>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [limit, setLimit] = useState(10)
  async function load() {
    if (!row.pairId || loading) return
    setLoading(true)
    setError('')
    try {
      setReport(await fetchReport({ id: row.pairId, checked: row.checked }))
    } catch (e) {
      const code = e instanceof ConvexError ? e.data?.code : ''
      setError(
        code === 'changed'
          ? 'The last check is out of date. Run Sync now to refresh it.'
          : code === 'cooldown'
            ? 'This check is temporarily limited. Try again later.'
            : code === 'busy'
              ? 'A check is running. Try again when it finishes.'
              : code === 'reconnect'
                ? 'Reconnect your music accounts to see these tracks.'
                : 'Couldn’t load tracks. Try again later.',
      )
    } finally {
      setLoading(false)
    }
  }
  if (!report)
    return (
      <>
        <button type="button" className="bare" disabled={loading} onClick={() => void load()}>
          {loading ? 'Checking playlists…' : 'Show held tracks'}
        </button>
        {error && <p role="alert">{error}</p>}
      </>
    )
  return (
    <div className="heldTracks">
      {report.total > report.rows.length && (
        <small>
          First {report.rows.length} of {report.total} entries available.
        </small>
      )}
      {report.rows.slice(0, limit).map((track) => (
        <div className="activityItem" key={track.from + track.position}>
          <div>
            <small>
              {providers[track.from]} · #{track.position}
            </small>
            <strong>{track.title || 'Unknown track'}</strong>
            <small>{[track.artist, track.album].filter(Boolean).join(' · ')}</small>
            {track.reason}
          </div>
        </div>
      ))}
      {report.rows.length > limit && (
        <button className="bare" type="button" onClick={() => setLimit((n) => n + 10)}>
          {limit === 0 ? 'Show held tracks' : 'Show more'}
        </button>
      )}
      {limit > 0 && (
        <button className="bare" type="button" onClick={() => setLimit(0)}>
          Collapse list
        </button>
      )}
    </div>
  )
}

// Holds the height of the earlier checks so the dialog doesn't move when they arrive.
function EarlierChecks({ count }: { count: number }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 8000)
    return () => window.clearTimeout(timer)
  }, [])
  return Array.from({ length: count }, (_, i) => (
    <div className="activityItem activityPending" key={i} aria-hidden={i > 0}>
      <div>
        <strong role={i ? undefined : 'status'}>
          {i ? '\u00a0' : slow ? 'Still loading. Check your connection.' : 'Loading earlier checks…'}
        </strong>
        <small>&nbsp;</small>
      </div>
    </div>
  ))
}

// Everything but the earlier checks and request counts comes with the row. history is undefined until it loads.
export function ActivityDetails({
  row,
  history,
  children,
}: {
  row: Row
  history?: FunctionReturnType<typeof api.users.syncHistory>
  children?: React.ReactNode
}) {
  const summary = holdSummary(row.holds ?? [])
  const latest = row.latest
  const checks: Entry[] = history ?? (latest ? [latest] : [])
  const coverage = row.coverage
  return (
    <div className="syncActivity">
      {coverage && (
        <>
          <h3>
            {coverage.shared} {coverage.shared === 1 ? 'match' : 'matches'} across both playlists
          </h3>
          {(['apple', 'spotify'] as const).map((side) => {
            const repeats = side === 'apple' ? coverage.appleRepeats : coverage.spotifyRepeats
            return (
              <div key={side} className="activityItem">
                <span>{providers[side]}</span>
                <b>
                  {coverage[side]} entries
                  {repeats ? ' · ' + repeats + (repeats === 1 ? ' repeat' : ' repeats') : ''}
                </b>
              </div>
            )
          })}
          {coverage.codeOnly ? (
            <p>
              {coverage.codeOnly} more{' '}
              {coverage.codeOnly === 1 ? 'pair shares a recording code' : 'pairs share recording codes'}, but
              other details differ. These are held for review.
            </p>
          ) : (
            !!row.held && (
              <p>
                Some held tracks may already be on both playlists under different credits or recording codes.
              </p>
            )
          )}
        </>
      )}
      {row.state === 'changed' && (
        <>
          <h3>Sync paused</h3>
          {row.changes?.map((c) => (
            <p key={c.side}>
              {providers[c.side]} ·{' '}
              {
                {
                  reordered: 'Same entries in a different order',
                  shorter: c.before - c.now + ' fewer entries',
                  edited: 'Playlist contents changed',
                  added: c.now - c.before + ' more entries',
                  unknown: 'Previous order unavailable',
                }[c.kind]
              }
            </p>
          ))}
          {row.reviewedGeneration !== undefined ? (
            <p>
              Only the order changed. Keep each playlist in its current order and resume additions. No tracks
              will move.
            </p>
          ) : latest?.outcome === 'restored' ? (
            <p>
              {row.checked
                ? 'Both playlists match the last confirmed order. Resume to use your previous schedule.'
                : 'Both playlists match the original preview. Confirm the original sync to schedule the first check.'}
            </p>
          ) : latest?.outcome === 'failed' ? (
            <p>The review failed. Check again when your connection is stable.</p>
          ) : latest?.outcome === 'reconnect' ? (
            <p>Reconnect your music account before checking again.</p>
          ) : latest?.outcome === 'cooldown' ? (
            <p>Wait for the service limit to reset before checking again.</p>
          ) : !row.changes?.length ? (
            <p>We couldn’t verify the original playlists. Check their ownership and sharing settings.</p>
          ) : row.checked > 0 && row.changes.every((c) => c.kind === 'reordered') ? (
            <p>
              Only the order changed. Choose Check changes to review it. You can keep the new order without
              moving any tracks.
            </p>
          ) : (
            <p>No removals were copied. Restore the original tracks and order, then check again.</p>
          )}
          {latest?.trigger === 'inspect' || latest?.trigger === 'resume' ? (
            <p>Last review · {outcome(latest)}</p>
          ) : null}
        </>
      )}
      {row.state === 'pending' && (
        <>
          <p>Sync is paused to avoid duplicates. Verify only checks both playlists without adding tracks.</p>
          {latest?.outcome === 'reconnect' && <p>Reconnect your music account to verify this change.</p>}
          {latest?.outcome === 'cooldown' && <p>Verification is waiting for the service limit to reset.</p>}
          {latest?.outcome === 'failed' && <p>Verification failed. Your playlist is still paused.</p>}
          {row.verification && (
            <p>
              {
                {
                  unchanged: 'The addition hasn’t appeared yet.',
                  prefix: 'The tracks, their order, or their details changed during verification.',
                  mismatch: 'The new entries don’t match the requested versions.',
                  aligned:
                    'The new track matches the other playlist. The original request is missing, so sync is still paused.',
                  alternate:
                    'The new track matches a recording on a different release. Sync is still paused.',
                  unplayable: 'The new entry isn’t playable.',
                  noCode: 'The new entry has no recording code to check.',
                  unpaired: 'No recording code matches the new track on the other service.',
                  repeated: 'More than one entry could be the added track.',
                  edition: 'The recording code matches, but the edition needs review.',
                  unavailable: 'We couldn’t confirm exactly which tracks were added.',
                }[row.verification]
              }
            </p>
          )}
        </>
      )}
      {row.state === 'reconnect' && <p>Check your music connections before retrying.</p>}
      {row.holds?.length ? (
        <>
          <h3>
            {row.held} {row.held === 1 ? 'entry' : 'entries'} held back
          </h3>
          {summary.overlap > 0 && (
            <p>
              {summary.overlap} possible {summary.overlap === 1 ? 'overlap' : 'overlaps'}. A song can count
              once on each service.
            </p>
          )}
          {summary.incomplete > 0 && <p>{summary.incomplete} with incomplete track details</p>}
          {summary.catalog > 0 && <p>{summary.catalog} without a verified catalog match</p>}
          {children}
          <details>
            <summary>Reasons by destination</summary>
            {(['apple', 'spotify'] as const).map((side) => {
              const items = row.holds!.filter((h) => h.side === side)
              if (!items.length) return null
              return (
                <div key={side}>
                  <strong>To {providers[side]}</strong>
                  {items.map((item) => (
                    <div className="activityItem" key={item.reason}>
                      <span>{item.reason}</span>
                      <b>{item.count}</b>
                    </div>
                  ))}
                </div>
              )
            })}
          </details>
        </>
      ) : null}
      {row.waiting ? <p>{row.waiting} still queued for matching.</p> : null}
      {row.cadence !== 'paused' && row.cadence !== 'manual' && row.recheckAt && (
        <p>Incomplete results get another check on or after {date(row.recheckAt)}.</p>
      )}
      {row.retryAt && row.retryAt > Date.now() && <p>Service requests paused until {date(row.retryAt)}.</p>}
      <h3>Recent checks</h3>
      {!latest && <p>History starts with the next check.</p>}
      {checks.map((entry, i) => (
        <div className="activityItem" key={i}>
          <div>
            <strong>{outcome(entry)}</strong>
            <small>
              {runLabels[entry.trigger]} · {date(entry.at)}
            </small>
          </div>
          {entry.held > 0 && <small>{entry.held} held</small>}
        </div>
      ))}
      {!history && !!latest && <EarlierChecks count={(row.recorded ?? 1) - 1} />}
      {latest && (
        <details>
          <summary>Last check details</summary>
          {!history && <p>Loading…</p>}
          {history?.[0]?.requests.map((r) => (
            <div className="activityItem" key={r.provider + r.endpoint}>
              <span>
                {r.provider} · {r.endpoint}
              </span>
              <b>{r.count}</b>
            </div>
          ))}
          {history?.[0]?.incidents.map((r, i) => (
            <p key={i}>
              {r.provider} · {r.status ?? 'Offline'} · {r.reason.replace('_', ' ')}
            </p>
          ))}
        </details>
      )}
    </div>
  )
}

type Cadence = 'weekly' | 'daily' | 'manual'
function Schedule({ row, checking }: { row: Row; checking: boolean }) {
  const change = useMutation(api.users.schedule)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const previous = row.cadence
  const id = row.pairId
  if (
    !id ||
    !['daily', 'weekly', 'manual'].includes(previous) ||
    row.state === 'reconnect' ||
    row.state === 'interrupted' ||
    (!row.checked && row.state === 'ready')
  )
    return null
  async function update(value: Cadence) {
    if (!id || checking || saving || previous === value) return
    setSaving(true)
    setError('')
    try {
      if (!(await change({ id, previous: previous as Cadence, value })))
        setError('Sync changed. Try again once it finishes.')
    } catch {
      setError('Couldn’t change the schedule. Try again.')
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <label className="activityItem pairSchedule">
        <span>
          Check for additions
          {previous === 'manual' ? (
            <small>Only when you choose Sync now</small>
          ) : row.nextCheck ? (
            <small>Next check around {date(row.nextCheck)}</small>
          ) : null}
        </span>
        <select
          value={previous}
          disabled={checking || saving}
          onChange={(event) => void update(event.currentTarget.value as Cadence)}
        >
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
          <option value="manual">Manual</option>
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
    </>
  )
}

export function SyncActivity({ row, checking }: { row: Row; checking: boolean }) {
  const sync = useMutation(api.users.syncNow)
  const [open, setOpen] = useState(false)
  const history = useQuery(api.users.syncHistory, open && row.pairId ? { id: row.pairId } : 'skip')
  const [starting, setStarting] = useState(false)
  const [message, setMessage] = useState('')
  const paused = ['pending', 'changed'].includes(row.state)
  const review =
    row.state !== 'changed'
      ? undefined
      : row.reviewedGeneration !== undefined
        ? 'keepOrder'
        : row.latest?.outcome === 'restored'
          ? 'resume'
          : 'inspect'
  async function start(checkOnly = false) {
    if (starting || checking || !row.pairId) return
    setStarting(true)
    setMessage('')
    try {
      setMessage(
        feedback[
          await sync({
            id: row.pairId,
            verify: row.state === 'pending',
            review: checkOnly ? 'inspect' : review,
            reviewedGeneration: checkOnly ? undefined : row.reviewedGeneration,
          })
        ],
      )
    } catch {
      setMessage('Couldn’t start a check. Refresh and try again.')
    } finally {
      setStarting(false)
    }
  }
  return (
    <div className="syncActions">
      <button type="button" className="bare" onClick={() => setOpen(true)}>
        <History size={16} /> {paused ? 'View pause' : 'Activity'}
      </button>
      {(review === 'keepOrder' || review === 'resume') && (
        <button
          type="button"
          className="bare"
          disabled={checking || starting}
          onClick={() => void start(true)}
        >
          Check changes
        </button>
      )}
      <button type="button" disabled={checking || starting} onClick={() => void start()}>
        <RefreshCw size={15} />{' '}
        {checking || starting
          ? 'Checking…'
          : review === 'keepOrder'
            ? 'Keep order & resume'
            : review === 'inspect'
              ? 'Check changes'
              : review === 'resume'
                ? row.checked
                  ? 'Resume sync'
                  : 'Confirm original sync'
                : row.state === 'pending'
                  ? 'Verify only'
                  : 'Sync now'}
      </button>
      {message && <small role="status">{message}</small>}
      {open && (
        <Modal title={row.name} close={() => setOpen(false)}>
          <Schedule row={row} checking={checking} />
          <ActivityDetails row={row} history={history}>
            {row.pairId && !checking && !row.waiting && row.coverage && (
              <HeldTracks key={row.pairId + ':' + row.checked} row={row} />
            )}
          </ActivityDetails>
        </Modal>
      )}
    </div>
  )
}
