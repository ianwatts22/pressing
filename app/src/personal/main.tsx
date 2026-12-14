import { Diagnostics, startMonitoring } from './Diagnostics'
import { report } from '../../engine/operations'
import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { siSpotify, siApplemusic } from 'simple-icons'
import { DailySync } from './DailySync'
import { dailyCallback } from './auth'
import { PlaylistSync } from './PlaylistSync'
import { isPlaylistSyncCallback, authorizeSpotify, exchange, musicKit } from './auth'
import { ArrowRight, Check, Disc3, LockKeyhole, RefreshCw, X, ChevronDown } from 'lucide-react'
import { Progress, elapsed, type Scan } from './Progress'
import {
  createReadSession,
  spotifyPlaylists,
  spotifyTracks,
  applePlaylists,
  appleTracks,
} from '../../engine/readers'
import { audit } from '../../engine/audit'
import { previewEditions, Results, sourceSummary, SpotifyResults } from './Results'
import './personal.css'

startMonitoring()
const callback = location.pathname === '/auth/spotify/callback' ? new URLSearchParams(location.search) : null
const sync = callback ? isPlaylistSyncCallback() : new URLSearchParams(location.search).get('sync') === '1'
const daily = callback ? dailyCallback() : new URLSearchParams(location.search).get('daily') === '1'
if (callback) history.replaceState(null, '', daily ? '/?daily=1' : sync ? '/?sync=1' : '/')
type Playlist = { name: string; id: string }
type Kit = Awaited<ReturnType<typeof musicKit>>

