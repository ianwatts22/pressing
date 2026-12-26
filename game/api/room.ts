import { neon } from '@neondatabase/serverless'
import { z } from 'zod'

const maxRooms = 500
const maxSeats = 12
const maxBytes = 2_000_000

const words = z
  .string()
  .min(1)
  .transform((text) => text.slice(0, 300))
// Artwork addresses end up inside a CSS url("…").
const address = z
  .string()
  .max(1000)
  .regex(/^https:\/\/[^\s"\\]+$/)
const Track = z.object({
  id: words,
  from: z.enum(['deezer', 'soundcloud', 'text']),
  title: words,
  artist: words,
  by: z.array(z.string()).max(0),
  year: z.number().int().min(1000).max(3000).optional(),
  uploaded: z.boolean().optional(),
  plays: z.number().optional(),
  art: address.optional().catch(undefined),
  link: address.optional().catch(undefined),
})
const Seat = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(20),
  sources: z
    .array(z.object({ name: words, mix: z.boolean().optional(), tracks: z.array(Track).min(1).max(2500) }))
    .min(1)
    .max(10),
})

const database = () => {
  if (!process.env.DATABASE_URL) throw Error('DATABASE_URL is not set')
  return neon(process.env.DATABASE_URL)
}
const code = (bytes: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url')
const no = (status: number, error: string) => Response.json({ error }, { status })
const closed = () => no(404, 'This game has closed. Ask for a new link')

const arrivals = (rows: Record<string, unknown>[], after: number) =>
  Response.json({ seats: rows.map((row) => row.seat), after: Number(rows.at(-1)?.saved ?? after) })

/** Opens a room. Only the phone that opened it gets the key that reads everyone's songs. */
export async function POST() {
  const sql = database()
  await sql`delete from rooms where opened < now() - interval '12 hours'`
  const room = { id: code(9), key: code(18) }
  const [made] = await sql`
    insert into rooms (id, key)
    select ${room.id}, ${room.key} where (select count(*) from rooms) < ${maxRooms}
    returning id`
  return made ? Response.json(room) : no(503, 'Too many games are open. Try again later')
}

/** Seats saved since the last check. */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const sql = database()
  const id = searchParams.get('room')
  const after = Number(searchParams.get('after')) || 0
  const [room] = await sql`
    select id from rooms
    where id = ${id} and key = ${request.headers.get('x-room-key')} and opened > now() - interval '12 hours'`
  if (!room) return closed()
  const rows = await sql`select seat, saved from seats where room = ${id} and saved > ${after} order by saved`
  return arrivals(rows, after)
}

/**
 * Says whether a game is under way, so friends who join late can be told. Holding the room's lock while
 * reading means everyone who was not told is in the reply, and no one who was.
 */
export async function PATCH(request: Request) {
  const { searchParams } = new URL(request.url)
  const id = searchParams.get('room')
  const after = Number(searchParams.get('after')) || 0
  const sql = database()
  const [marked = [], rows = []] = await sql.transaction([
    sql`
      update rooms set playing = ${searchParams.get('playing') === 'true'}
      where id = ${id} and key = ${request.headers.get('x-room-key')} and opened > now() - interval '12 hours'
      returning id`,
    sql`select seat, saved from seats where room = ${id} and saved > ${after} order by saved`,
  ])
  return marked.length ? arrivals(rows, after) : closed()
}

/** Adds a player, or replaces their songs. */
export async function PUT(request: Request) {
  const text = await request.text()
  if (text.length > maxBytes) return no(413, 'That is too much music. Remove a playlist')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return no(400, 'Could not read those songs')
  }
  const { data: seat } = Seat.safeParse(body)
  if (!seat) return no(400, 'Could not read those songs')
  const sql = database()
  const id = new URL(request.url).searchParams.get('room')
  // Locking the room first makes saves commit in the order they are stamped, so a check can't skip one,
  // and lets each save count the seats taken before it.
  const [open = [], saved = []] = await sql.transaction([
    sql`
      select playing from rooms where id = ${id} and opened > now() - interval '12 hours' for update`,
    sql`
      insert into seats (room, id, seat, saved)
      select id, ${seat.id}, ${JSON.stringify(seat)}::jsonb, (extract(epoch from clock_timestamp()) * 1000000)::bigint
      from rooms
      where id = ${id} and opened > now() - interval '12 hours'
        and (select count(*) from seats where room = ${id} and id <> ${seat.id}) < ${maxSeats}
      on conflict (room, id) do update set seat = excluded.seat, saved = excluded.saved
      returning id`,
  ])
  if (!open[0]) return closed()
  return saved.length ? Response.json({ playing: open[0].playing }) : no(409, 'This game is full')
}
