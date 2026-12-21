import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Copy, Search, X } from 'lucide-react'
import { choiceKey, searchPlaylists } from '../engine/selection'
import type { Directory, PickerProps } from './connectedTypes'
import { ServiceName } from './parts'
import './syncPicker.css'

const services = { apple: 'Apple Music', spotify: 'Spotify' }

function publicPlaylists(lists: Directory) {
  return (['apple', 'spotify'] as const)
    .flatMap((side) =>
      lists[side].flatMap((item) => {
        const url = item.shareUrl
        const prefix = side === 'apple' ? 'https://music.apple.com/' : 'https://open.spotify.com/'
        return url?.startsWith(prefix) ? [{ ...item, side, url }] : []
      }),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
}

type Playlist = ReturnType<typeof publicPlaylists>[number]

function Results({ playlists }: { playlists: Playlist[] }) {
  const [pending, setPending] = useState(false)
  const [copied, setCopied] = useState<Playlist>()
  const [manual, setManual] = useState<Playlist>()
  useEffect(() => {
    if (!copied) return
    const timeout = window.setTimeout(() => setCopied(undefined), 2500)
    return () => window.clearTimeout(timeout)
  }, [copied])
  async function copy(item: Playlist) {
    setCopied(undefined)
    setManual(undefined)
    setPending(true)
    try {
      await navigator.clipboard.writeText(item.url)
      setCopied(item)
    } catch {
      setManual(item)
    } finally {
      setPending(false)
    }
  }

  const names = new Map<string, number>()
  const label = (item: Playlist) => item.side + ':' + item.name.trim().toLowerCase()
  for (const item of playlists) names.set(label(item), (names.get(label(item)) ?? 0) + 1)
  if (!playlists.length) return <p role="status">No public match. Try searching by playlist name.</p>
  return (
    <>
      <div className="pairResults" role="group" aria-label="Public playlists">
        {playlists.map((item) => (
          <button key={choiceKey(item, item.side)} disabled={pending} onClick={() => copy(item)}>
            <span>
              <b>{item.name}</b>
              <span className="pairMeta">
                <ServiceName name={services[item.side]} />
                {item.count !== undefined &&
                  item.count.toLocaleString() + (item.count === 1 ? ' track' : ' tracks')}
              </span>
              {(names.get(label(item)) ?? 0) > 1 && <small>{item.id}</small>}
            </span>
            <span className="line" aria-live="polite">
              {copied === item ? (
                <>
                  <Check /> Copied
                </>
              ) : (
                <>
                  <Copy /> Copy link
                </>
              )}
            </span>
          </button>
        ))}
      </div>
      {manual && (
        <p role="status">
          <label>
            Copy this {services[manual.side]} link manually.
            <input value={manual.url} readOnly autoFocus onFocus={(e) => e.target.select()} />
          </label>
        </p>
      )}
    </>
  )
}

export function SharePicker({ directory, close }: Pick<PickerProps, 'directory' | 'close'>) {
  const [lists, setLists] = useState<Playlist[]>()
  const [query, setQuery] = useState('')
  const [failed, setFailed] = useState(false)
  const started = useRef(false)
  async function load() {
    setFailed(false)
    try {
      setLists(publicPlaylists(await directory()))
    } catch {
      setFailed(true)
    }
  }
  useEffect(() => {
    if (started.current) return
    started.current = true
    void load()
  }, [])

  return (
    <section className="syncPicker" aria-label="Share a playlist">
      <div className="pairHeading">
        <h2>Share a playlist</h2>
        <button className="bare" aria-label="Close playlist sharing" onClick={close}>
          <X />
        </button>
      </div>
      {failed ? (
        <>
          <p role="alert">Couldn’t load your playlists.</p>
          <button onClick={load}>Try again</button>
        </>
      ) : !lists ? (
        <p role="status">Loading playlists…</p>
      ) : !lists.length ? (
        <p role="status">No public playlist links found in your connected accounts.</p>
      ) : (
        <>
          <p>Only public playlists appear here.</p>
          <label className="pairFind">
            <Search size={18} aria-hidden />
            <input
              type="search"
              aria-label="Search playlists or paste a link"
              placeholder="Playlist name or link"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <Results key={query} playlists={searchPlaylists(lists, query) as Playlist[]} />
        </>
      )}
      <div className="musicFoot">
        <a href="/studio?tracklist=1">
          Share a DJ tracklist <ArrowRight size={15} />
        </a>
      </div>
    </section>
  )
}