export type Summary = {
  savedSongs?: import('../../engine/types').Track[]
  likedSongs?: import('../../engine/types').Track[]
  collection: import('../../engine/releases').Collection
  report: ReturnType<typeof audit>
  source: string
  target: string
  sizes: number[]
  skips: number[]
  degraded: number
  playlist?: import('../../engine/consolidate').PlaylistSnapshot
}
function options(lists: Playlist[]) {
  return lists.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name}
    </option>
  ))
}
function App() {
  const [client, setClient] = useState('')
  const [spotify, setSpotify] = useState('')
  const [apple, setApple] = useState('')
  const [developer, setDeveloper] = useState('')
  const [player, setPlayer] = useState<Kit>()
  const [sources, setSources] = useState<Playlist[]>([])
  const [targets, setTargets] = useState<Playlist[]>([])
  const [source, setSource] = useState('')
  const [target, setTarget] = useState('')
  const [saving, setSaving] = useState(false)
  const [busy, status] = useState('Preparing connections…')
  const [error, fail] = useState('')
  const [result, show] = useState<Summary>()
  const [preview, setPreview] = useState<ReturnType<typeof sourceSummary>>()
  const active = useRef<AbortController | null>(null)
  const [scan, setScan] = useState<Scan>()
  const [notice, note] = useState('')
  async function init() {
    try {
      const config = await fetch('/config', {
        method: 'POST',
        headers: { 'X-Audit': 'local' },
      })
      if (!config.ok) throw Error()
      const { clientId, developer: jwt } = await config.json()
      setClient(clientId)
      setDeveloper(jwt)
      if (callback) {
        status('Connecting Spotify…')
        const token = await exchange(clientId, callback, sync)
        setSpotify(token)
        await prepare(token, jwt)
      }
    } catch (e) {
      report(callback ? 'Spotify' : 'Local', 'authorize', 'invalid')
      fail(
        e instanceof Error && e.message.startsWith('This sign-in')
          ? e.message
          : 'Couldn’t finish setup. Retry the connection or reload this page.',
      )
    } finally {
      status('')
    }
  }
  useEffect(() => {
    void init()
  }, [])
  async function prepare(token: string, jwt: string) {
    status('Preparing Apple Music…')
    fail('')
    try {
      const [kit, lists] = await Promise.all([
        musicKit(jwt),
        sync ? null : spotifyPlaylists(token).catch(() => null),
      ])
      setPlayer(kit)
      if (lists) setSources(lists)
      else if (!sync) note('Spotify playlist names were unavailable. Using Liked Songs.')
    } catch {
      report('Apple Music', 'authorize', 'invalid')
      fail('Apple Music could not start. Check your connection and retry.')
    } finally {
      status('')
    }
  }
  async function connect() {
    if (!player) return
    setPreview(undefined)
    setScan(undefined)
    status('Waiting for Apple Music…')
    fail('')
    try {
      const user = await player.authorize()
      if (!user) throw Error()
      setApple(user)
      if (sync) {
        status('')
        return
      }
      status('Finding your transfer playlist…')
      const lists = await applePlaylists(developer, user).catch(() => null)
      if (!lists) {
        note('Couldn’t list Apple playlists. Checking your library only.')
      }
      setTargets(lists ?? [])
      const matches = lists?.filter((p) => /^liked\s*\(transfer\)$/i.test(p.name.trim())) ?? []
      const id = matches.length === 1 ? matches[0]!.id : ''
      if (lists && !id)
        note(
          'No unique “liked (transfer)” playlist found. Checking the library only. You can select a playlist below.',
        )
      setTarget(id)
      await run(user, id, lists ?? [])
    } catch {
      report('Apple Music', 'authorize', 'denied')
      fail(
        'Apple Music didn’t return access to this tab. Keep the sign-in window open through approval and retry.',
      )
      status('')
    }
  }
  async function run(user: string, id: string, lists: Playlist[]) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    const session = createReadSession(controller.signal)
    const sourceName = sources.find((p) => p.id === source)?.name ?? 'Liked Songs'
    const targetName = lists.find((p) => p.id === id)?.name ?? 'Entire library'
    const names = [
      'Spotify · ' + sourceName,
      ...(user ? ['Apple Music · All saved songs'] : []),
      ...(user && id ? ['Apple playlist · ' + targetName] : []),
    ]
    const started = Date.now()
    setScan({ started, rows: names.map((name) => ({ name, tracks: 0 })) })
    fail('')
    status('Reading')
    const update = (index: number, changes: Partial<Scan['rows'][number]>) => {
      if (controller.signal.aborted) return
      setScan(
        (prev) =>
          prev && { ...prev, rows: prev.rows.map((row, i) => (i === index ? { ...row, ...changes } : row)) },
      )
    }
    const progress = (index: number) => (n: number, total?: number, phase?: 'tracks' | 'catalog') =>
      update(index, phase === 'catalog' ? { catalog: n, catalogTotal: total } : { tracks: n, total })
    const complete = (index: number) => (snapshot: Awaited<ReturnType<typeof spotifyTracks>>) => {
      if (!snapshot.tracks.length && snapshot.skipped)
        throw Error(names[index] + ' had no readable music tracks.')
      if (!index && !snapshot.tracks.length) throw Error('This Spotify collection is empty.')
      update(index, { done: true, tracks: snapshot.tracks.length + snapshot.skipped })
      return snapshot
    }
    try {
      const [a, b, c] = await Promise.all([
        spotifyTracks(spotify, source || null, progress(0), session).then(complete(0)),
        user ? appleTracks(developer, user, null, progress(1), session).then(complete(1)) : undefined,
        user && id ? appleTracks(developer, user, id, progress(2), session).then(complete(2)) : undefined,
      ])
      if (controller.signal.aborted) return
      if (b) {
        const snapshots = c ? [a, b, c] : [a, b]
        show({
          collection: {
            library: new Set(b.tracks.map((t) => t.id)),
            playlist: new Set(c?.tracks.map((t) => t.id)),
          },
          savedSongs: b.tracks,
          likedSongs: source ? undefined : a.tracks,
          report: audit(a.tracks, b.tracks, c?.tracks),
          sizes: snapshots.map((s) => s.tracks.length),
          skips: snapshots.map((s) => s.skipped),
          source: sourceName,
          target: targetName,
          degraded: session.failedCatalogIds.size,
          playlist: c ? { id, name: targetName, ...c } : undefined,
        })
      } else {
        setPreview(sourceSummary(a.tracks, a.skipped, !!source))
      }
      setScan((prev) => prev && { ...prev, finished: Date.now() })
    } catch (e) {
      if (!controller.signal.aborted) {
        report('Local', 'audit', 'invalid')
        controller.abort()
        fail(
          e instanceof Error && !(e instanceof SyntaxError)
            ? e.message
            : 'Couldn’t read a complete library. Please retry.',
        )
      }
    } finally {
      if (active.current === controller) {
        active.current = null
        status('')
      }
    }
  }
  function stop() {
    active.current?.abort()
    active.current = null
    status('')
    setScan(undefined)
    note('Stopped. No changes made.')
  }
  function resetReport() {
    setScan(undefined)
    setPreview(undefined)
    show(undefined)
    fail('')
    note('')
  }
  if (daily)
    return (
      <DailySync
        client={client}
        developer={developer}
        spotify={!!spotify}
        apple={apple}
        busy={busy}
        error={error}
        connect={() => (player ? connect() : prepare(spotify, developer))}
        ready={!!player}
      />
    )
  if (sync)
    return (
      <PlaylistSync
        client={client}
        spotify={!!spotify}
        apple={apple}
        busy={busy}
        error={error}
        signIn={(publicId) =>
          authorizeSpotify(client, true, publicId).catch(() =>
            fail('Please allow tab storage and reconnect.'),
          )
        }
        connect={() => (player ? connect() : prepare(spotify, developer))}
        ready={!!player}
      />
    )
  const scanning = busy === 'Reading' && scan
  const reportReady = !!(preview || result)
  return (
    <>
      <header>
        <strong>
          <Disc3 strokeWidth={2.3} size={29} /> Pass the Set
        </strong>
        <span>
          <LockKeyhole size={13} />{' '}
          {previewEditions && result?.likedSongs ? 'New playlist by request' : 'Read only'}
        </span>
      </header>
      <section className="intro">
        <div>
          <div className="tag">
            <span /> Library audit
          </div>
          <h1>{scanning ? 'Checking your music' : reportReady ? 'Your results' : 'Compare libraries'}</h1>
          {!scanning && !reportReady && (
            <p>Spot duplicate tracks, compilation swaps and different versions before you sync.</p>
          )}
        </div>
        {scan?.finished && reportReady && !scanning && !error && (
          <span className="duration">
            <Check size={15} /> Completed in {elapsed(scan.finished - scan.started)}
          </span>
        )}
      </section>
      <section className="connections" aria-label="Music services">
        {(['Spotify', 'Apple Music'] as const).map((name, i) => {
          const linked = i ? apple : spotify
          return (
            <div key={name} className="deck">
              <div className="service">
                <svg viewBox="0 0 24 24" fill={i ? '#ef3554' : '#159447'} aria-hidden>
                  <path d={i ? siApplemusic.path : siSpotify.path} />
                </svg>
                <h2>{name}</h2>
                {linked && (
                  <span className="connected">
                    <Check size={14} />
                    Connected
                  </span>
                )}
              </div>
              {linked ? (
                <div className="picker">
                  <select
                    aria-label={i ? 'Apple destination' : 'Spotify source'}
                    disabled={saving || !!busy}
                    value={i ? target : source}
                    onChange={(e) => {
                      if (i) setTarget(e.target.value)
                      else setSource(e.target.value)
                      resetReport()
                    }}
                  >
                    <option value="">{i ? 'Entire library' : 'Liked Songs'}</option>
                    {options(i ? targets : sources)}
                  </select>
                  <ChevronDown size={17} />
                </div>
              ) : i ? (
                <button
                  disabled={!spotify || !!busy}
                  onClick={() => (player ? connect() : prepare(spotify, developer))}
                >
                  {spotify && !player ? 'Retry Apple Music' : 'Connect Apple Music'}
                  <ArrowRight size={16} />
                </button>
              ) : (
                <button
                  disabled={!client || !!busy}
                  onClick={() =>
                    authorizeSpotify(client).catch(() => fail('Please allow tab storage and reconnect.'))
                  }
                >
                  Connect Spotify
                  <ArrowRight size={16} />
                </button>
              )}
            </div>
          )
        })}
        <span className="bridge">
          <ArrowRight size={18} />
        </span>
      </section>
      {!apple && !scanning && !reportReady && (
        <p className="hint">
          {spotify
            ? 'Connect Apple Music to check your library and “liked (transfer)” if available.'
            : 'Start with Spotify, then connect Apple Music. The audit runs in this tab.'}
        </p>
      )}
      {notice && <p className="notice">{notice}</p>}
      {scanning ? <Progress scan={scanning} cancel={stop} /> : busy ? <p role="status">{busy}</p> : null}
      {error && (
        <p role="alert">
          {error}
          {reportReady ? ' The previous result is still shown.' : ''}
        </p>
      )}
      {!saving && !busy && (spotify || error) && (
        <div className="actions toolbar">
          {spotify && (
            <button onClick={() => run(apple, target, targets)}>
              <RefreshCw size={15} />
              {apple ? 'Run audit' : 'Check Spotify only'}
            </button>
          )}
          <button
            className="light"
            onClick={async () => {
              try {
                if (apple) await player?.unauthorize()
              } finally {
                location.replace('/')
              }
            }}
          >
            <X size={16} /> Start over
          </button>
        </div>
      )}
      {!scanning && preview && <SpotifyResults data={preview} />}
      {!scanning && result && (
        <Results onSaving={setSaving} data={result} user={apple} developer={developer} />
      )}
    </>
  )
}
createRoot(document.getElementById('audit')!).render(
  <>
    <App />
    <Diagnostics />
  </>,
)
