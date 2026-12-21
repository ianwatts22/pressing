import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  ChevronRight,
  Globe2,
  LoaderCircle,
  Search,
} from 'lucide-react'
import { siApplemusic, siSpotify } from 'simple-icons'
import { choiceKey, planSelection, searchPlaylists } from '../engine/selection'
import type { Directory, Entry, PickerProps, Preview } from './connectedTypes'
import './syncPicker.css'

export const services = { apple: 'Apple Music', spotify: 'Spotify' }
type Side = keyof typeof services
type Selection = Partial<Record<Side, Entry>>
const sides = ['apple', 'spotify'] as const
const tracks = (n: number) => n.toLocaleString() + (n === 1 ? ' track' : ' tracks')

const messages: Record<string, string> = {
  busy: 'Another check is running. Try again in a moment.',
  cooldown: 'Spotify has paused requests. Try again later.',
  reconnect: 'A music connection has expired. Reconnect before trying again.',
  changed: 'A playlist changed. Check your selection and preview it again.',
  permission: 'Choose playlists you own and can edit on both services.',
  linked: 'One of these playlists is already linked. Choose a different playlist.',
  expired: 'This preview expired. Check the playlists again.',
  denied: 'This account doesn’t have access.',
}
function message(error: unknown, fallback: string) {
  const code = (error as { data?: { code?: string } } | null)?.data?.code
  return (code && Object.hasOwn(messages, code) && messages[code]) || fallback
}

export function useDirectory(directory: PickerProps['directory']) {
  const [lists, setLists] = useState<Directory>()
  const [failed, setFailed] = useState('')
  const started = useRef(false)
  async function load() {
    setFailed('')
    setLists(undefined)
    try {
      setLists(await directory())
    } catch (e) {
      setFailed(message(e, 'Couldn’t load your playlists. Try again.'))
    }
  }
  useEffect(() => {
    if (started.current) return
    started.current = true
    void load()
  }, [])
  const status = failed ? (
    <>
      <p role="alert">{failed}</p>
      <button onClick={load}>Try again</button>
    </>
  ) : (
    !lists && (
      <p className="pairLoading" role="status">
        <LoaderCircle /> Loading playlists…
      </p>
    )
  )
  return { lists, status, load }
}

export function findLists(lists: Directory, includeLinked = false) {
  const entries = sides.flatMap((side) =>
    lists[side].map((item) => ({ ...item, side, linked: !includeLinked && item.linked })),
  )
  const names = new Map<string, number>()
  const label = (side: Side, name: string) => side + ':' + name.trim().toLowerCase()
  for (const entry of entries) {
    const key = label(entry.side, entry.name)
    names.set(key, (names.get(key) ?? 0) + 1)
  }
  const matches = new Map<string, string>()
  if (!includeLinked) {
    for (const { apple, spotify, exact } of planSelection(lists.apple, lists.spotify, []).pairs) {
      if (exact) matches.set(apple.id, spotify.id)
    }
  }
  return {
    choices: entries.sort((a, b) => Number(!!a.linked) - Number(!!b.linked) || a.name.localeCompare(b.name)),
    duplicate: (side: Side, item: Entry) => (names.get(label(side, item.name)) ?? 0) > 1,
    matches,
  }
}

function Mark({ side }: { side: Side }) {
  const icon = side === 'apple' ? siApplemusic : siSpotify
  return (
    <svg className="pairIcon" width="28" height="28" viewBox="0 0 24 24" fill={'#' + icon.hex} aria-hidden>
      <path d={icon.path} />
    </svg>
  )
}

