import { useState, type FormEvent, type ReactNode } from 'react'
import type { Source } from './game'
import { hitsMix, readPaste } from './sources'

export type Seat = { id: string; name: string; sources: Source[] }
export const newSeat = (): Seat => ({ id: crypto.randomUUID(), name: '', sources: [] })

type Props = { seat: Seat; save: (seat: Seat) => void | Promise<void>; submit: string; children?: ReactNode }

export function SeatForm({ seat, save, submit: label, children }: Props) {
  const [name, setName] = useState(seat.name)
  const [sources, setSources] = useState(seat.sources)
  const [paste, setPaste] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  async function add(read: () => Promise<Source[]>) {
    setBusy(true)
    setProblem('')
    try {
      const found = await read()
      const next = [...sources, ...found]
      setSources(next)
      setPaste('')
      return next
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not read that')
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const ready = paste.trim() ? await add(() => readPaste(paste)) : sources
    if (!ready) return
    if (!ready.length) return setProblem('Add a playlist, or use the hits mix')
    setBusy(true)
    setProblem('')
    try {
      await save({ ...seat, name: name.trim(), sources: ready })
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not save that')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="player" onSubmit={submit}>
      <label>
        Name
        <input
          required
          maxLength={20}
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label>
        Playlist
        <textarea
          rows={3}
          value={paste}
          placeholder="SoundCloud or Deezer link, or one “Artist - Title” per line"
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => setPaste(event.target.value)}
        />
      </label>
      {sources.length > 0 && (
        <ul className="sources">
          {sources.map((source, i) => (
            <li key={i}>
              <span>
                {source.name}, {source.tracks.length} songs
              </span>
              <button type="button" onClick={() => setSources(sources.filter((_, at) => at !== i))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {problem && <p role="alert">{problem}</p>}
      <button
        type="button"
        className="quiet"
        disabled={busy}
        onClick={() => add(async () => [await hitsMix()])}
      >
        No playlist? Use a hits mix
      </button>
      <button className="primary" disabled={busy}>
        {busy ? 'One moment…' : label}
      </button>
      {children}
    </form>
  )
}
