import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRightLeft, ChevronRight, Search, X } from 'lucide-react'
import { choiceKey, planSelection, searchPlaylists } from '../engine/selection'
import type { Directory, Entry, PickerProps, Preview } from './connectedTypes'
import { ServiceName } from './parts'
import './syncPicker.css'

const services = { apple: 'Apple Music', spotify: 'Spotify' }
type Side = keyof typeof services
type Selection = Partial<Record<Side, Entry>>
const sides = ['apple', 'spotify'] as const
const tracks = (n: number) => n.toLocaleString() + (n === 1 ? ' track' : ' tracks')

const messages: Record<string, string> = {
  busy: 'Another check is running. Try again in a moment.',
  cooldown: 'Spotify needs a break. Try again later.',
  reconnect: 'A music connection has expired. Reconnect before starting a sync.',
  changed: 'A playlist changed. Check your selection and preview it again.',
  permission: 'Choose playlists you own and can edit on both services.',
  linked: 'One of these playlists is already linked. Choose a different playlist.',
  expired: 'This preview expired. Check the playlists again.',
  denied: 'This account can’t start a sync.',
}
function message(error: unknown, fallback: string) {
  const code = (error as { data?: { code?: string } } | null)?.data?.code
  return (code && Object.hasOwn(messages, code) && messages[code]) || fallback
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
  return {
    choices: entries.sort((a, b) => Number(!!a.linked) - Number(!!b.linked) || a.name.localeCompare(b.name)),
    duplicate: (side: Side, item: Entry) => (names.get(label(side, item.name)) ?? 0) > 1,
  }
}

export function DirectorySearch({
  choices,
  duplicate,
  side,
  pick,
}: ReturnType<typeof findLists> & {
  side?: Side
  pick: (side: Side, item: Entry) => void
}) {
  const [query, setQuery] = useState('')
  const results = searchPlaylists(choices, query).filter((l) => !side || l.side === side) as typeof choices
  return (
    <>
      <label className="pairFind">
        <Search size={18} aria-hidden />
        <input
          type="search"
          aria-label="Search playlists or paste a link"
          placeholder="Search playlists or paste a link"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            const entry = results[0]
            if (
              e.key === 'Enter' &&
              !e.nativeEvent.isComposing &&
              results.length === 1 &&
              entry &&
              !entry.linked
            )
              pick(entry.side, entry)
          }}
        />
      </label>
      <div className="pairResults" role="group" aria-label="Connected playlists" key={query}>
        {!results.length && (
          <p role="status">
            {query ? 'No match. Try searching by playlist name.' : 'No playlists available.'}
          </p>
        )}
        {results.map((item) => {
          return (
            <button
              key={choiceKey(item, item.side)}
              disabled={item.linked}
              onClick={() => pick(item.side, item)}
            >
              <span>
                <b>{item.name}</b>
                <span className="pairMeta">
                  <ServiceName name={services[item.side]} />
                  {item.count !== undefined && tracks(item.count)}
                </span>
                {duplicate(item.side, item) && <small>{item.id}</small>}
              </span>
              {item.linked ? <small>Linked</small> : <ChevronRight />}
            </button>
          )
        })}
      </div>
    </>
  )
}

