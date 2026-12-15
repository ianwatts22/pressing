import { checkWrite, writeResult, report } from './operations'
import { z } from 'zod'
import { code, isCompilation, words } from './matcher'
import { appleCandidates, applePlaylists, appleTracks, createReadSession } from './readers'
import { rankReleases, type Collection } from './releases'
import type { Track } from './types'

type Choice = { source: Track; track?: Track; reason: string; explicitReview?: boolean }
export type CorrectedPlan = { name: string; rows: Choice[] }
const base = 'https://api.music.apple.com/v1/me/library/playlists'
const batchSize = 100
const privatePlaylist = z.object({
  data: z.tuple([
    z.object({
      id: z.string().regex(/^p\.[a-zA-Z0-9_-]+$/),
      type: z.literal('library-playlists'),
      attributes: z.object({ name: z.string(), isPublic: z.literal(false) }),
    }),
  ]),
})

export function selectCorrected(
  source: Track,
  tracks: Track[],
  incomplete: boolean,
  collection: Collection = { library: new Set(), playlist: new Set() },
): Choice {
  if (incomplete) return { source, reason: 'Incomplete catalog results' }
  const ranked = rankReleases(source, tracks, collection, true)
  const explicitReview = ranked.some((r) => r.explicitAlternative)
  const options = ranked.filter(
    (r) =>
      r.canChoose &&
      r.recording &&
      r.sameCode &&
      !isCompilation(r.track) &&
      r.track.explicit === source.explicit &&
      /^\d+$/.test(r.track.id),
  )
  const saved = options.filter((r) => r.track.library)
  const preferred = saved.length ? saved : options
  const best = preferred[0]
  if (!best)
    return {
      source,
      reason: explicitReview ? 'Explicit edit needs review' : 'No verified match with the same rating',
    }
  if (preferred.some((r) => r.track.id !== best.track.id && r.tier === best.tier))
    return { source, reason: 'Multiple equally ranked editions' }
  return {
    source,
    track: best.track,
    reason: best.track.library ? 'Already in Apple Music · ' + best.label : best.label,
    explicitReview,
  }
}

export async function previewCorrected(
  sources: Track[],
  pilot: boolean,
  access: string | (() => Promise<string>),
  user: string,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
  collection?: Collection,
): Promise<CorrectedPlan> {
  const input = pilot ? sources.slice(0, 25) : sources
  const rows: Choice[] = []
  const session = createReadSession(signal)
  const seen = new Set<string>()
  const ids = new Set<string>()
  for (let i = 0; i < input.length; i += 2) {
    signal.throwIfAborted()
    const developer = typeof access === 'string' ? access : await access()
    const choices = await Promise.all(
      input.slice(i, i + 2).map(async (source): Promise<Choice> => {
        if (!code(source) || source.explicit === null || !source.available)
          return { source, reason: 'Missing recording code, availability or rating' }
        const result = await appleCandidates(
          source,
          developer,
          user,
          session,
          true,
          undefined,
          collection?.savedIds?.get(code(source)),
        )
        return selectCorrected(source, result.tracks, result.incomplete, collection)
      }),
    )
    signal.throwIfAborted()
    for (const row of choices) {
      if (row.track) {
        const key = code(row.track)
        if (seen.has(key) || ids.has(row.track.id)) {
          rows.push({ source: row.source, reason: 'Already included' })
          continue
        }
        seen.add(key)
        ids.add(row.track.id)
      }
      rows.push(row)
    }
    progress(rows.length, input.length)
  }
  return { name: 'Pass the Set · Liked Songs' + (pilot ? ' (pilot)' : ''), rows }
}

