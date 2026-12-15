import { governSearch } from '../../engine/searchGate'
import { dailyCommand } from './dailyClient'
import { coverIdentity } from '../../engine/playlistCover'
import { report } from '../../engine/operations'
import { useEffect, useRef, useState } from 'react'
import { Disc3, Plus, RefreshCw } from 'lucide-react'
import { syncAccess } from './auth'
import {
  continuePreview,
  type Continuation,
  applyPlaylistSync,
  previewPlaylistSync,
  type Anchor,
  type Plan,
} from '../../engine/sync'

type Props = {
  client: string
  spotify: boolean
  apple: string
  busy: string
  error: string
  ready: boolean
  signIn: (publicId?: string) => void
  connect: () => void
}

export function PlaylistSync({ client, spotify, apple, busy, error, ready, signIn, connect }: Props) {
  const [name, rename] = useState(() => sessionStorage.getItem('pts.playlist') || '')
  const [link, setLink] = useState(() => {
    const id = sessionStorage.getItem('pts.publicId')
    return id ? 'https://open.spotify.com/playlist/' + id : ''
  })
  const publicId =
    /^https:\/\/open\.spotify\.com\/(?:intl-[a-zA-Z-]+\/)?playlist\/([A-Za-z0-9]{22})\/?(?:[?#].*)?$/.exec(
      link.trim(),
    )?.[1]
  const [plan, show] = useState<Plan>()
  const [message, note] = useState('')
  const [failure, fail] = useState('')
  const [active, setActive] = useState(false)
  const [anchor, bind] = useState<Anchor>()
  const [copyCover, setCover] = useState(false)
  const [copyDescription, setDescription] = useState(false)
  const [watch, setWatch] = useState(false)
  const continuation = useRef<Continuation | undefined>(undefined)
  const controller = useRef<AbortController | null>(null)
  async function run(mode: 'preview' | 'apply' | 'poll') {
    if (controller.current || !apple || !spotify) return
    if (mode === 'poll' && !anchor) return
    const task = new AbortController()
    controller.current = task
    const signal = task.signal
    governSearch(signal, {
      claim: () => dailyCommand('search'),
      block: (ms) => dailyCommand('searchPause', { delay: String(ms) }),
    })
    let lease: string | undefined
    setActive(true)
    fail('')
    note('Checking both playlists…')
    if (mode === 'preview') {
      setCover(false)
      setDescription(false)
      show(undefined)
      bind(undefined)
      setWatch(false)
    }
    try {
      const config = await fetch('/config', { method: 'POST', headers: { 'X-Audit': 'local' }, signal })
      if (!config.ok) throw Error('Reload this page to reconnect Apple Music.')
      const { developer, clientId } = await config.json()
      if (clientId !== client || !developer) throw Error('Connection changed. Please reload.')
      const access = {
        publicId,
        name: name.trim(),
        user: apple,
        developer,
        token: await syncAccess(client, signal),
      }
      const result =
        mode === 'apply'
          ? plan
          : await previewPlaylistSync(
              access,
              signal,
              (n, total) => note('Matching ' + n + ' of ' + total + '…'),
              mode === 'poll' ? anchor : undefined,
              mode === 'preview' ? continuation.current : undefined,
            )
      signal.throwIfAborted()
      if (!result) return
      if (mode === 'preview') {
        continuation.current = await continuePreview(result)
        show(result)
        note(result.budgetResetAt ? 'Partial preview. No changes made.' : 'Preview ready. No changes made.')
        return
      }
      const adds = result.changes.filter((c) => c.pick).length
      const review = result.changes.filter((c) => c.status === 'review').length
      const poll = mode === 'poll'
      const cover = copyCover && !!result.apple.artwork && !poll
      const pendingCover =
        poll && copyCover && result.apple.artwork && coverIdentity(result.apple.artwork) !== anchor?.artwork
      const wanted =
        copyDescription &&
        !!result.apple.description &&
        (!poll || result.apple.description !== anchor?.description)
      const pendingText =
        poll &&
        wanted &&
        (result.spotify.description !== anchor?.description || result.apple.description!.length > 300)
      const description = wanted && !pendingText
      const reviewNote =
        (pendingCover ? 'Review the new Apple cover · ' : '') +
        (pendingText ? 'Review the changed description · ' : '')
      if (poll && !result.changes.length && !description) {
        note(reviewNote + 'No new Apple tracks · Checked ' + new Date().toLocaleTimeString())
        return
      }
      note('Verifying the source and Spotify track order…')
      if (publicId && adds) {
        lease = await dailyCommand('reserve', { target: publicId })
        if (!lease)
          throw Error(
            'This playlist is managed by daily sync or another write is in progress. Use Sync now for dial.',
          )
      }
      const deadline = lease ? AbortSignal.any([signal, AbortSignal.timeout(5 * 60 * 1000)]) : signal
      const next = await applyPlaylistSync(access, result, deadline, { description, cover })
      signal.throwIfAborted()
      report('Spotify', mode === 'poll' ? 'background' : 'verify', 'complete')
      continuation.current = await continuePreview(result, next)
      bind(
        result.budgetResetAt
          ? undefined
          : {
              ...next,
              description: next.description ?? anchor?.description,
              artwork: next.artwork ?? anchor?.artwork,
            },
      )
      show(undefined)
      note(
        'Verified ' +
          adds +
          ' additions · ' +
          review +
          ' held for review · ' +
          (result.budgetResetAt
            ? 'Preview the remaining tracks after ' + new Date(result.budgetResetAt).toLocaleString() + ' · '
            : '') +
          (description ? 'Description verified · ' : '') +
          (cover ? 'Cover accepted by Spotify · ' : '') +
          reviewNote +
          new Date().toLocaleTimeString(),
      )
    } catch (e) {
      if (!signal.aborted) {
        report('Local', mode === 'poll' ? 'background' : mode === 'apply' ? 'verify' : 'preview', 'invalid')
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
      if (lease) void dailyCommand('release', { lease }).catch(() => {})
      if (task === controller.current) {
        controller.current = null
        setActive(false)
      }
    }
  }
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!watch || !anchor || active) return
    const timer = setTimeout(() => void run('poll'), 24 * 60 * 60 * 1000)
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
        <span>{publicId ? 'Public destination' : 'Private sync'}</span>
      </header>
      <section className="intro">
        <div>
          <div className="tag">
            <span />
            Apple Music → Spotify
          </div>
          <h1>Sync a playlist</h1>
          <p>
            Append verified recordings to your Spotify playlist. Keep every existing entry in place. Skip
            uncertain versions and never remove songs.
          </p>
        </div>
      </section>
      <p>
        <a href="/?daily=1">Daily sync and Sync now for dial →</a>
      </p>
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
        <small>Use the same name on both platforms. Leave the link blank to sync privately.</small>
      </label>
      <label className="playlistName">
        Public Spotify playlist link (optional)
        <input
          type="url"
          value={link}
          disabled={active || !!spotify || !!busy}
          placeholder="https://open.spotify.com/playlist/…"
          onChange={(e) => setLink(e.target.value)}
        />
        {link && !publicId && <small>Paste the full link from open.spotify.com.</small>}
        {publicId && <small>Anyone can see additions. Only this existing playlist can receive them.</small>}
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
            <button
              disabled={!client || !!busy || (!!link && !publicId)}
              onClick={() => {
                if (publicId) sessionStorage.setItem('pts.publicId', publicId)
                else sessionStorage.removeItem('pts.publicId')
                signIn(publicId)
              }}
            >
              Connect Spotify for sync
            </button>
          )}
        </div>
      </section>
      {!spotify && (
        <p className="hint">
          {publicId
            ? 'Allow Spotify playlist access, public and private edits, and cover uploads. You’ll preview changes first.'
            : 'Start with Spotify. This connection requires permission to read and edit private playlists.'}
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
              {copyCover || copyDescription
                ? 'Publish selected details and add ' + added + ' tracks'
                : plan.spotify.id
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
          {plan.budgetResetAt && (
            <p>
              Search budget reached or reserved. Preview the rest after{' '}
              {new Date(plan.budgetResetAt).toLocaleString()}. Automatic additions stay off.
            </p>
          )}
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
          {plan.spotify.publicId && (
            <div aria-label="Playlist details">
              <a
                href={'https://open.spotify.com/playlist/' + plan.spotify.publicId}
                target="_blank"
                rel="noreferrer"
              >
                View public destination
              </a>
              {plan.apple.description ? (
                <>
                  <p>{plan.apple.description}</p>
                  {plan.apple.description.length <= 300 ? (
                    <label className="copyChoice">
                      <input
                        type="checkbox"
                        disabled={active}
                        checked={copyDescription}
                        onChange={(e) => setDescription(e.target.checked)}
                      />
                      Publish the Apple description and sync future edits
                    </label>
                  ) : (
                    <small>Apple description too long. Spotify text stays unchanged.</small>
                  )}
                  {plan.spotify.description && (
                    <small>Current Spotify description · {plan.spotify.description}</small>
                  )}
                </>
              ) : (
                <small>No Apple description. Spotify text stays unchanged.</small>
              )}
              {plan.jpeg ? (
                <>
                  <img
                    width={112}
                    height={112}
                    referrerPolicy="no-referrer"
                    alt="Apple playlist cover"
                    src={'data:image/jpeg;base64,' + plan.jpeg}
                  />
                  <label className="copyChoice">
                    <input
                      type="checkbox"
                      disabled={active}
                      checked={copyCover}
                      onChange={(e) => setCover(e.target.checked)}
                    />
                    Publish this cover on Spotify. I have permission to use it.
                  </label>
                  <small>
                    Use your own cover. Avoid album art and generated collages. New covers require review.
                  </small>
                </>
              ) : (
                <small>
                  {plan.coverNotice ?? 'Apple returned no playlist cover. Spotify artwork stays unchanged.'}
                </small>
              )}
            </div>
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
      {anchor && !(publicId && name.trim().toLowerCase() === 'dial') && (
        <section className="cleanup">
          <a href={'https://open.spotify.com/playlist/' + anchor.spotifyId} target="_blank" rel="noreferrer">
            Open playlist in Spotify
          </a>
          <p>
            This tab checks Apple Music once a day while automatic additions are enabled. Only verified new
            tracks are added. Existing entries stay in order.
            {copyDescription &&
              ' Apple description edits also sync unless Spotify text changes independently.'}
            {copyCover && ' New covers wait for your review.'}
          </p>
          <button disabled={active} onClick={() => void run('poll')}>
            Sync now
          </button>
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
