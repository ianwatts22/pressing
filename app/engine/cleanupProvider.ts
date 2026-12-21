import { z } from 'zod'
import { checkWrite, report, retryDelay, writeResult } from './operations'
import { catalogBatch, createReadSession, getMarket } from './readers'
import type { Track } from './types'

const library = 'https://api.music.apple.com/v1/me/library'
const playlists = library + '/playlists'
const playlistId = /^p\.[a-zA-Z0-9_-]+$/
const privatePlaylist = z.object({
  data: z.tuple([
    z.object({
      id: z.string().regex(playlistId),
      type: z.literal('library-playlists'),
      attributes: z.object({
        name: z.string(),
        description: z.unknown().optional(),
        canEdit: z.literal(true),
        isPublic: z.literal(false),
        isCollaborative: z.literal(false).optional(),
      }),
    }),
  ]),
  errors: z.undefined().optional(),
  next: z.null().optional(),
})

function checkedPlaylist(raw: unknown, name: string, id?: string, marker?: string) {
  const parsed = privatePlaylist.safeParse(raw)
  const row = parsed.success ? parsed.data.data[0] : undefined
  if (!row || row.attributes.name !== name || (id !== undefined && row.id !== id))
    throw Error('Apple Music did not confirm an editable private playlist.')
  if (marker) {
    const description = row.attributes.description
    const text =
      typeof description === 'string'
        ? description
        : z.object({ standard: z.string() }).safeParse(description).data?.standard
    if (text !== marker) throw Error('Cannot verify the cleanup playlist.')
  }
  return row.id
}

function selected(ids: string[], limit: number) {
  if (
    !ids.length ||
    ids.length > limit ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id))
  )
    throw Error('Invalid or repeated Apple Music song IDs.')
  return [...ids]
}

export class CleanupRateLimited extends Error {
  constructor(readonly retryAfterMs: number) {
    super('Apple Music is limiting requests. Check the batch again later.')
  }
}

export function cleanupProvider(
  developer: string,
  user: string,
  signal: AbortSignal,
  guard: () => Promise<void>,
) {
  if (!developer || !user) throw Error('Reconnect Apple Music to continue.')
  const headers = { Authorization: 'Bearer ' + developer, 'Music-User-Token': user }
  const session = createReadSession(signal)
  let blockedUntil = 0
  let dispatchCount = 0

  function check() {
    signal.throwIfAborted()
    const delay = blockedUntil - Date.now()
    if (delay > 0) throw new CleanupRateLimited(delay)
    checkWrite('Apple Music')
  }

  // Never replay a POST. An interrupted request can already have changed the library.
  async function post(url: string | URL, status: number, body?: object) {
    check()
    // Persist the pending key only after all preflight reads have succeeded.
    await guard()
    check()
    let response: Response
    try {
      dispatchCount++
      response = await fetch(url, {
        method: 'POST',
        headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      })
    } catch {
      report('Apple Music', 'write', 'unconfirmed')
      signal.throwIfAborted()
      throw Error('Apple Music did not confirm the change.')
    }
    writeResult('Apple Music', response)
    if (response.status === 429) {
      const delay = Math.max(1000, retryDelay(response, 30000))
      blockedUntil = Date.now() + delay
      throw new CleanupRateLimited(delay)
    }
    if (response.status === 401) throw Error('Reconnect Apple Music to continue.')
    if (response.status !== status || response.redirected)
      throw Error('Apple Music did not confirm the change.')
    return response
  }

  async function assertPrivate(id: string, name: string, marker?: string) {
    if (!playlistId.test(id) || !name.trim()) throw Error('Missing playlist details.')
    check()
    const page = await session.apple.request(new URL(playlists + '/' + id), headers)
    checkedPlaylist(page, name, id, marker)
  }

  return {
    get dispatchCount() {
      return dispatchCount
    },
    assertPrivate,
    async save(ids: string[]) {
      const url = new URL(library)
      url.searchParams.set('ids[songs]', selected(ids, 25).join(','))
      // A 202 can silently skip unknown IDs. The caller must check library membership.
      await post(url, 202)
    },
    async create(name: string, description?: string) {
      if (!name.trim()) throw Error('Missing playlist name.')
      const response = await post(playlists, 201, { attributes: { name, isPublic: false, description } })
      return checkedPlaylist(await response.json().catch(() => null), name)
    },
    async append(id: string, name: string, ids: string[]) {
      const data = selected(ids, 25).map((id) => ({ type: 'songs', id }))
      await assertPrivate(id, name)
      await post(playlists + '/' + id + '/tracks', 204, { data })
    },
    async catalog(ids: string[]): Promise<Track[]> {
      const batch = selected(ids, 50)
      check()
      session.storefront ??= getMarket(headers, session)
      const tracks = await catalogBatch(batch, await session.storefront, developer, session)
      if (batch.some((id) => !tracks.has(id))) throw Error('Apple Music returned incomplete song details.')
      return batch.map((id) => tracks.get(id)!)
    },
  }
}
