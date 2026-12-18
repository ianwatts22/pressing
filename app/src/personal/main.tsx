import { appleCollection } from '../../engine/releases'
import { Header } from './Header'
import { SetPreview } from './SetPreview'
import { Diagnostics, startMonitoring } from './Diagnostics'
import { report } from '../../engine/operations'
import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { siSpotify, siApplemusic } from 'simple-icons'
import { Dashboard } from './Dashboard'
import { DailySync } from './DailySync'
import { dailyCallback } from './auth'
import { PlaylistSync } from './PlaylistSync'
import { isPlaylistSyncCallback, authorizeSpotify, exchange, musicKit } from './auth'
import { ArrowRight, Check, LockKeyhole, RefreshCw, X, ChevronDown } from 'lucide-react'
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
function returningHome() {
  try {
    const pending = sessionStorage.getItem('pts.discovery')
    sessionStorage.removeItem('pts.discovery')
    return pending === '1'
  } catch {
    return false
  }
}
const home =
  !daily && !sync && (callback ? returningHome() : new URLSearchParams(location.search).get('home') === '1')
if (callback)
  history.replaceState(null, '', daily ? '/?daily=1' : sync ? '/?sync=1' : home ? '/?home=1' : '/')
const setPreview = !callback && new URLSearchParams(location.search).get('set') === '1'
document.title =
  (setPreview
    ? 'DJ sets'
    : home
      ? 'Your music'
      : daily
        ? 'Daily sync'
        : sync
          ? 'Playlist preview'
          : previewEditions
            ? 'Review editions'
            : 'Compare libraries') + ' · Pass the Set'
async function signIn(client: string) {
  if (home) sessionStorage.setItem('pts.discovery', '1')
  else sessionStorage.removeItem('pts.discovery')
  await authorizeSpotify(client)
}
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
  libraryDegraded: number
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
  const [scheduled, setScheduled] = useState<{ target: string; retryAt: number } | null>()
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
        sync || home ? null : spotifyPlaylists(token).catch(() => null),
      ])
      setPlayer(kit)
      if (lists) setSources(lists)
      else if (!sync && !home) note('Spotify playlist names were unavailable. Using Liked Songs.')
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
      if (home) {
        status('Comparing playlist names…')
        const controller = new AbortController()
        const session = createReadSession(controller.signal)
        try {
          const [s, a] = await Promise.all([
            spotifyPlaylists(spotify, session),
            applePlaylists(developer, user, session, true),
          ])
          setSources(s)
          setTargets(a)
        } catch {
          controller.abort()
          fail('Couldn’t load both accounts’ playlists. Try again later.')
        } finally {
          status('')
        }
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
    if (notice === 'Stopped. No changes made.') note('')
    status('Reading')
    const update = (index: number, changes: Partial<Scan['rows'][number]>) => {
      if (controller.signal.aborted) return
      setScan(
        (prev) =>
          prev && {
            ...prev,
            rows: prev.rows.map((row, i) => (i === index ? { ...row, ...changes } : row)),
          },
      )
    }
    const progress = (index: number) => (n: number, total?: number, phase?: 'tracks' | 'catalog') =>
      update(index, phase === 'catalog' ? { catalog: n, catalogTotal: total } : { tracks: n, total })
    const complete = (index: number) => (snapshot: Awaited<ReturnType<typeof spotifyTracks>>) => {
      if (!snapshot.tracks.length && snapshot.skipped)
        throw Error(names[index] + ' had no readable music tracks.')
      if (!index && !snapshot.tracks.length) throw Error('This Spotify collection is empty.')
      update(index, {
        done: true,
        tracks: snapshot.tracks.length + snapshot.skipped,
      })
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
          collection: appleCollection(b.tracks, c?.tracks),
          savedSongs: b.tracks,
          likedSongs: source ? undefined : a.tracks,
          report: audit(a.tracks, b.tracks, c?.tracks),
          sizes: snapshots.map((s) => s.tracks.length),
          skips: snapshots.map((s) => s.skipped),
          source: sourceName,
          target: targetName,
          degraded: session.failedCatalogIds.size,
          libraryDegraded: b.degradedCatalog ?? 0,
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
  if (daily || home) {
    const dailyPanel = (
      <DailySync
        compact={home ? setScheduled : undefined}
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
    if (daily) return dailyPanel
    return (
      <Dashboard
        client={client}
        spotify={spotify}
        apple={apple}
        developer={developer}
        sources={sources}
        scheduleReady={scheduled !== undefined}
        activeTarget={scheduled?.target}
        paused={(scheduled?.retryAt ?? 0) > Date.now()}
        targets={targets}
        ready={!!client}
        busy={busy}
        error={error}
        connect={() => {
          if (!spotify) void signIn(client).catch(() => fail('Please allow tab storage and reconnect.'))
          else if (!player) void prepare(spotify, developer)
          else void connect()
        }}
      >
        {dailyPanel}
      </Dashboard>
    )
  }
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
      <Header>
        <LockKeyhole size={13} />
        {previewEditions && result?.likedSongs ? 'Review first' : 'Read only'}
      </Header>
      <section className="intro">
        <div>
          <h1>
            {scanning
              ? 'Checking your music'
              : reportReady
                ? 'Your results'
                : previewEditions
                  ? 'Review editions'
                  : 'Compare libraries'}
          </h1>
          {!scanning && !reportReady && <p>Find duplicates, alternate releases and compilation swaps.</p>}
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
                  onClick={() => signIn(client).catch(() => fail('Please allow tab storage and reconnect.'))}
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
            ? 'Next, check Apple’s saved songs and “liked (transfer)” if available.'
            : 'Start with Spotify. Your music stays in this tab.'}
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
    {setPreview ? <SetPreview /> : <App />}
    <Diagnostics />
  </>,
)
