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

export const newSeats = ({ id, key, after }: Room) =>
  call<{ seats: Seat[]; after: number }>(`?${new URLSearchParams({ room: id, after: String(after) })}`, {
    headers: { 'x-room-key': key },
  })

export const sendSeat = (room: string, seat: Seat) =>
  call<{ ok: true }>('?' + new URLSearchParams({ room }), { method: 'PUT', body: JSON.stringify(seat) })

export const joinLink = (room: Room) => `${location.origin}/?join=${room.id}`

/** Puts arriving players in their seats, replacing the songs of anyone already sitting. */
export function seatAll(seats: Seat[], arriving: Seat[], most: number) {
  const next = [...seats]
  for (const seat of arriving) {
    const at = next.findIndex(({ id }) => id === seat.id)
    if (at >= 0) next[at] = seat
    else if (next.length < most) next.push(seat)
  }
  return next
}
