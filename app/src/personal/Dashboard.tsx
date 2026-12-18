import { PairPanel, PairControls, type Linked } from './PairPanel'
import { PlaylistPicker } from './PlaylistPicker'
import {
  planSelection,
  choiceKey,
  type Choice,
  matchKey as pairId,
  type Match as Check,
} from '../../engine/selection'
import { SoundCloud } from './SoundCloud'
import { Header, ServiceIcon } from './Header'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, AudioLines, Library, DiscAlbum, ListMusic, ChevronRight } from 'lucide-react'
import { siApplemusic, siSpotify } from 'simple-icons'
import { comparePair, type PlaylistName } from '../../engine/pairing'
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
  scheduleReady: boolean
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

function Comparisons({
  targets,
  sources,
  apple,
  spotify,
  developer,
  activeTarget,
  paused,
  client,
  linked,
}: Props & { linked: Linked[] }) {
  const access = { developer, user: apple, token: spotify }
  const [scanned, setScanned] = useState<Choice[]>([])
  const [checks, setChecks] = useState<Check[]>([])
  const [reading, setReading] = useState('')
  const [error, setError] = useState('')
  const [all, showAll] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [left, setLeft] = useState('')
  const [right, setRight] = useState('')
  const picker = useRef<HTMLDetailsElement>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  const { appleLists, spotifyLists, lists } = useMemo(() => {
    function available(lists: PlaylistName[], side: keyof Check) {
      const reserved = new Set(linked.map((row) => row[side]))
      if (side === 'spotify' && activeTarget) reserved.add(activeTarget)
      const saved = new Map(checks.map((c) => [c[side].id, c[side]]))
      for (const l of scanned) if (l.side === side) saved.set(l.id, l)
      return lists.filter((list) => !reserved.has(list.id)).map((list) => saved.get(list.id) ?? list)
    }
    const appleLists = available(targets, 'apple')
    const spotifyLists = available(sources, 'spotify')
    const lists = [
      ...appleLists.map((l) => ({ ...l, side: 'apple' as const })),
      ...spotifyLists.map((l) => ({ ...l, side: 'spotify' as const })),
    ].sort((a, b) => a.name.localeCompare(b.name))
    return { appleLists, spotifyLists, lists }
  }, [targets, sources, linked, checks, activeTarget, scanned])

  const { pairs, remaining } = useMemo(() => {
    const plan = planSelection(appleLists, spotifyLists, selected)
    const seen = new Set(checks.map(pairId))
    return {
      pairs: plan.pairs.filter((p) => !seen.has(pairId(p))),
      remaining: plan.remaining.filter((l) => !checks.some((c) => c[l.side].id === l.id)),
    }
  }, [appleLists, spotifyLists, selected, checks])
  const a = appleLists.find((l) => l.id === left)
  const s = spotifyLists.find((l) => l.id === right)
  const duplicate = checks.some((c) => c.apple.id === left && c.spotify.id === right)

  const picks = lists.filter((l) => selected.includes(choiceKey(l, l.side)))
  function onlyPick(side: keyof Check) {
    const items = picks.filter((p) => p.side === side)
    return items.length === 1 ? items[0]!.id : ''
  }
  const manualAvailable = appleLists.length > 0 && spotifyLists.length > 0
  const canScan =
    picks.some((l) => !l.tracks) &&
    picks.some((l) => l.side === 'apple') &&
    picks.some((l) => l.side === 'spotify') &&
    (remaining.length > 0 ||
      pairs.some(
        (pair) =>
          !selected.includes(choiceKey(pair.apple, 'apple')) ||
          !selected.includes(choiceKey(pair.spotify, 'spotify')),
      ))
  async function compare(batch: Check[], scan: Choice[] = []) {
    if (active.current || paused) return
    const controller = new AbortController()
    active.current = controller
    setReading('Checking recordings…')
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
      return {
        ...list,
        tracks: snapshot.tracks,
        count: snapshot.tracks.length,
      }
    }
    try {
      if (scan.length) {
        async function scanSide(side: keyof Check) {
          const found: Choice[] = []
          for (const l of scan) {
            controller.signal.throwIfAborted()
            if (l.side === side && !l.tracks) found.push({ ...(await load(l, side)), side })
          }
          return found
        }
        const results = await Promise.all([scanSide('apple'), scanSide('spotify')])
        if (!controller.signal.aborted) setScanned((previous) => [...previous, ...results.flat()])
      }
      for (const [i, pair] of batch.entries()) {
        if (controller.signal.aborted) break
        if (batch.length > 1) setReading('Checking pair ' + (i + 1) + ' of ' + batch.length + '…')
        const [appleList, spotifyList] = await Promise.all([
          load(pair.apple, 'apple'),
          load(pair.spotify, 'spotify'),
        ])
        if (!controller.signal.aborted)
          setChecks((prev) => [...prev, { apple: appleList, spotify: spotifyList }])
      }
    } catch {
      if (!controller.signal.aborted) {
        controller.abort()
        setError('Couldn’t read every track. Stopped checking. Completed comparisons are still available.')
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
      <PlaylistPicker
        lists={lists}
        selected={selected}
        disabled={!!reading}
        change={(next) => {
          setSelected(next)
          showAll(false)
          setError('')
        }}
      />
      {!!selected.length && (
        <div className="pairHeading selectionSummary">
          <strong role="status">
            {selected.length} selected · {pairs.length} {pairs.length === 1 ? 'pair' : 'pairs'} to check
          </strong>
          {canScan && (
            <button className="light" disabled={!!reading || paused} onClick={() => void compare([], picks)}>
              Find matches by tracks
            </button>
          )}
          {pairs.length > 1 && (
            <button disabled={!!reading || paused} onClick={() => void compare(pairs)}>
              Compare {pairs.length} pairs
            </button>
          )}
        </div>
      )}
      {selected.length > 0 && pairs.length > 0 && (
        <p className="syncHint">Two-way additions · keep both covers and track order</p>
      )}
      {remaining.map((l) => (
        <div className="pairRow" key={l.side + l.id}>
          <div className="pairInfo">
            <PairName list={l} apple={l.side === 'apple'} />
            <p>No clear match on {l.side === 'apple' ? 'Spotify' : 'Apple Music'}</p>
          </div>
          {manualAvailable && (
            <button
              className="light"
              disabled={!!reading}
              onClick={() => {
                setLeft(l.side === 'apple' ? l.id : onlyPick('apple'))
                setRight(l.side === 'spotify' ? l.id : onlyPick('spotify'))
                if (picker.current) {
                  picker.current.open = true
                  picker.current.querySelectorAll('select')[l.side === 'apple' ? 1 : 0]?.focus()
                }
              }}
            >
              Choose match
            </button>
          )}
        </div>
      ))}
      {!selected.length && !pairs.length && !checks.length && (
        <p>
          {appleLists.length && spotifyLists.length
            ? 'No clear pairs yet. Choose two playlists to compare.'
            : 'No more playlists to compare.'}
        </p>
      )}
      {pairs.slice(0, all || selected.length ? undefined : 4).map((pair) => (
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
          {(!selected.length || pairs.length === 1) && (
            <button className="light" disabled={!!reading || paused} onClick={() => void compare([pair])}>
              {pair.evidence === 'recordings' ? 'Review' : 'Compare'}
            </button>
          )}
        </div>
      ))}
      {!selected.length && !all && pairs.length > 4 && (
        <button className="light" onClick={() => showAll(true)}>
          Show all {pairs.length} pairs
        </button>
      )}
      {manualAvailable && (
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
                if (a && s) void compare([{ apple: a, spotify: s }])
              }}
            >
              {duplicate ? 'Compared' : 'Check pair'}
            </button>
          </div>
        </details>
      )}
      {reading && (
        <div className="pairRow">
          <p role="status">{reading}</p>
          <button className="light" onClick={() => active.current?.abort()}>
            Stop
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {scanned.length > 0 && checked.length === 0 && (
        <button className="light" disabled={!!reading} onClick={() => setScanned([])}>
          Clear track checks
        </button>
      )}
      {checked.length > 0 && (
        <section className="pairChecks">
          <div className="pairHeading">
            <h3>Checked this visit</h3>
            <button
              className="light"
              disabled={!!reading}
              onClick={() => {
                setChecks([])
                setScanned([])
              }}
            >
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
                    {result.matched} shared recording
                    {result.matched === 1 ? '' : 's'}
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
  const [linked, setLinked] = useState<Linked[]>()
  const [unavailable, setUnavailable] = useState(false)
  return (
    <div className="syncHome">
      <Header home />
      <h1>Your music</h1>
      {children}
      <PairControls
        linked={linked}
        onLinked={setLinked}
        unavailable={unavailable}
        setUnavailable={setUnavailable}
        client={props.client}
        apple={apple}
        sources={props.sources}
        targets={props.targets}
      />
      <section className="suggestions">
        <h2>Find playlists</h2>
        {apple && spotify && !busy && !error ? (
          linked && props.scheduleReady ? (
            <fieldset className="pairWorkspace" disabled={unavailable}>
              <Comparisons
                key={JSON.stringify([props.activeTarget, linked.map((r) => r.id).sort()])}
                {...props}
                linked={linked}
              />
            </fieldset>
          ) : unavailable ? null : (
            <p>Checking existing syncs…</p>
          )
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
