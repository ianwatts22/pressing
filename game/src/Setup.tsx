import { useEffect, useRef, useState, type FormEvent } from 'react'
import { dealFirst } from './deal'
import { buildDeck, startGame, type Game } from './game'
import { hitsMix, loadSong, readPaste, type Source } from './sources'

export type Seat = { id: string; name: string; sources: Source[] }
type Props = { seats: Seat[]; setSeats: (seats: Seat[]) => void; start: (game: Game) => void }

const targets = [5, 7, 10]
const count = (seat: Seat) => seat.sources.reduce((sum, source) => sum + source.tracks.length, 0)

export function Setup({ seats, setSeats, start }: Props) {
  const [editing, setEditing] = useState<Seat>()
  const [target, setTarget] = useState(7)
  const [dealing, setDealing] = useState(false)
  const [problem, setProblem] = useState('')

  async function deal() {
    setDealing(true)
    setProblem('')
    const shuffled = buildDeck(
      seats.map((seat) => ({ player: seat.id, tracks: seat.sources.flatMap((source) => source.tracks) })),
    )
    const dealt = await dealFirst(shuffled, seats.length, loadSong).catch(() => undefined)
    setDealing(false)
    if (!dealt) return setProblem('Could not load songs. Check your connection and try again.')
    const { first, deck } = dealt
    if (first.length < seats.length || deck.length < seats.length) {
      setProblem('Not enough playable songs. Add another playlist.')
      return
    }
    start(startGame(seats, first, deck, target))
  }

  const save = (seat: Seat) => {
    const known = seats.some(({ id }) => id === seat.id)
    setSeats(known ? seats.map((old) => (old.id === seat.id ? seat : old)) : [...seats, seat])
    setEditing(undefined)
  }

  return (
    <main className="setup">
      <header className="cover">
        <div className="record big" aria-hidden="true">
          <span className="label" />
        </div>
        <h1 aria-label="Needledrop">
          Needle
          <br />
          drop
        </h1>
        <p>Hear a song from someone’s playlist. Put it in the right place in time.</p>
      </header>

      <ul className="seats">
        {seats.map((seat) => (
          <li key={seat.id}>
            <button className="seat" onClick={() => setEditing(seat)}>
              <strong>{seat.name}</strong>
              <span>
                {count(seat)} songs from {seat.sources.map((source) => source.name).join(', ')}
              </span>
            </button>
          </li>
        ))}
        {seats.length < 8 && (
          <li>
            <button
              className="seat add"
              onClick={() => setEditing({ id: crypto.randomUUID(), name: '', sources: [] })}
            >
              <strong>Add {seats.length ? 'another player' : 'the first player'}</strong>
              <span>A name and a playlist</span>
            </button>
          </li>
        )}
      </ul>

      {seats.length > 0 && (
        <footer className="bar">
          <fieldset className="target">
            <legend>Cards to win</legend>
            {targets.map((number) => (
              <label key={number}>
                <input
                  type="radio"
                  name="target"
                  checked={target === number}
                  onChange={() => setTarget(number)}
                />
                <span>{number}</span>
              </label>
            ))}
          </fieldset>
          {problem && <p role="alert">{problem}</p>}
          <button className="primary" disabled={dealing} onClick={deal}>
            {dealing ? 'Dealing…' : 'Start game'}
          </button>
        </footer>
      )}

      {editing && (
        <SeatSheet
          seat={editing}
          save={save}
          close={() => setEditing(undefined)}
          remove={
            seats.some(({ id }) => id === editing.id)
              ? () => {
                  setSeats(seats.filter(({ id }) => id !== editing.id))
                  setEditing(undefined)
                }
              : undefined
          }
        />
      )}
    </main>
  )
}

type SheetProps = { seat: Seat; save: (seat: Seat) => void; close: () => void; remove?: () => void }

function SeatSheet({ seat, save, close, remove }: SheetProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(seat.name)
  const [sources, setSources] = useState(seat.sources)
  const [paste, setPaste] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => dialog.current?.showModal(), [])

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
    save({ ...seat, name: name.trim(), sources: ready })
  }

  return (
    <dialog ref={dialog} className="sheet" onClose={close} aria-label="Player">
      <form onSubmit={submit}>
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
          {busy ? 'Reading songs…' : 'Done'}
        </button>
        <div className="pair">
          <button type="button" className="quiet" onClick={close}>
            Cancel
          </button>
          {remove && (
            <button type="button" className="quiet" onClick={remove}>
              Remove player
            </button>
          )}
        </div>
      </form>
    </dialog>
  )
}