export function DirectorySearch({
  choices,
  duplicate,
  matches,
  side,
  pick,
  action,
  disabled,
}: ReturnType<typeof findLists> & {
  side?: Side
  pick: (side: Side, item: Entry) => void
  action?: (item: Entry) => ReactNode
  disabled?: boolean
}) {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(25)
  const results = searchPlaylists(choices, query).filter((l) => !side || l.side === side) as typeof choices
  const spotify = new Map(results.filter((l) => l.side === 'spotify' && !l.linked).map((l) => [l.id, l]))
  const paired = new Set<string>()
  const suggestions = []
  if (!side && matches.size) {
    for (const item of results) {
      if (item.side !== 'apple' || item.linked) continue
      const other = spotify.get(matches.get(item.id) ?? '')
      if (!other) continue
      paired.add(choiceKey(item, item.side))
      paired.add(choiceKey(other, other.side))
      suggestions.push({ item, other })
      if (suggestions.length === 3) break
    }
  }
  const remaining = results.filter((item) => !paired.has(choiceKey(item, item.side)))
  return (
    <>
      <label className="pairFind">
        <Search size={19} aria-hidden />
        <input
          type="search"
          aria-label="Search playlists or paste a link"
          placeholder="Playlist name or link"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setLimit(25)
          }}
          onKeyDown={(e) => {
            const entry = results[0]
            const single = results.length === 1 || (suggestions.length === 1 && !remaining.length)
            if (
              e.key === 'Enter' &&
              !e.nativeEvent.isComposing &&
              single &&
              entry &&
              !entry.linked &&
              !disabled &&
              !action
            )
              pick(entry.side, entry)
          }}
        />
      </label>
      {!results.length && (
        <p role="status" className="pairEmpty">
          {query ? 'No matching playlist. Try a different name or link.' : 'No playlists available.'}
        </p>
      )}
      {suggestions.length > 0 && (
        <section className="pairResults" aria-label="Suggested pairs">
          <h2>Suggested pairs</h2>
          {suggestions.map(({ item, other }) => (
            <button className="pairRow" key={item.id} onClick={() => pick(item.side, item)}>
              <span className="pairDuo">
                <Mark side="apple" />
                <Mark side="spotify" />
              </span>
              <span>
                <b>{item.name}</b>
                <small>
                  Apple Music{item.count !== undefined && ' (' + item.count.toLocaleString() + ')'} · Spotify
                  {other.count !== undefined && ' (' + other.count.toLocaleString() + ')'}
                </small>
              </span>
              <ArrowRight aria-hidden />
            </button>
          ))}
        </section>
      )}
      {remaining.length > 0 && (
        <section className="pairResults" aria-label={action ? 'Public playlists' : 'Connected playlists'}>
          <h2>
            {suggestions.length
              ? 'Other playlists'
              : query
                ? 'Search results'
                : action
                  ? 'Public playlists'
                  : 'Your playlists'}
          </h2>
          {remaining.slice(0, limit).map((item) => (
            <button
              className="pairRow"
              key={choiceKey(item, item.side)}
              disabled={item.linked || disabled}
              onClick={() => pick(item.side, item)}
            >
              <Mark side={item.side} />
              <span>
                <b>{item.name}</b>
                <small>
                  {services[item.side]}
                  {item.count !== undefined && ' · ' + tracks(item.count)}
                </small>
                {duplicate(item.side, item) && <small>{item.id}</small>}
              </span>
              {item.linked ? <small>Linked</small> : action ? action(item) : <ChevronRight aria-hidden />}
            </button>
          ))}
          {limit < remaining.length && (
            <button className="pairMore" onClick={() => setLimit(limit + 25)}>
              Show more playlists
            </button>
          )}
        </section>
      )}
    </>
  )
}

