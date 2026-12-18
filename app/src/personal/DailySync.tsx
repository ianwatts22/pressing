import { recordingGaps } from '../../engine/syncHealth'
import { Header } from './Header'
import { Platforms } from './Dashboard'
import { dailyCommand as call } from './dailyClient'
import { useState, useEffect } from 'react'
import { RefreshCw, CalendarClock } from 'lucide-react'
import {
  appleDetails,
  applePlaylists,
  appleTracks,
  createReadSession,
  getMarket,
  sharedTracks,
} from '../../engine/readers'
import type { SyncDiagnostics } from '../../engine/syncDiagnostics'
import { startingPlaylist } from '../../engine/sync'
import { authorizeSpotify, encryptedGrant } from './auth'

type State = {
  enabled: boolean
  running: boolean
  target: string
  checkedAt: number
  held: number
  size: number
  coverage?: {
    at: number
    apple: number
    spotify: number
    matched: number
    repeats?: number[]
    appleSeconds: number
    spotifySeconds: number
    planned: number
    reasons: { label: string; positions: number[] }[]
  }
  added: number
  outcome: string
  retryAt: number
  spotifyPauseUntil?: number
  budgetResetAt?: number
  recoveryAt?: number
  recentRuns?: SyncDiagnostics[]
  pending: boolean
}
type Props = {
  compact?: (state: Pick<State, 'target' | 'retryAt'> | null) => void
  client: string
  developer: string
  spotify: boolean
  apple: string
  busy: string
  error: string
  connect: () => void
  ready: boolean
}
const labels: Record<string, string> = {
  connected: 'Connected. Existing tracks have not been transferred.',
  preview: 'Preview only. Neither playlist was changed.',
  unchanged: 'No new Apple tracks.',
  verified: 'Spotify checked.',
  reconnect: 'Check your connections. Reconnect to continue.',
  failed: 'Check failed. No progress was saved. Try again.',
  stale: 'Playlist changed since preview. Repair skipped. Daily additions remain on.',
  changed: 'The playlist changed unexpectedly. Review before resuming.',
  batch:
    'Over 25 new tracks. Disconnect, review and apply additions in Playlist preview, then reconnect to start from that point.',
  cooldown: 'Sync paused until the next retry.',
  budget: 'Daily sync paused at the app request limit.',
  unconfirmed: 'Spotify did not confirm the write. Check the destination before reconnecting.',
  paused: 'Daily sync is paused.',
  interrupted: 'The last run was interrupted. Check the playlist.',
  different: 'The shared Apple playlist differs from your library. Wait for Apple to update and retry.',
  conflict: 'Another pair or an unresolved run is registered. Check status first.',
  invalid: 'Verify your public, non-collaborative Spotify playlist named dial.',
  unavailable: 'Could not verify both playlists. Check the shared Apple link and Spotify access.',
  busy: 'A check is already running.',
}
const link = (id: string) => 'https://open.spotify.com/playlist/' + id
const length = (seconds: number) =>
  Math.floor(seconds / 3600) + 'h ' + Math.floor((seconds % 3600) / 60) + 'm'
const when = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    day: 'numeric',
  })
function Gaps({ state }: { state: State }) {
  const gaps = recordingGaps(state)
  if (!gaps) return null
  const repeats = state.coverage?.repeats ?? []
  if (!gaps.missing && !repeats.length) return null
  const { missing, queued, planned, review } = gaps
  return (
    <p className="coverageGaps">
      <strong>{missing} unmatched</strong>
      {repeats.length > 0 && (
        <span>
          {' '}
          · Already covered at repeat {repeats.length === 1 ? 'position' : 'positions'} {repeats.join(', ')}
        </span>
      )}
      {queued > 0 && <span> · {queued} queued</span>}
      {!queued && planned > 0 && <span> · {planned} proposed</span>}
      {review > 0 && review !== missing && <span> · {review} for review</span>}
    </p>
  )
}

