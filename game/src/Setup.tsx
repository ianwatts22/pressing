import { useEffect, useRef, useState } from 'react'
import { dealFirst } from './deal'
import { buildDeck, startGame, type Game } from './game'
import { HowToPlay } from './HowToPlay'
import { Invite } from './Invite'
import { Closed, newSeats, openRoom, seatAll, setPlaying, type Room } from './room'
import { newSeat, SeatForm, type Seat } from './SeatForm'
import { Sheet } from './Sheet'
import { loadSong } from './sources'

type Lobby = { seats: Seat[]; room?: Room }
type Props = Lobby & { change: (change: (now: Lobby) => Lobby) => void; start: (game: Game) => void }

const targets = [5, 7, 10]
const maxSeats = 8
const checkEvery = 4000
const count = (seat: Seat) => seat.sources.reduce((sum, source) => sum + source.tracks.length, 0)

export function Setup({ seats, room, change, start }: Props) {
  const [editing, setEditing] = useState<Seat>()
  const [inviting, setInviting] = useState(false)
  const [opening, setOpening] = useState(false)
  const [target, setTarget] = useState(7)
  const [dealing, setDealing] = useState(false)
  const [problem, setProblem] = useState('')
  const latest = useRef(seats)
  latest.current = seats
  const starting = useRef(false)

  useEffect(() => {
    if (!room) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function check(from: Room) {
      let next = from
      try {
        if (!document.hidden && !starting.current) {
          const { seats: arriving, after } = await newSeats(from)
          if (!live) return
          next = { ...from, after }
          if (arriving.length) {
            change((now) => ({ seats: seatAll(now.seats, arriving), room: next }))
          }
        }
      } catch (error) {
        if (live && error instanceof Closed) {
          setInviting(false)
          return change((now) => ({ seats: now.seats }))
        }
      }
      if (live) timer = setTimeout(check, checkEvery, next)
    }
    setPlaying(room, false).catch(() => {})
    check(room)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [room?.id])

  async function invite() {
    setProblem('')
    if (room) return setInviting(true)
    setOpening(true)
    try {
      const opened = await openRoom()
      change((now) => ({ ...now, room: opened }))
      setInviting(true)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not open the game to friends')
    } finally {
      setOpening(false)
    }
  }

  async function begin() {
    setDealing(true)
    setProblem('')
    starting.current = true
    // Anyone who joins after this is told they're in the next game, so collect everyone before it.
    if (room) {
      try {
        await setPlaying(room, true)
        const { seats: arriving, after } = await newSeats(room)
        if (arriving.length) {
          change((now) => ({ seats: seatAll(now.seats, arriving), room: { ...room, after } }))
        }
      } catch {
        // The people already here can still play without the room.
      }
    }
    if (await deal()) return
    starting.current = false
    setDealing(false)
    if (room) setPlaying(room, false).catch(() => {})
  }

  async function deal(): Promise<boolean> {
    const seats = latest.current
    const shuffled = buildDeck(seats.map((seat) => ({ player: seat.id, sources: seat.sources })))
    const dealt = await dealFirst(shuffled, seats.length, loadSong).catch(() => undefined)
    // Someone joined or changed songs while these loaded.
    if (latest.current !== seats && latest.current.length) return deal()
    if (!dealt) {
      setProblem('Could not load songs. Check your connection and try again.')
      return false
    }
    const { first, deck } = dealt
    if (first.length < seats.length || deck.length < seats.length) {
      setProblem('Not enough playable songs. Add another playlist.')
      return false
    }
    start(startGame(seats, first, deck, target))
    return true
  }

  const save = (seat: Seat) => {
    change((now) => ({ ...now, seats: seatAll(now.seats, [seat]) }))
    setEditing(undefined)
  }
  const known = editing && seats.some(({ id }) => id === editing.id)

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
        <HowToPlay />
      </header>

      <ul className="seats" aria-live="polite">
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
        {seats.length < maxSeats && (
          <>
            <li>
              <button className="seat add" disabled={opening} onClick={invite}>
                <strong>{opening ? 'Making a link…' : 'Invite friends'}</strong>
                <span>They add songs from their own phones</span>
              </button>
            </li>
            <li>
              <button className="seat add" onClick={() => setEditing(newSeat())}>
                <strong>Add {seats.length ? 'a player' : 'yourself'} here</strong>
                <span>A name and a playlist, on this phone</span>
              </button>
            </li>
          </>
        )}
      </ul>

      <footer className="bar">
        {problem && <p role="alert">{problem}</p>}
        {seats.length > 0 && (
          <>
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
            <button className="primary" disabled={dealing} onClick={begin}>
              {dealing ? 'Dealing…' : 'Start game'}
            </button>
          </>
        )}
      </footer>

      {inviting && room && (
        <Sheet label="Invite friends" close={() => setInviting(false)}>
          <Invite room={room} names={seats.map((seat) => seat.name)} close={() => setInviting(false)} />
        </Sheet>
      )}

      {editing && (
        <Sheet label="Player" close={() => setEditing(undefined)}>
          <SeatForm seat={editing} save={save} submit="Done">
            <div className="pair">
              <button type="button" className="quiet" onClick={() => setEditing(undefined)}>
                Cancel
              </button>
              {known && (
                <button
                  type="button"
                  className="quiet"
                  onClick={() => {
                    change((now) => ({ ...now, seats: now.seats.filter(({ id }) => id !== editing.id) }))
                    setEditing(undefined)
                  }}
                >
                  Remove player
                </button>
              )}
            </div>
          </SeatForm>
        </Sheet>
      )}
    </main>
  )
}
