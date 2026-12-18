import { useMemo, useState } from 'react'
import { Check, Plus, Search, X } from 'lucide-react'
import { choiceKey, searchPlaylists, type Choice } from '../../engine/selection'
import { ServiceIcon } from './Header'

const key = (l: Choice) => choiceKey(l, l.side)
const platform = (l: Choice) => (l.side === 'apple' ? 'Apple Music' : 'Spotify')

export function PlaylistPicker({
  lists,
  selected,
  change,
  disabled,
}: {
  lists: Choice[]
  selected: string[]
  change: (next: string[]) => void
  disabled: boolean
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const results = useMemo(() => searchPlaylists(lists, query), [lists, query])
  const chosen = lists.filter((l) => selected.includes(key(l)))
  const duplicates = useMemo(() => {
    const counts = new Map<string, number>()
    for (const l of lists) {
      const name = l.side + l.name.trim().toLowerCase()
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return counts
  }, [lists])
  function label(l: Choice) {
    return (duplicates.get(l.side + l.name.trim().toLowerCase()) ?? 0) > 1 ? l.name + ' · ' + l.id : l.name
  }
  function toggle(l: Choice) {
    const id = key(l)
    change(selected.includes(id) ? selected.filter((k) => k !== id) : [...selected, id])
    if (results.length === 1 && query) {
      setQuery('')
      setOpen(false)
    }
  }
  return (
    <div
      className="playlistPicker"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false)
      }}
    >
      <div className="searchLine">
        <Search size={19} aria-hidden />
        <input
          type="search"
          aria-label="Search playlists or paste a link"
          placeholder="Search playlists or paste a link"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={query}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value)
            setOpen(true)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              if (open && results.length === 1) toggle(results[0]!)
              else setOpen(true)
            }
          }}
        />
        {open && (
          <button
            className="light"
            onClick={() => {
              setOpen(false)
              setQuery('')
            }}
          >
            Done
          </button>
        )}
      </div>
      {open && (
        <div className="playlistResults" role="group" aria-label="Connected playlists">
          {!results.length && (
            <p role="status">No available playlist found. Try its name in Apple Music or Spotify.</p>
          )}
          {results.map((l) => {
            const active = selected.includes(key(l))
            return (
              <button key={key(l)} disabled={disabled} aria-pressed={active} onClick={() => toggle(l)}>
                <ServiceIcon apple={l.side === 'apple'} />
                <span>
                  {label(l)}
                  <small>
                    {platform(l)}
                    {l.count !== undefined
                      ? ' · ' + l.count.toLocaleString() + (l.count === 1 ? ' track' : ' tracks')
                      : ''}
                  </small>
                </span>
                {active ? <Check size={17} /> : <Plus size={17} />}
              </button>
            )
          })}
        </div>
      )}
      {!!chosen.length && (
        <div className="picked">
          {chosen.map((l) => (
            <button
              key={key(l)}
              className="light"
              disabled={disabled}
              onClick={() => toggle(l)}
              aria-label={'Remove ' + label(l) + ' from selection, ' + platform(l)}
            >
              <ServiceIcon apple={l.side === 'apple'} />
              <span>{label(l)}</span>
              <X size={14} />
            </button>
          ))}
          <button
            className="light"
            disabled={disabled}
            onClick={() => {
              change([])
              setQuery('')
              setOpen(false)
            }}
          >
            Clear selection
          </button>
        </div>
      )}
    </div>
  )
}