export function SyncPicker({ directory, preview, confirm, close }: PickerProps) {
  const { lists, status } = useDirectory(directory)
  const [selection, select] = useState<Selection>({})
  const [suggested, suggest] = useState(false)
  const [result, setResult] = useState<Preview>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'checking' | 'starting'>()
  const index = useMemo(() => lists && findLists(lists), [lists])
  const { apple, spotify } = selection
  const selected = apple || spotify
  const ready = apple && spotify
  const missing = ready ? undefined : apple ? 'spotify' : spotify ? 'apple' : undefined
  const title = useRef<HTMLHeadingElement>(null)

  function pick(side: Side, item: Entry) {
    if (!lists || item.linked) return
    const next: Selection = { ...selection, [side]: item }
    const other = side === 'apple' ? 'spotify' : 'apple'
    if (!next[other]) {
      const pair = planSelection(lists.apple, lists.spotify, [choiceKey(item, side)]).pairs[0]
      if (pair?.exact) {
        const match = lists[other].find((l) => l.id === pair[other].id)
        if (match && !match.linked) {
          next[other] = match
          suggest(true)
        }
      }
    }
    setError('')
    select(next)
    window.scrollTo(0, 0)
    title.current?.focus({ preventScroll: true })
  }
  function change(side?: Side) {
    setError('')
    setResult(undefined)
    suggest(false)
    select(side ? { ...selection, [side]: undefined } : {})
    window.scrollTo(0, 0)
    title.current?.focus({ preventScroll: true })
  }
  async function check() {
    if (!apple || !spotify || busy) return
    setError('')
    setBusy('checking')
    try {
      setResult(
        await preview({
          apple: apple.id,
          appleName: apple.name,
          spotify: spotify.id,
          spotifyName: spotify.name,
        }),
      )
    } catch (e) {
      setError(message(e, 'Couldn’t check both playlists. Try the preview again.'))
    } finally {
      setBusy(undefined)
    }
  }
  async function enable() {
    if (!result || busy) return
    setBusy('starting')
    try {
      await confirm(result.ticket)
      // Only return home if this picker is still on screen.
      if (title.current) close()
    } catch (e) {
      setError(message(e, 'Couldn’t confirm the sync. Check your account before trying again.'))
      setResult(undefined)
      setBusy(undefined)
    }
  }

  return (
    <section className="syncPicker" aria-label="New playlist sync">
      {selected && (
        <button className="pairBack" disabled={!!busy} onClick={() => change()}>
          <ArrowLeft />
          All playlists
        </button>
      )}
      <h1 ref={title} tabIndex={-1}>
        {result
          ? 'Sync preview'
          : ready
            ? 'Review your pair'
            : missing
              ? 'Choose from ' + services[missing]
              : 'Sync playlists'}
      </h1>
      {status}
      {index && (
        <>
          {!selected && <p className="pairLead">Pick a playlist or a suggested pair to sync daily.</p>}
          {ready && !result && (
            <p className="pairLead">
              {suggested && 'Matched by name. '}Previewing won’t change either playlist.
            </p>
          )}
          {result && (
            <p role="status" className="pairLead">
              {tracks(result.shared)} in common · {result.held.toLocaleString()} held back
              {result.deferred > 0 && ' · ' + result.deferred.toLocaleString() + ' to check on later days'}
            </p>
          )}
          {selected && (
            <div className="pairSelection">
              {sides.map((side) => {
                const item = selection[side]
                if (!item) return null
                const isApple = side === 'apple'
                const count = result ? (isApple ? result.appleCount : result.spotifyCount) : item.count
                const visibility =
                  result && (isApple ? result.appleVisibility : result.public ? 'public' : 'private')
                const additions = result && (isApple ? result.toApple : result.toSpotify)
                return (
                  <div className="pairRow" key={side}>
                    <Mark side={side} />
                    <span>
                      <b>{item.name}</b>
                      <small>
                        {services[side]}
                        {count !== undefined && ' · ' + tracks(count)}
                        {visibility && ' · ' + (visibility === 'unknown' ? 'Visibility unknown' : visibility)}
                      </small>
                      {index.duplicate(side, item) && <small>{item.id}</small>}
                      {result && (
                        <strong>
                          {additions ? 'Up to ' + tracks(additions) + ' to add' : 'No additions planned'}
                        </strong>
                      )}
                    </span>
                    <button
                      className="pairChange"
                      aria-label={'Change ' + services[side] + ' playlist'}
                      disabled={!!busy}
                      onClick={() => change(side)}
                    >
                      Change
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          {ready ? (
            <>
              {result && (
                <>
                  <p className="pairInfo">
                    We’ll add verified tracks both ways now and once a day. Existing tracks, order and covers
                    stay the same.
                  </p>
                  {(result.public || result.appleVisibility !== 'private') && (
                    <p className="pairNotice">
                      <Globe2 size={16} />
                      Anyone who can see a playlist can see new additions.
                    </p>
                  )}
                </>
              )}
              {error && <p role="alert">{error}</p>}
              {result ? (
                <button key="confirm" className="primary pairAction" disabled={!!busy} onClick={enable}>
                  <ArrowRightLeft />
                  {busy ? 'Starting sync…' : 'Start daily sync'}
                </button>
              ) : (
                <button key="preview" className="primary pairAction" disabled={!!busy} onClick={check}>
                  {busy ? 'Checking playlists…' : 'Preview sync'} {busy ? <LoaderCircle /> : <ArrowRight />}
                </button>
              )}
            </>
          ) : (
            <>
              {lists && lists.spotifyAccess !== 'both' && missing !== 'apple' && (
                <p className="pairAccess">Spotify access covers {lists.spotifyAccess} playlists only.</p>
              )}
              <DirectorySearch key={missing || 'both'} {...index} side={missing} pick={pick} />
            </>
          )}
        </>
      )}
    </section>
  )
}