export async function createCorrected(
  plan: CorrectedPlan,
  access: string | (() => Promise<string>),
  user: string,
  signal: AbortSignal,
  progress: (text: string) => void,
) {
  const seen = new Set<string>()
  const ids = plan.rows.flatMap(({ track, source }) => {
    if (!track) return []
    if (seen.has(code(track)) || !selectCorrected(source, [track], false).track)
      throw Error('Preview changed. Start again.')
    seen.add(code(track))
    return [track.id]
  })
  let developer = typeof access === 'string' ? access : await access()
  if (!ids.length || new Set(ids).size !== ids.length || !user || !developer)
    throw Error('No valid playlist to create.')
  const headers = { Authorization: 'Bearer ' + developer, 'Music-User-Token': user }
  const session = createReadSession(signal)
  const lock = 'pass-the-set:playlist:' + plan.name
  const data = (start: number) => ({
    data: ids.slice(start, start + batchSize).map((id) => ({ type: 'songs', id })),
  })
  async function renew() {
    if (typeof access === 'string') return
    developer = await access()
    headers.Authorization = 'Bearer ' + developer
  }
  const post = async (path: string, body: unknown) => {
    await renew()
    signal.throwIfAborted()
    checkWrite('Apple Music')
    if (!path) localStorage.setItem(lock, 'pending')
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    })
    writeResult('Apple Music', response)
    if (!path && [401, 403, 429].includes(response.status)) localStorage.removeItem(lock)
    return response
  }
  async function verify(id: string, count: number) {
    progress('Checking privacy, tracks and order…')
    for (const delay of [0, 1000, 3000, 6000]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      signal.throwIfAborted()
      try {
        await renew()
        const response = await session.apple.request(new URL(base + '/' + id), headers)
        const result = privatePlaylist.safeParse(response)
        if (!result.success) {
          if (Array.isArray(response.data) && !response.data.length) continue
          return false
        }
        const [playlist] = result.data.data
        if (playlist.id !== id || playlist.attributes.name !== plan.name) return false
        const { tracks, skipped } = await appleTracks(developer, user, id, () => {}, session)
        if (skipped || tracks.length > count || tracks.some((t, i) => t.id !== ids[i])) return false
        if (tracks.length === count) return true
      } catch {
        signal.throwIfAborted()
      }
    }
    return false
  }
  if (!navigator.locks) throw Error('Use a browser with Web Locks to prevent concurrent playlist creation.')
  return navigator.locks.request(lock, { signal }, async () => {
    await renew()
    progress('Checking for an existing playlist…')
    const existing = await applePlaylists(developer, user, session, true)
    if (existing.some((p) => words(p.name) === words(plan.name)))
      throw Error('A playlist with this name already exists. It was left untouched.')
    if (localStorage.getItem(lock))
      throw Error('A previous attempt may still be syncing. Check Apple Music before creating another copy.')
    signal.throwIfAborted()
    // A timed-out POST may already have succeeded. Keep only a device-local marker, never replay the write.
    checkWrite('Apple Music')
    try {
      progress('Creating a private playlist…')
      const response = await post('', {
        attributes: { name: plan.name, isPublic: false },
        relationships: { tracks: data(0) },
      })
      if (response.status !== 201) throw Error()
      const [playlist] = privatePlaylist.parse(await response.json()).data
      const id = playlist.id
      if (playlist.attributes.name !== plan.name || existing.some((p) => p.id === id)) throw Error()
      for (let start = batchSize; start < ids.length; start += batchSize) {
        if (!(await verify(id, start))) throw Error()
        progress(
          'Adding tracks ' +
            (start + 1) +
            '–' +
            Math.min(start + batchSize, ids.length) +
            ' of ' +
            ids.length +
            '…',
        )
        const response = await post('/' + id + '/tracks', data(start))
        if (response.status !== 204) throw Error()
      }
      if (!(await verify(id, ids.length))) throw Error()
      localStorage.setItem(lock, 'verified')
      return ids.length
    } catch {
      if (!localStorage.getItem(lock))
        throw Error('Apple Music could not start the playlist. Refresh before trying again.')
      report('Apple Music', 'verify', 'unconfirmed')
      throw Error(
        'Couldn’t verify the new playlist. It may be incomplete. Check Apple Music. No write was retried.',
      )
    }
  })
}
