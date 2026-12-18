import { PairPanel, PairControls } from './PairPanel'
import { SoundCloud } from './SoundCloud'
import { Header, ServiceIcon } from './Header'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, AudioLines, Library, DiscAlbum, ListMusic, ChevronRight } from 'lucide-react'
import { siApplemusic, siSpotify } from 'simple-icons'
import { comparePair, suggestPairs, type PlaylistName } from '../../engine/pairing'
import { appleTracks, createReadSession, spotifyTracks } from '../../engine/readers'
import './dashboard.css'

type Props = {
  client: string
  children: ReactNode
  spotify: string
  apple: string
  developer: string
  sources: PlaylistName[]
  targets: PlaylistName[]
  busy: string
  error: string
  connect: () => void
  ready: boolean
  paused: boolean
  activeTarget?: string
}

export function Platforms() {
  return (
    <span className="platforms">
      <svg viewBox="0 0 24 24" fill="#ef3554" role="img" aria-label="Apple Music">
        <path d={siApplemusic.path} />
      </svg>
      <ArrowRight size={15} aria-hidden />
      <svg viewBox="0 0 24 24" fill="#159447" role="img" aria-label="Spotify">
        <path d={siSpotify.path} />
      </svg>
    </span>
  )
}

type Check = { apple: PlaylistName; spotify: PlaylistName }
const pairId = (pair: Check) => JSON.stringify([pair.apple.id, pair.spotify.id])

function playlistOptions(lists: PlaylistName[]) {
  const names = new Set<string>()
  const duplicates = new Set<string>()
  for (const { name } of lists) {
    if (names.has(name)) duplicates.add(name)
    names.add(name)
  }
  return lists.map((l) => (
    <option key={l.id} value={l.id}>
      {l.name}
      {duplicates.has(l.name) ? ' · ' + l.id : ''}
    </option>
  ))
}

function PairName({ list, apple = false }: { list: PlaylistName; apple?: boolean }) {
  return (
    <div className="pairName">
      <ServiceIcon apple={apple} />
      <span className="srService">{apple ? 'Apple Music' : 'Spotify'}</span>
      <strong>{list.name}</strong>
      {list.count !== undefined && (
        <small>
          {list.count.toLocaleString()} {list.count === 1 ? 'track' : 'tracks'}
        </small>
      )}
    </div>
  )
}

