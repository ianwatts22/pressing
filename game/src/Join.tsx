import { useState } from 'react'
import { sendSeat } from './room'
import { newSeat, SeatForm, type Seat } from './SeatForm'
import { recall, remember } from './storage'

type Joined = Seat & { late?: boolean }

/** What a friend sees after scanning the code: add songs, then put the phone away. */
export function Join({ room }: { room: string }) {
  const key = 'needledrop-join-' + room
  const [seat, setSeat] = useState(() => recall<Joined>(key))
  const [blank] = useState(newSeat)
  const [editing, setEditing] = useState(!seat)

  async function save(next: Seat) {
    const { playing } = await sendSeat(room, next)
    const joined = { ...next, late: playing }
    remember(key, joined)
    setSeat(joined)
    setEditing(false)
  }

  if (seat && !editing) {
    return (
      <main className="setup join">
        <h1>You’re in, {seat.name}</h1>
        <p>
          {seat.late
            ? 'This game has already started, so your songs go in the next one.'
            : 'Your songs are in the mix. The game plays on the phone you scanned.'}
        </p>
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
