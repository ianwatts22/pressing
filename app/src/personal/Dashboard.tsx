import { SoundCloud } from './SoundCloud'
import { Header, ServiceIcon } from './Header'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, AudioLines, Library, DiscAlbum, ListMusic, ChevronRight } from 'lucide-react'
import { siApplemusic, siSpotify } from 'simple-icons'
import { comparePair, suggestPairs, type Pair, type PlaylistName } from '../../engine/pairing'
import { appleTracks, createReadSession, spotifyTracks } from '../../engine/readers'
import './dashboard.css'

type Props = {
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

function Comparisons({ targets, sources, apple, spotify, developer, activeTarget, paused }: Props) {
  const pairs = useMemo(
    () => suggestPairs(targets, sources).filter((p) => p.spotify.id !== activeTarget),
    [targets, sources, activeTarget],
  )
  const [results, setResults] = useState(new Map<string, ReturnType<typeof comparePair>>())
  const [reading, setReading] = useState('')
  const [error, setError] = useState('')
  const [all, showAll] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  async function compare(pair: Pair) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setReading(pair.apple.id)
    setError('')
    const session = createReadSession(controller.signal)
    try {
      const [a, s] = await Promise.all([
        appleTracks(developer, apple, pair.apple.id, () => {}, session),
        spotifyTracks(spotify, pair.spotify.id, () => {}, session),
      ])
      if (a.degradedCatalog || a.skipped || s.skipped) {
        if (!controller.signal.aborted) setError('Some tracks could not be checked. Compare again to retry.')
        return
      }
      if (!controller.signal.aborted)
        setResults((prev) => new Map(prev).set(pair.apple.id, comparePair(a, s)))
    } catch {
      if (!controller.signal.aborted) {
        controller.abort()
        setError('Couldn’t compare both playlists. Check your connections and try again later.')
      }
    } finally {
      active.current = null
      setReading('')
    }
  }

  return (
    <>
      <p>
        {pairs.length
          ? 'Choose a pair to check which recordings overlap.'
          : 'No new pairs with unique names.'}{' '}
        Checked {targets.length} Apple Music and {sources.length} Spotify playlist names.
      </p>
      {pairs.slice(0, all ? undefined : 4).map((pair) => {
        const result = results.get(pair.apple.id)
        return (
          <div key={pair.apple.id} className="pairRow">
            <div>
              <strong>
                {pair.apple.name}
                {pair.apple.name === pair.spotify.name ? '' : ' / ' + pair.spotify.name}
              </strong>
              {result ? (
                <p role="status">
                  {result.matched} shared recording{result.matched === 1 ? '' : 's'} · {result.apple} on Apple
                  Music · {result.spotify} on Spotify
                  {result.skipped ? ' · ' + result.skipped + ' unreadable' : ''}
                </p>
              ) : (
                <p>
                  {reading === pair.apple.id
                    ? 'Comparing recordings…'
                    : pair.exact
                      ? 'Same name'
                      : 'Possible transfer copy'}
                </p>
              )}
            </div>
            {!result &&
              (reading === pair.apple.id ? (
                <button className="light" onClick={() => active.current?.abort()}>
                  Stop
                </button>
              ) : (
                <button className="light" disabled={!!reading || paused} onClick={() => void compare(pair)}>
                  Compare
                </button>
              ))}
          </div>
        )
      })}
      {!all && pairs.length > 4 && (
        <button className="light" onClick={() => showAll(true)}>
          Show all {pairs.length} pairs
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {results.size > 0 && <p>Counts use recording codes and duration. Albums can differ.</p>}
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
      <section className="suggestions">
        <h2>Match playlists</h2>
        {apple && spotify && !busy && !error ? (
          <Comparisons {...props} />
        ) : (
          <div className="pairStart">
            <p>Compare names first. Choose a pair to check its tracks.</p>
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
        <a href="/?set=1" aria-label="Find tracks in a DJ set">
          <AudioLines />
          Identify a DJ set
          <ChevronRight />
        </a>
      </nav>
    </div>
  )
}