function Comparisons({ targets, sources, apple, spotify, developer, activeTarget, paused, client }: Props) {
  const access = { developer, user: apple, token: spotify }
  const [checks, setChecks] = useState<Check[]>([])
  const [reading, setReading] = useState('')
  const [error, setError] = useState('')
  const [all, showAll] = useState(false)
  const [left, setLeft] = useState('')
  const [right, setRight] = useState('')
  const picker = useRef<HTMLDetailsElement>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  const { pairs, appleLists, spotifyLists } = useMemo(() => {
    const cache = (lists: PlaylistName[], side: keyof Check) => {
      const saved = new Map(checks.map((c) => [c[side].id, c[side]]))
      return lists.map((list) => saved.get(list.id) ?? list)
    }
    const appleLists = cache(targets, 'apple')
    const spotifyLists = cache(sources, 'spotify')
    const seen = new Set(checks.map(pairId))
    const pairs = suggestPairs(appleLists, spotifyLists).filter(
      (p) => p.spotify.id !== activeTarget && !seen.has(pairId(p)),
    )
    return { pairs, appleLists, spotifyLists: spotifyLists.filter((t) => t.id !== activeTarget) }
  }, [targets, sources, checks, activeTarget])
  const a = appleLists.find((l) => l.id === left)
  const s = spotifyLists.find((l) => l.id === right)
  const duplicate = checks.some((c) => c.apple.id === left && c.spotify.id === right)

  async function compare(pair: Check) {
    if (active.current || paused) return
    const controller = new AbortController()
    active.current = controller
    setReading(pairId(pair))
    if (picker.current) picker.current.open = false
    setError('')
    const session = createReadSession(controller.signal)
    async function load(list: PlaylistName, side: keyof Check) {
      if (list.tracks) return list
      const snapshot =
        side === 'apple'
          ? await appleTracks(developer, apple, list.id, () => {}, session)
          : await spotifyTracks(spotify, list.id, () => {}, session)
      if (snapshot.degradedCatalog || snapshot.skipped) throw Error()
      return { ...list, tracks: snapshot.tracks, count: snapshot.tracks.length }
    }
    try {
      const [appleList, spotifyList] = await Promise.all([
        load(pair.apple, 'apple'),
        load(pair.spotify, 'spotify'),
      ])
      if (!controller.signal.aborted)
        setChecks((prev) => [{ apple: appleList, spotify: spotifyList }, ...prev])
    } catch {
      if (!controller.signal.aborted) {
        controller.abort()
        setError('Couldn’t read every track. Check both connections and try again later.')
      }
    } finally {
      active.current = null
      setReading('')
    }
  }

  const checked = useMemo(
    () =>
      checks.map((c) => ({
        ...c,
        result: comparePair(
          { tracks: c.apple.tracks!, skipped: 0 },
          { tracks: c.spotify.tracks!, skipped: 0 },
        ),
      })),
    [checks],
  )
  return (
    <>
      {!pairs.length && !checks.length && (
        <p>
          {appleLists.length && spotifyLists.length
            ? 'No clear pairs yet. Choose two playlists to compare.'
            : 'No more playlists to compare.'}
        </p>
      )}
      {pairs.slice(0, all ? undefined : 4).map((pair) => (
        <div key={pairId(pair)} className="pairRow">
          <div className="pairInfo">
            <PairName list={pair.apple} apple />
            <PairName list={pair.spotify} />
            <p>
              {pair.evidence === 'recordings'
                ? pair.matched + ' shared recordings'
                : pair.exact
                  ? 'Same name'
                  : pair.evidence === 'format'
                    ? 'Similar names'
                    : 'Possible transfer copy'}
            </p>
          </div>
          <button className="light" disabled={!!reading || paused} onClick={() => void compare(pair)}>
            {pair.evidence === 'recordings' ? 'Review' : 'Compare'}
          </button>
        </div>
      ))}
      {!all && pairs.length > 4 && (
        <button className="light" onClick={() => showAll(true)}>
          Show all {pairs.length} pairs
        </button>
      )}
      {appleLists.length > 0 && spotifyLists.length > 0 && (
        <details className="choosePair" ref={picker}>
          <summary>Choose two playlists</summary>
          <div>
            <label>
              <ServiceIcon apple />
              <select
                aria-label="Apple Music playlist"
                value={left}
                onChange={(e) => setLeft(e.target.value)}
              >
                <option value="">Apple Music</option>
                {playlistOptions(appleLists)}
              </select>
            </label>
            <label>
              <ServiceIcon />
              <select aria-label="Spotify playlist" value={right} onChange={(e) => setRight(e.target.value)}>
                <option value="">Spotify</option>
                {playlistOptions(spotifyLists)}
              </select>
            </label>
            <button
              disabled={!a || !s || !!reading || paused || duplicate}
              onClick={() => {
                if (a && s) void compare({ apple: a, spotify: s })
              }}
            >
              {duplicate ? 'Compared' : 'Check pair'}
            </button>
          </div>
        </details>
      )}
      {reading && (
        <div className="pairRow">
          <p role="status">Checking recordings…</p>
          <button className="light" onClick={() => active.current?.abort()}>
            Stop
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {checked.length > 0 && (
        <section className="pairChecks">
          <div className="pairHeading">
            <h3>Checked this visit</h3>
            <button className="light" disabled={!!reading} onClick={() => setChecks([])}>
              Clear checks
            </button>
          </div>
          {checked.map(({ apple, spotify, result }) => {
            const total = Math.max(result.apple, result.spotify)
            return (
              <div key={pairId({ apple, spotify })} className="pairRow">
                <div className="pairInfo">
                  <PairName list={apple} apple />
                  <PairName list={spotify} />
                </div>
                <div className="pairOutcome" role="status">
                  <strong>
                    {result.matched} shared recording{result.matched === 1 ? '' : 's'}
                  </strong>
                  {total > 0 && (
                    <progress aria-label="Shared recordings" max={total} value={result.matched} />
                  )}
                  <p>
                    {!total
                      ? 'Both empty'
                      : result.matched === total
                        ? 'All recordings overlap'
                        : result.apple -
                          result.matched +
                          ' unmatched on Apple · ' +
                          (result.spotify - result.matched) +
                          ' on Spotify'}
                  </p>
                  {total > 0 && (
                    <PairPanel
                      client={client}
                      binding={{
                        apple: apple.id,
                        spotify: spotify.id,
                        appleName: apple.name,
                        spotifyName: spotify.name,
                      }}
                      access={access}
                      lists={{ apple: apple.tracks!, spotify: spotify.tracks! }}
                    />
                  )}
                </div>
              </div>
            )
          })}
          <p>Compared by recording code and length. Albums may differ.</p>
        </section>
      )}
    </>
  )
}

export function Dashboard(props: Props) {
  const { children, spotify, apple, ready, connect, busy, error } = props
  return (
    <div className="syncHome">
      <Header home />
      <h1>Your music</h1>
      {children}
      <PairControls client={props.client} apple={apple} sources={props.sources} targets={props.targets} />
      <section className="suggestions">
        <h2>Suggested pairs</h2>
        {apple && spotify && !busy && !error ? (
          <Comparisons {...props} />
        ) : (
          <div className="pairStart">
            <p>Connect both accounts to find matching playlists.</p>
            <button disabled={!ready || !!busy || props.paused} onClick={connect}>
              <ServiceIcon apple={!!spotify} />
              {spotify ? 'Connect Apple Music' : 'Connect Spotify'}
            </button>
          </div>
        )}
        {props.paused && <p role="status">Matching paused until the next retry.</p>}
        {busy && <p role="status">{busy}</p>}
        {error && <p role="alert">{error}</p>}
      </section>
      <SoundCloud />
      <nav aria-label="More tools">
        <a href="/?sync=1">
          <ListMusic />
          Playlist preview
          <ChevronRight />
        </a>
        <a href="/?releases=0">
          <Library />
          Compare libraries
          <ChevronRight />
        </a>
        <a href="/?releases=1">
          <DiscAlbum />
          Review editions
          <ChevronRight />
        </a>
        <a href="/?set=1">
          <AudioLines />
          Identify a DJ set
          <ChevronRight />
        </a>
      </nav>
    </div>
  )
}