export function SyncPicker({ directory, preview, confirm, close }: PickerProps) {
  const [lists, setLists] = useState<Directory>()
  const [selection, select] = useState<Selection>({})
  const [suggested, suggest] = useState<Side>()
  const [result, setResult] = useState<Preview>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'loading' | 'checking' | 'starting' | undefined>('loading')
  const started = useRef(false)
  const index = useMemo(() => lists && findLists(lists), [lists])
  const { apple, spotify } = selection
  const missing = apple ? 'spotify' : spotify ? 'apple' : undefined

  async function load() {
    setError('')
    setBusy('loading')
    try {
      setLists(await directory())
    } catch (e) {
      setError(message(e, 'Couldn’t load your playlists. Try again.'))
    } finally {
      setBusy(undefined)
    }
  }
  useEffect(() => {
    if (started.current) return
    started.current = true
    void load()
  }, [])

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
          suggest(other)
        }
      }
    }
    setError('')
    select(next)
  }
  function change(side: Side) {
    setError('')
    setResult(undefined)
    suggest(undefined)
    select({ ...selection, [side]: undefined })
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
      close()
    } catch (e) {
      setError(message(e, 'Couldn’t confirm the sync. Check your account before trying again.'))
      setResult(undefined)
      setBusy(undefined)
    }
  }

  return (
    <section className="syncPicker" aria-label="New playlist sync">
      <div className="pairHeading">
        <h2>{result ? 'Sync preview' : 'Sync playlists'}</h2>
        <button className="bare" aria-label="Close sync setup" disabled={busy === 'starting'} onClick={close}>
          <X />
        </button>
      </div>
      {busy === 'loading' && <p role="status">Loading Apple Music and Spotify playlists…</p>}
      {index && (
        <>
          <div className="pairSelection">
            {sides.map((side) => {
              const item = selection[side]
              if (!item) return null
              const isApple = side === 'apple'
              const count = result ? (isApple ? result.appleCount : result.spotifyCount) : item.count
              const visibility =
                result && (isApple ? result.appleVisibility : result.public ? 'public' : 'private')
              return (
                <article key={side}>
                  <span className="pairMeta">
                    <ServiceName name={services[side]} />
                    {visibility && (
                      <span>{visibility === 'unknown' ? 'Visibility unknown' : visibility}</span>
                    )}
                  </span>
                  <h3>{item.name}</h3>
                  {index.duplicate(side, item) && <small>{item.id}</small>}
                  {count !== undefined && <p>{tracks(count)}</p>}
                  {result ? (
                    <strong>
                      {(isApple ? result.toApple : result.toSpotify)
                        ? 'Up to ' + tracks(isApple ? result.toApple : result.toSpotify) + ' to add'
                        : 'No additions needed'}
                    </strong>
                  ) : (
                    suggested === side && <strong>Matched by name</strong>
                  )}
                  <button
                    className="text"
                    aria-label={'Change ' + services[side] + ' playlist'}
                    disabled={!!busy}
                    onClick={() => change(side)}
                  >
                    Change
                  </button>
                </article>
              )
            })}
          </div>
          {apple && spotify ? (
            <>
              {result ? (
                <>
                  <p role="status">
                    {result.shared.toLocaleString()} shared · {result.held.toLocaleString()} held back
                    {result.deferred > 0 &&
                      ' · ' + result.deferred.toLocaleString() + ' to check on later days'}
                  </p>
                  <p>
                    We’ll add verified matches both ways now and once a day. Existing tracks, order and covers
                    stay the same.
                  </p>
                  {(result.public || result.appleVisibility !== 'private') && (
                    <p className="warn">Anyone who can see a playlist can see new additions.</p>
                  )}
                  <button className="primary" disabled={!!busy} onClick={enable}>
                    <ArrowRightLeft />
                    {busy ? 'Starting sync…' : 'Start daily sync'}
                  </button>
                </>
              ) : (
                <>
                  <p>Check both playlists before syncing. Previewing won’t change your music.</p>
                  <button className="primary" disabled={!!busy} onClick={check}>
                    {busy ? 'Checking playlists…' : 'Preview sync'}
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <p>
                {missing
                  ? 'Choose the ' + services[missing] + ' playlist.'
                  : 'Choose a playlist you own. We’ll look for the same name on the other service.'}
              </p>
              {lists && lists.spotifyAccess !== 'both' && missing !== 'apple' && (
                <p>Spotify access covers {lists.spotifyAccess} playlists only.</p>
              )}
              <DirectorySearch key={missing || 'both'} {...index} side={missing} pick={pick} />
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {!lists && !busy && <button onClick={load}>Try again</button>}
    </section>
  )
}