export function DailySync({
  client,
  developer,
  spotify,
  apple,
  busy,
  error,
  connect,
  ready,
  compact,
}: Props) {
  const [state, show] = useState<State | null>()
  const [message, note] = useState('')
  const [working, work] = useState(false)
  const [target, change] = useState(() =>
    sessionStorage.getItem('pts.publicId') ? link(sessionStorage.getItem('pts.publicId')!) : '',
  )
  const [renew, setup] = useState(false)
  const id =
    /^https:\/\/open\.spotify\.com\/(?:intl-[a-zA-Z-]+\/)?playlist\/([A-Za-z0-9]{22})\/?(?:[?#].*)?$/.exec(
      target.trim(),
    )?.[1]
  const blocked = !!(busy || working || state?.running)
  const budgetUntil = state?.budgetResetAt ?? 0
  const retryAt = Math.max(state?.retryAt ?? 0, state?.spotifyPauseUntil ?? 0)
  const limited = budgetUntil > Date.now()
  useEffect(() => {
    if (compact && state !== undefined) compact(state ? { target: state.target, retryAt } : null)
  }, [compact, state, retryAt])
  const last = state?.recentRuns?.[0]
  const incident = last?.incidents.find(
    (i) => !i.retry && i.delayMs > 0 && i.at + i.delayMs === state?.retryAt,
  )
  const next = new Date()
  next.setUTCHours(16, 0, 0, 0)
  if (next.getTime() <= Date.now()) next.setUTCDate(next.getUTCDate() + 1)
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const result = await call('status')
        if (!active) return
        clearTimeout(timer)
        show(result)
        const now = Date.now()
        const resets = [result?.retryAt, result?.budgetResetAt, result?.spotifyPauseUntil].filter(
          (at) => at > now,
        )
        if (result?.recoveryAt) resets.push(Math.max(now + 4900, result.recoveryAt + 900))
        if (result?.running) timer = setTimeout(poll, 2500)
        else if (resets.length) {
          timer = setTimeout(poll, Math.min(86400000, Math.min(...resets) - now + 100))
        } else if (result?.enabled) {
          const nextRun = new Date()
          nextRun.setUTCHours(16, 0, 0, 0)
          if (nextRun.getTime() <= Date.now()) nextRun.setUTCDate(nextRun.getUTCDate() + 1)
          timer = setTimeout(poll, nextRun.getTime() - Date.now() + 60000)
        }
      } catch {
        if (active) note('Could not read the daily schedule. Refresh to retry.')
      }
    }
    const refresh = () => {
      if (document.visibilityState !== 'visible' || working) return
      clearTimeout(timer)
      void poll()
    }
    document.addEventListener('visibilitychange', refresh)
    if (!working) void poll()
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      active = false
      clearTimeout(timer)
    }
  }, [working])
  async function act(command: string) {
    if (blocked) return
    work(true)
    note('')
    try {
      if (command === 'login' && id) {
        sessionStorage.setItem('pts.publicId', id)
        await authorizeSpotify(client, true, id, true)
        return
      }
      if (command === 'enroll' && id && apple) {
        note('Verifying the shared Apple playlist and Spotify owner…')
        const session = createReadSession()
        const playlists = await applePlaylists(developer, apple, session, true)
        const matches = playlists.filter((p) => p.name.trim().toLowerCase() === 'dial')
        if (matches.length !== 1) {
          note('Expected one Apple playlist named dial.')
          return
        }
        const playlist = matches[0]!
        const details = await appleDetails(developer, apple, playlist.id, playlist.name, session)
        if (!details.sharedId) {
          note('Apple did not return a shared playlist ID. Your playlist visibility is unchanged.')
          return
        }
        const market = await getMarket(
          { Authorization: 'Bearer ' + developer, 'Music-User-Token': apple },
          session,
        )
        session.storefront = Promise.resolve(market)
        const source = await appleTracks(developer, apple, playlist.id, () => {}, session)
        if (!source.tracks.length || source.skipped || source.degradedCatalog) {
          note('Apple did not return a complete playlist.')
          return
        }
        const shared = await sharedTracks(developer, market, details.sharedId, AbortSignal.timeout(90000))
        const library = source.tracks
        if (!startingPlaylist(library, shared)) {
          note(
            `Apple returned ${library.length} library entries and ${shared.length} shared entries. ${library.filter((t, i) => shared[i]?.id !== t.id).length} positions differ. Wait for Apple to update and retry.`,
          )
          return
        }
        const bytes = new TextEncoder().encode(JSON.stringify(shared.map((t) => t.id)))
        const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) =>
          x.toString(16).padStart(2, '0'),
        ).join('')
        const grant = await encryptedGrant(client, await call('key'))
        const result = await call(command, {
          source: details.sharedId,
          target: id,
          market,
          fingerprint,
          grant,
        })
        if (result === 'connected') {
          location.replace('/?daily=1')
          return
        }
        note(labels[result] ?? 'Connection could not be saved.')
        return
      }
      if (
        command === 'disconnect' &&
        !confirm('Stop daily sync and forget this connection? Both playlists stay unchanged.')
      )
        return
      const result = await call(command)
      if (result === false) note('Check the playlist and try again after the current run finishes.')
      else if (typeof result === 'string' && result !== 'queued') note(labels[result] ?? 'Try again later.')
      if (result === true && command === 'disconnect') location.replace('/?daily=1')
    } catch {
      note('Could not verify the connection. Refresh to check status before retrying.')
    } finally {
      work(false)
    }
  }
  const syncButton = state?.enabled && !state.pending && (
    <button
      disabled={blocked || limited || retryAt > Date.now() || !!state.recoveryAt}
      onClick={() => void act('sync')}
    >
      <RefreshCw size={16} /> Sync now
    </button>
  )
  const budgetMessage = limited && <p>App request limit · Resets {when(budgetUntil)}.</p>
  if (compact) {
    const coverage = state?.pending ? undefined : state?.coverage
    const nextCheck =
      state?.enabled &&
      !state.running &&
      !state.pending &&
      !state.recoveryAt &&
      !limited &&
      !(retryAt > Date.now())
    return (
      <section className="dailyCard" aria-label="Daily sync">
        <div className="dailyCardTop">
          <div className="record" aria-hidden="true" />
          <h2>dial</h2>
          <Platforms />
        </div>
        {state ? (
          <>
            <p>
              {state.running
                ? 'Checking dial…'
                : state.pending
                  ? labels.unconfirmed
                  : !state.enabled
                    ? 'Daily sync paused'
                    : 'Daily additions'}
            </p>
            {coverage ? (
              <>
                {coverage.apple > 0 && (
                  <progress aria-label="Recordings matched" max={coverage.apple} value={coverage.matched} />
                )}
                <p>
                  <strong>
                    {coverage.matched} of {coverage.apple} recordings matched
                  </strong>{' '}
                  <span>Checked {when(coverage.at)}</span>
                </p>
                <Gaps state={state} />
                <p>
                  Apple Music {length(coverage.appleSeconds)} · Spotify {length(coverage.spotifySeconds)}
                </p>
              </>
            ) : (
              !state.pending && <p>Spotify coverage hasn’t been verified yet.</p>
            )}
            {nextCheck && <p>Next check {when(next.getTime())}</p>}
            {!state.recoveryAt && budgetMessage}
            {!state.recoveryAt && retryAt > Date.now() && <p>Earliest retry {when(retryAt)}.</p>}
            {state.recoveryAt && <p>Retry scheduled for {when(state.recoveryAt)}.</p>}
            {!state.pending &&
              !state.running &&
              ['reconnect', 'failed', 'changed', 'interrupted', 'batch', 'stale'].includes(state.outcome) && (
                <p>{labels[state.outcome]}</p>
              )}
          </>
        ) : state === null ? (
          <p>Set up daily additions from Apple Music to Spotify.</p>
        ) : (
          !message && <p>Checking schedule…</p>
        )}
        {message && <p role="status">{message}</p>}
        <div className="dailyOptions">
          {syncButton}
          <a href="/?daily=1" aria-label={state === null ? 'Set up dial' : 'Daily sync details'}>
            {state === null ? 'Set up dial' : 'Details →'}
          </a>
        </div>
      </section>
    )
  }
  return (
    <>
      <Header>Daily sync</Header>
      <section className="intro">
        <div>
          <div className="tag">
            <span />
            Apple Music → Spotify
          </div>
          <h1>dial</h1>
          <p>Public playlist. Adds verified tracks without changing the order.</p>
        </div>
      </section>
      {state === undefined && !message && <p>Checking schedule…</p>}
      {state && (
        <section className="deck dailyDetail">
          <div className="service">
            <CalendarClock />
            <h2>
              {state.running
                ? 'Checking dial…'
                : state.pending
                  ? 'Check Spotify'
                  : state.enabled
                    ? 'Daily sync is on'
                    : 'Daily sync is paused'}
            </h2>
          </div>
          <small>Last check {when(state.checkedAt)}</small>
          <p>
            {!state.running && (state.pending ? labels.unconfirmed : labels[state.outcome])}{' '}
            {!state.running &&
              !state.pending &&
              state.outcome === 'verified' &&
              state.added != null &&
              state.held != null &&
              state.added + ' added'}
          </p>
          {!state.pending && state.coverage ? (
            <section className="lastComparison" aria-label="Playlist comparison">
              <small>Last Spotify comparison · {when(state.coverage.at)}</small>
              <p>
                <strong>
                  {state.coverage.matched} of {state.coverage.apple} recording codes matched on Spotify
                </strong>
              </p>
              <p>
                Apple Music · {state.coverage.apple} tracks · {length(state.coverage.appleSeconds)}
                <br />
                Spotify · {state.coverage.spotify} tracks · {length(state.coverage.spotifySeconds)}
              </p>
              {state.coverage.apple > 0 && (
                <progress
                  aria-label="Recordings matched"
                  max={state.coverage.apple}
                  value={state.coverage.matched}
                />
              )}
              <Gaps state={state} />
              {!!state.coverage.reasons.length && (
                <details>
                  <summary>Review Apple playlist positions</summary>
                  {state.coverage.reasons.map((group) => (
                    <p key={group.label}>
                      {group.label} · {group.positions.join(', ')}
                    </p>
                  ))}
                </details>
              )}
            </section>
          ) : (
            !state.pending && <p>Spotify coverage unverified. Use Sync now to compare both playlists.</p>
          )}
          {state.recoveryAt && <p>Retry scheduled for {when(state.recoveryAt)}. Pause to cancel.</p>}
          {state.enabled && !state.pending && <p>Next daily check · {when(next.getTime())}</p>}
          {budgetMessage}
          {state.retryAt > Date.now() && (
            <p>
              {incident ? (
                <>
                  {incident.provider} · {incident.endpoint} · HTTP {incident.status} ·{' '}
                  {incident.reason === 'quota'
                    ? 'Quota exceeded'
                    : incident.reason === 'server'
                      ? 'Server error'
                      : 'Rate limited'}
                  <br />
                  {incident.retryAfterMs === null
                    ? 'App delay · ' + Math.ceil(incident.delayMs / 1000).toLocaleString() + 's'
                    : 'Provider requested ' +
                      Math.ceil(incident.retryAfterMs / 1000).toLocaleString() +
                      's'}{' '}
                  ·{' '}
                </>
              ) : (
                'Provider details unavailable for this run. '
              )}
              Run cooldown until {when(state.retryAt)}
            </p>
          )}
          {retryAt > Date.now() && retryAt > state.retryAt && (
            <p>Shared Spotify pause · Earliest retry {when(retryAt)}</p>
          )}
          {last && (
            <details>
              <summary>Last check · {last.requests.reduce((n, r) => n + r.count, 0)} requests</summary>
              {last.requests.map((r) => (
                <p key={r.provider + r.endpoint}>
                  {r.provider} · {r.endpoint} · {r.count}
                </p>
              ))}
            </details>
          )}
          <div className="actions toolbar">
            {syncButton}
            {!state.pending && state.outcome !== 'reconnect' && state.outcome !== 'batch' && (
              <button
                className="light"
                disabled={blocked}
                onClick={() => void act(state.enabled ? 'pause' : 'resume')}
              >
                {state.enabled ? 'Pause' : 'Resume'}
              </button>
            )}
            <details className="connectionTools">
              <summary>Connection</summary>
              <div className="actions">
                {!state.pending && state.outcome !== 'batch' && !renew && (
                  <button
                    className="light"
                    disabled={blocked}
                    onClick={() => {
                      setup(true)
                      change(link(state.target))
                    }}
                  >
                    Reconnect
                  </button>
                )}
                <button className="light" disabled={blocked} onClick={() => void act('disconnect')}>
                  Disconnect
                </button>
              </div>
            </details>
          </div>
          <p className="dailyLinks">
            <a href={link(state.target)} target="_blank" rel="noreferrer">
              Open in Spotify ↗
            </a>
            <a href="/?sync=1">Playlist preview</a>
          </p>
        </section>
      )}
      {(state === null || renew) && (
        <section className="deck">
          <h2>Connect for daily checks</h2>
          <p>
            Pause additions in older tabs first. We verify the shared Apple playlist. Convex stores the
            encrypted Spotify connection, playlist references and tracks already seen.
          </p>
          <label className="playlistName">
            Public Spotify playlist link
            <input
              type="url"
              value={target}
              placeholder="https://open.spotify.com/playlist/…"
              disabled={blocked || spotify || !!state}
              onChange={(e) => change(e.target.value)}
            />
          </label>
          <div className="actions toolbar">
            {!spotify ? (
              <button disabled={blocked || !client || !id} onClick={() => void act('login')}>
                Connect Spotify
              </button>
            ) : !apple ? (
              <button disabled={blocked} onClick={connect}>
                {ready ? 'Connect Apple Music' : 'Retry Apple Music'}
              </button>
            ) : (
              <button disabled={blocked || !id} onClick={() => void act('enroll')}>
                Enable daily sync
              </button>
            )}
            {spotify && (
              <button className="light" disabled={blocked || !id} onClick={() => void act('login')}>
                Reconnect Spotify
              </button>
            )}
          </div>
        </section>
      )}
      {(busy || message || error) && <p role="status">{busy || message || error}</p>}
      {!state && (
        <p>
          <a href="/?sync=1">Playlist preview</a>
        </p>
      )}
    </>
  )
}
