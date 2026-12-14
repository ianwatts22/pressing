import { useState, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { siSpotify, siApplemusic } from 'simple-icons'
import { authorizeSpotify, exchange, musicKit } from './auth'
import { spotifyPlaylists, spotifyTracks, applePlaylists, appleTracks } from '../../engine/readers'
import { audit } from '../../engine/audit'
import { Results, sourceSummary, SpotifyResults } from './Results'
import './personal.css'

const callback = location.pathname === '/auth/spotify/callback' ? new URLSearchParams(location.search) : null
if (callback) history.replaceState(null, '', '/')
type Playlist = { name: string; id: string }
type Kit = Awaited<ReturnType<typeof musicKit>>
type Snapshot = Awaited<ReturnType<typeof spotifyTracks>>
export type Summary = {
  report: ReturnType<typeof audit>
  source: string
  target: string
  sizes: number[]
  skips: number[]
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
  const [busy, status] = useState('Preparing connections…')
  const [error, fail] = useState('')
  const [result, show] = useState<Summary>()
  const [preview, setPreview] = useState<ReturnType<typeof sourceSummary>>()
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
        const token = await exchange(clientId, callback)
        setSpotify(token)
        await prepare(token, jwt)
      }
    } catch (e) {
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
      const [kit, lists] = await Promise.all([musicKit(jwt), spotifyPlaylists(token).catch(() => null)])
      setPlayer(kit)
      if (lists) setSources(lists)
      else note('Spotify playlist names were unavailable. Using Liked Songs.')
    } catch {
      fail('Apple Music could not start. Check your connection and retry.')
    } finally {
      status('')
    }
  }
  async function connect() {
    if (!player) return
    setPreview(undefined)
    status('Waiting for Apple Music…')
    fail('')
    try {
      const user = await player.authorize()
      if (!user) throw Error()
      setApple(user)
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
      fail('Apple Music didn’t return access to this tab. Keep the sign-in window open through approval and retry.')
      status('')
    }
  }
  async function checkSpotify() {
    fail('')
    setPreview(undefined)
    status('Reading Spotify…')
    try {
      const { tracks, skipped } = await spotifyTracks(spotify, source || null, (n) =>
        status('Spotify · ' + n.toLocaleString() + ' tracks read'),
      )
      setPreview(sourceSummary(tracks, skipped, !!source))
    } catch (e) {
      fail(e instanceof Error && !(e instanceof SyntaxError) ? e.message : 'Couldn’t finish reading Spotify.')
    } finally {
      status('')
    }
  }
  async function run(user: string, id: string, lists: Playlist[]) {
    fail('')
    show(undefined)
    const progress = (label: string) => (n: number) =>
      status(label + ' · ' + n.toLocaleString() + ' tracks read')
    const read = (label: string, p: Snapshot) => {
      if (!p.tracks.length && p.skipped) throw Error(label + ' had no readable music tracks.')
      return p.tracks
    }
    try {
      status('Reading Spotify…')
      const a = await spotifyTracks(spotify, source || null, progress('Spotify'))
      if (!read('Spotify', a).length) throw Error('This Spotify collection is empty.')
      status('Reading Apple Music…')
      const b = await appleTracks(developer, user, null, progress('Apple Music library'))
      read('Apple Music', b)
      const c = id ? await appleTracks(developer, user, id, progress('Apple Music playlist')) : undefined
      if (c) read('Apple Music playlist', c)
      const snapshots = c ? [a, b, c] : [a, b]
      show({
        report: audit(a.tracks, b.tracks, c?.tracks),
        sizes: snapshots.map((s) => s.tracks.length),
        skips: snapshots.map((s) => s.skipped),
        source: sources.find((p) => p.id === source)?.name ?? 'Liked Songs',
        target: lists.find((p) => p.id === id)?.name ?? 'Entire library',
      })
    } catch (e) {
      fail(
        e instanceof Error && !(e instanceof SyntaxError)
          ? e.message
          : 'Couldn’t read a complete library. Please retry.',
      )
    } finally {
      status('')
    }
  }
  return (
    <>
      <header>
        <strong>◉ Pass the Set</strong>
        <span>Read only</span>
      </header>
      <h1>Library audit</h1>
      <p>
        Find repeat tracks, compilation swaps and different versions. Your music stays in this tab. Nothing
        gets added or removed.
      </p>
      <section className="connections">
        <div>
          <h2>
            <svg viewBox="0 0 24 24" fill="#158844">
              <path d={siSpotify.path} />
            </svg>
            Spotify
          </h2>
          {spotify ? (
            <select
              aria-label="Spotify source"
              disabled={!!busy}
              value={source}
              onChange={(e) => {
                setSource(e.target.value)
                setPreview(undefined)
                show(undefined)
              }}
            >
              <option value="">Liked Songs</option>
              {options(sources)}
            </select>
          ) : (
            <button
              disabled={!client || !!busy}
              onClick={() =>
                authorizeSpotify(client).catch(() => fail('Please allow tab storage and reconnect.'))
              }
            >
              Connect Spotify
            </button>
          )}
        </div>
        <div>
          <h2>
            <svg viewBox="0 0 24 24" fill="#ed3153">
              <path d={siApplemusic.path} />
            </svg>
            Apple Music
          </h2>
          {apple ? (
            <select
              aria-label="Apple destination"
              disabled={!!busy}
              value={target}
              onChange={(e) => {
                setTarget(e.target.value)
                show(undefined)
                note('')
              }}
            >
              <option value="">Entire library</option>
              {options(targets)}
            </select>
          ) : (
            <button
              disabled={!spotify || !!busy}
              onClick={() => (player ? connect() : prepare(spotify, developer))}
            >
              {spotify && !player ? 'Retry Apple Music' : 'Connect Apple Music'}
            </button>
          )}
        </div>
      </section>
      {!apple && (
        <p>
          Connect Spotify first. After you approve Apple Music, the audit starts automatically with Liked
          Songs and your Apple library, including “liked (transfer)” if available.
        </p>
      )}
      {notice && <p>{notice}</p>}
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        {spotify && !apple && !busy && <button onClick={checkSpotify}>Check Spotify only</button>}
        {apple && !busy && <button onClick={() => run(apple, target, targets)}>Run audit</button>}
        {!busy && (spotify || error) && (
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
            Start over
          </button>
        )}
      </div>
      {preview && <SpotifyResults data={preview} />}
      {result && <Results data={result} />}
    </>
  )
}
createRoot(document.getElementById('audit')!).render(<App />)
