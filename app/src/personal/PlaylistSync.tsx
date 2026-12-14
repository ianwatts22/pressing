import { report } from '../../engine/operations'
import { useEffect, useRef, useState } from 'react'
import { Disc3, Plus, RefreshCw } from 'lucide-react'
import { syncAccess } from './auth'
import { applyPlaylistSync, previewPlaylistSync, type Anchor, type Plan } from '../../engine/sync'

type Props = {
  client: string
  spotify: boolean
  apple: string
  busy: string
  error: string
  ready: boolean
  signIn: () => void
  connect: () => void
}

export function PlaylistSync({ client, spotify, apple, busy, error, ready, signIn, connect }: Props) {
  const [name, rename] = useState(() => sessionStorage.getItem('pts.playlist') || '')
  const [plan, show] = useState<Plan>()
  const [message, note] = useState('')
  const [failure, fail] = useState('')
  const [active, setActive] = useState(false)
  const [anchor, bind] = useState<Anchor>()
  const [watch, setWatch] = useState(false)
  const controller = useRef<AbortController | null>(null)
  async function run(mode: 'preview' | 'apply' | 'poll') {
    if (controller.current || !apple || !spotify) return
    if (mode === 'poll' && !anchor) return
    const task = new AbortController()
    controller.current = task
    const signal = task.signal
    setActive(true)
    fail('')
    note('Checking both playlists…')
    if (mode === 'preview') {
      show(undefined)
      bind(undefined)
      setWatch(false)
    }
    try {
      const config = await fetch('/config', { method: 'POST', headers: { 'X-Audit': 'local' }, signal })
      if (!config.ok) throw Error('Reload this page to reconnect Apple Music.')
      const { developer, clientId } = await config.json()
      if (clientId !== client || !developer) throw Error('Connection changed. Please reload.')
      const access = { name: name.trim(), user: apple, developer, token: await syncAccess(client, signal) }
      const result =
        mode === 'apply'
          ? plan
          : await previewPlaylistSync(
              access,
              signal,
              (n, total) => note('Matching ' + n + ' of ' + total + '…'),
              mode === 'poll' ? anchor : undefined,
            )
      signal.throwIfAborted()
      if (!result) return
      if (mode === 'preview') {
        show(result)
        note('Preview ready. No changes made.')
        return
      }
      const adds = result.changes.filter((c) => c.pick).length
      const review = result.changes.filter((c) => c.status === 'review').length
      if (mode === 'poll' && !result.changes.length) {
        note('No new Apple tracks · Checked ' + new Date().toLocaleTimeString())
        return
      }
      note('Verifying the source and Spotify track order…')
      const next = await applyPlaylistSync(access, result, signal)
      signal.throwIfAborted()
      report('Spotify', mode === 'poll' ? 'background' : 'verify', 'complete')
      bind(next)
      show(undefined)
      note(
        'Verified ' +
          adds +
          ' additions · ' +
          review +
          ' held for review · ' +
          new Date().toLocaleTimeString(),
      )
    } catch (e) {
      if (!signal.aborted) {
        report(
          'Local',
          mode === 'poll' ? 'background' : mode === 'apply' ? 'verify' : 'preview',
          mode === 'preview' ? 'invalid' : 'unconfirmed',
        )
        show(undefined)
        setWatch(false)
        fail(
          e instanceof Error && !(e instanceof SyntaxError)
            ? e.message
            : 'Could not verify the playlist. Preview again.',
        )
        note('')
      }
    } finally {
      if (task === controller.current) {
        controller.current = null
        setActive(false)
      }
    }
  }
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!watch || !anchor || active) return
    const timer = setTimeout(() => void run('poll'), 15 * 60 * 1000)
    return () => clearTimeout(timer)
  }, [watch, anchor, active])
  const reasons = new Map<string, number>()
  for (const entry of plan?.changes ?? []) {
    if (entry.status !== 'review') continue
    const reason = entry.reason ?? 'Existing recording conflict'
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
  }
  const added = plan?.changes.filter((c) => c.pick).length ?? 0
  return (
    <>
      <header>
        <strong>
          <Disc3 size={29} /> Pass the Set
        </strong>
        <span>Private sync</span>
      </header>
      <section className="intro">
        <div>
          <div className="tag">
            <span />
            Apple Music → Spotify
          </div>
          <h1>Sync a playlist</h1>
          <p>
            Append verified recordings to a private Spotify playlist. Keep every existing entry in place. Skip
            uncertain versions and never remove songs.
          </p>
        </div>
      </section>
      <label className="playlistName">
        Apple playlist name
        <input
          value={name}
          maxLength={100}
          placeholder="Enter the exact playlist name"
          disabled={active || watch}
          onChange={(e) => {
            rename(e.target.value)
            show(undefined)
            bind(undefined)
            note('')
            fail('')
            sessionStorage.setItem('pts.playlist', e.target.value)
          }}
        />
        <small>Spotify uses the same name. If there’s no match, you can create a private copy.</small>
      </label>
      <section className="connections">
        <div className="deck">
          <h2>Apple Music</h2>
          <p>Source</p>
          {apple ? (
            <strong className="connected">Connected</strong>
          ) : (
            <button disabled={!spotify || !!busy} onClick={connect}>
              {spotify && !ready ? 'Retry Apple Music' : 'Connect Apple Music'}
            </button>
          )}
        </div>
        <div className="deck">
          <h2>Spotify</h2>
          <p>Destination</p>
          {spotify ? (
            <strong className="connected">Connected</strong>
          ) : (
            <button disabled={!client || !!busy} onClick={signIn}>
              Connect Spotify for sync
            </button>
          )}
        </div>
      </section>
      {!spotify && (
        <p className="hint">
          Start with Spotify. This connection requires permission to read and edit private playlists.
        </p>
      )}
      {(error || failure) && <p role="alert">{error || failure}</p>}
      {(busy || message) && <p role="status">{busy || message}</p>}
      {apple && (
        <div className="actions toolbar">
          {!watch && (
            <button
              className={plan ? 'light' : ''}
              disabled={active || !name.trim()}
              onClick={() => run('preview')}
            >
              <RefreshCw size={16} />
              Preview playlist
            </button>
          )}
          {plan && (
            <button disabled={active || (!added && !plan.spotify.id)} onClick={() => run('apply')}>
              <Plus size={16} />
              {plan.spotify.id
                ? added
                  ? 'Append ' + added + ' tracks'
                  : 'Verify link'
                : 'Create private playlist with ' + added + ' tracks'}
            </button>
          )}
        </div>
      )}
      {plan && (
        <section className="cleanup">
          <b>
            {plan.apple.tracks.length} on Apple Music ·{' '}
            {plan.spotify.id ? plan.spotify.tracks.length + ' on Spotify' : 'New Spotify playlist'}
          </b>
          <p>
            {added} to add · {plan.changes.filter((c) => c.status === 'present').length} already covered ·{' '}
            {plan.changes.filter((c) => c.status === 'review').length} for review
          </p>
          {plan.changes.some((c) => c.pick && c.source.explicit === null) && (
            <small>
              {plan.changes.filter((c) => c.pick && c.source.explicit === null).length} exact album matches
              have no Apple rating. Spotify marks them non-explicit.
            </small>
          )}
          <div aria-label="Review reasons">
            {[...reasons].map(([reason, rows]) => (
              <small key={reason}>
                {reason} · {rows}
              </small>
            ))}
          </div>
          <details>
            <summary>Review track choices</summary>
            <ol>
              {plan.changes.map(({ source, pick, status, reason }, i) => (
                <li key={i}>
                  {source.artist} · {source.title}
                  <small>
                    {pick
                      ? 'Add · ' + pick.album + (reason ? ' · ' + reason : '')
                      : status === 'present'
                        ? 'Already covered'
                        : 'Skipped · ' + (reason ?? 'Existing recording conflict')}
                  </small>
                </li>
              ))}
            </ol>
          </details>
        </section>
      )}
      {anchor && (
        <section className="cleanup">
          <a href={'https://open.spotify.com/playlist/' + anchor.spotifyId} target="_blank" rel="noreferrer">
            Open playlist in Spotify
          </a>
          <p>
            While this tab stays open, check every 15 minutes for new Apple tracks. Only verified additions
            will sync. No backfills, reordering or deletions.
          </p>
          <button disabled={active} onClick={() => setWatch(!watch)}>
            {watch ? 'Pause automatic additions' : 'Enable automatic additions'}
          </button>
        </section>
      )}
      <p>
        <a href="/?releases=0">Return to read-only audit</a>
      </p>
    </>
  )
}
