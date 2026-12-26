import { useEffect, useState } from 'react'
import type { Game } from './game'
import { Join } from './Join'
import { Play } from './Play'
import type { Room } from './room'
import type { Seat } from './SeatForm'
import { Setup } from './Setup'
import { recall, remember } from './storage'

const key = 'needledrop'
type Saved = { seats: Seat[]; room?: Room; game?: Game }

const joining = new URLSearchParams(location.search).get('join')

export const App = () => (joining ? <Join room={joining} /> : <Table />)

function Table() {
  const [saved, setSaved] = useState(() => recall<Saved>(key) ?? { seats: [] })
  useEffect(() => remember(key, saved), [saved])

  const { seats, room, game } = saved
  if (game) {
    return (
      <Play
        game={game}
        update={(change) => setSaved((now) => (now.game ? { ...now, game: change(now.game) } : now))}
        leave={() => setSaved((now) => ({ ...now, game: undefined }))}
      />
    )
  }
  return (
    <Setup
      seats={seats}
      room={room}
      change={setSaved}
      start={(next) => setSaved((now) => ({ ...now, game: next }))}
    />
  )
}
