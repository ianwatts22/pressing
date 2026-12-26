import { useState } from 'react'
import { sendSeat } from './room'
import { newSeat, SeatForm, type Seat } from './SeatForm'
import { recall, remember } from './storage'

/** What a friend sees after scanning the code: add songs, then put the phone away. */
export function Join({ room }: { room: string }) {
  const key = 'needledrop-join-' + room
  const [seat, setSeat] = useState(() => recall<Seat>(key))
  const [blank] = useState(newSeat)
  const [editing, setEditing] = useState(!seat)

  async function save(next: Seat) {
    await sendSeat(room, next)
    remember(key, next)
    setSeat(next)
    setEditing(false)
  }

  if (seat && !editing) {
    return (
      <main className="setup join">
        <h1>You’re in, {seat.name}</h1>
        <p>Your songs are in the mix. The game plays on the phone you scanned.</p>
        <button className="seat add" onClick={() => setEditing(true)}>
          <strong>Change my songs</strong>
          <span>{seat.sources.map((source) => source.name).join(', ')}</span>
        </button>
      </main>
    )
  }
  return (
    <main className="setup join">
      <h1>Add your songs</h1>
      <p>They get shuffled in with everyone else’s. Pick ones your friends might know.</p>
      <SeatForm seat={seat ?? blank} save={save} submit="Join the game" />
    </main>
  )
}
