import { useEffect, useState } from 'react'
import type { Game } from './game'
import { Play } from './Play'
import { Setup, type Seat } from './Setup'

const key = 'needledrop'
type Saved = { seats: Seat[]; game?: Game }

function restore(): Saved {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as Saved | null) ?? { seats: [] }
  } catch {
    return { seats: [] }
  }
}

export function App() {
  const [saved, setSaved] = useState(restore)
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(saved))
    } catch {
      // Private browsing can refuse storage. The game still runs until the tab closes.
    }
  }, [saved])

  const { seats, game } = saved
  if (game) {
    return (
      <Play
        game={game}
        update={(change) => setSaved((now) => (now.game ? { ...now, game: change(now.game) } : now))}
        leave={() => setSaved({ seats })}
      />
    )
  }
  return (
    <Setup
      seats={seats}
      setSeats={(next) => setSaved({ seats: next })}
      start={(next) => setSaved({ seats, game: next })}
    />
  )
}
