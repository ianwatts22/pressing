import type { Seat } from './SeatForm'

export type Room = { id: string; key: string; after: number }

export class Closed extends Error {}

async function call<T>(query: string, init: RequestInit): Promise<T> {
  const reply = await fetch('/api/room' + query, { ...init, signal: AbortSignal.timeout(15_000) }).catch(
    () => {
      throw Error('Could not connect. Check your signal and try again')
    },
  )
  const body = await reply.json().catch(() => ({}))
  if (reply.ok) return body as T
  const problem = (body as { error?: string }).error ?? 'Something went wrong. Try again'
  throw reply.status === 404 ? new Closed(problem) : Error(problem)
}

export async function openRoom(): Promise<Room> {
  return { ...(await call<{ id: string; key: string }>('', { method: 'POST' })), after: 0 }
}

type Arrivals = { seats: Seat[]; after: number }

export const newSeats = ({ id, key, after }: Room) =>
  call<Arrivals>(`?${new URLSearchParams({ room: id, after: String(after) })}`, {
    headers: { 'x-room-key': key },
  })

/** Also returns anyone who saved a seat since the last check. */
export const setPlaying = ({ id, key, after }: Room, playing: boolean) =>
  call<Arrivals>(`?${new URLSearchParams({ room: id, after: String(after), playing: String(playing) })}`, {
    method: 'PATCH',
    headers: { 'x-room-key': key },
  })

export const sendSeat = (room: string, seat: Seat) =>
  call<{ playing: boolean }>('?' + new URLSearchParams({ room }), {
    method: 'PUT',
    body: JSON.stringify(seat),
  })

export const joinLink = (room: Room) => `${location.origin}/?join=${room.id}`

/** Puts arriving players in their seats, replacing the songs of anyone already sitting. */
export function seatAll(seats: Seat[], arriving: Seat[]) {
  const next = [...seats]
  for (const seat of arriving) {
    const at = next.findIndex(({ id }) => id === seat.id)
    if (at >= 0) next[at] = seat
    else next.push(seat)
  }
  return next
}
