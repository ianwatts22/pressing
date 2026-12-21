import { v, type Infer } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction, internalMutation, internalQuery, type ActionCtx } from './_generated/server'
import {
  recording,
  entry,
  maxRecordings,
  normalize,
  parseRecording,
  recordingIds,
  type Entry,
} from './catalogData'

const day = 86400000
const snapshot = v.object({
  isrc: v.string(),
  fetchedAt: v.number(),
  fresh: v.boolean(),
  ambiguous: v.boolean(),
  entries: v.array(entry),
})

export const lookup = internalQuery({
  args: { isrc: v.string() },
  returns: v.union(snapshot, v.null()),
  handler: async (ctx, args) => {
    const isrc = normalize(args.isrc)
    const hit = await ctx.db
      .query('mbLookups')
      .withIndex('by_isrc', (q) => q.eq('isrc', isrc))
      .unique()
    if (!hit) return null
    const entries: Entry[] = []
    for (const id of hit.ids) {
      const row = await ctx.db
        .query('mbRecordings')
        .withIndex('by_mbid', (q) => q.eq('mbid', id))
        .unique()
      if (!row?.isrcs.includes(isrc)) return null
      const { _id, _creationTime, fetchedAt, ...recording } = row
      const releases: Entry['releases'] = []
      for (const rid of new Set(recording.tracks.map((t) => t.releaseId))) {
        const album = await ctx.db
          .query('mbReleases')
          .withIndex('by_mbid', (q) => q.eq('mbid', rid))
          .unique()
        if (!album) return null
        const { _id, _creationTime, fetchedAt, ...release } = album
        releases.push(release)
      }
      entries.push({ recording, releases })
    }
    const ambiguous = hit.ambiguousAt !== undefined
    const fresh = !ambiguous && Date.now() - hit.fetchedAt < (entries.length ? 30 * day : day)
    return { isrc, fetchedAt: hit.fetchedAt, fresh, ambiguous, entries }
  },
})

export const save = internalMutation({
  args: {
    isrc: v.string(),
    entries: v.array(entry),
    fetchedAt: v.number(),
    overflow: v.optional(v.boolean()),
  },
  returns: v.boolean(),
  handler: async (ctx, { isrc, entries, fetchedAt, overflow }) => {
    const hit = await ctx.db
      .query('mbLookups')
      .withIndex('by_isrc', (q) => q.eq('isrc', isrc))
      .unique()
    if (hit && (hit.ambiguousAt ?? hit.fetchedAt) >= fetchedAt) return false
    if (overflow) {
      if (hit) await ctx.db.patch(hit._id, { ambiguousAt: fetchedAt })
      else await ctx.db.insert('mbLookups', { isrc, ids: [], fetchedAt, ambiguousAt: fetchedAt })
      return true
    }
    if (entries.length > maxRecordings || entries.some((e) => !e.recording.isrcs.includes(isrc)))
      throw Error('Inconsistent ISRC')
    for (const { recording, releases } of entries) {
      const row = await ctx.db
        .query('mbRecordings')
        .withIndex('by_mbid', (q) => q.eq('mbid', recording.mbid))
        .unique()
      if (!row) await ctx.db.insert('mbRecordings', { ...recording, fetchedAt })
      else if (row.fetchedAt < fetchedAt) await ctx.db.replace(row._id, { ...recording, fetchedAt })
      else if (!row.isrcs.includes(isrc)) throw Error('Recording updated during lookup')
      for (const album of releases) {
        const prev = await ctx.db
          .query('mbReleases')
          .withIndex('by_mbid', (q) => q.eq('mbid', album.mbid))
          .unique()
        if (!prev) await ctx.db.insert('mbReleases', { ...album, fetchedAt })
        else if (prev.fetchedAt < fetchedAt) await ctx.db.replace(prev._id, { ...album, fetchedAt })
      }
    }
    const doc = { isrc, ids: entries.map((e) => e.recording.mbid), fetchedAt }
    if (hit) await ctx.db.replace(hit._id, doc)
    else await ctx.db.insert('mbLookups', doc)
    return true
  },
})

// One deployment-wide gate for both ISRC and recording requests.
export const gate = internalMutation({
  args: { cooldown: v.optional(v.number()) },
  returns: v.number(),
  handler: async (ctx, { cooldown }) => {
    const row = await ctx.db.query('mbThrottle').unique()
    const now = Date.now()
    if (!cooldown && row && row.nextAt > now) return row.nextAt
    const nextAt = Math.max(row?.nextAt ?? 0, now + (cooldown ?? 1250))
    if (row) await ctx.db.patch(row._id, { nextAt })
    else await ctx.db.insert('mbThrottle', { nextAt })
    return cooldown ? nextAt : 0
  },
})

const result = v.union(
  v.object({ status: v.literal('cached') }),
  v.object({ status: v.literal('updated') }),
  v.object({ status: v.literal('superseded') }),
  v.object({ status: v.literal('ambiguous') }),
  v.object({ status: v.literal('not_found') }),
  v.object({ status: v.literal('invalid_response') }),
  v.object({ status: v.literal('unavailable') }),
  v.object({ status: v.literal('retry'), retryAt: v.number() }),
)
type Result = Infer<typeof result>
const api = internal.catalog

async function request(ctx: ActionCtx, path: string): Promise<{ status: 'ok'; data: unknown } | Result> {
  let retried = false
  for (let attempt = 0; attempt < 6; attempt++) {
    const waitUntil: number = await ctx.runMutation(api.gate, {})
    if (waitUntil) {
      const ms = waitUntil - Date.now()
      if (ms > 4000 || attempt === 5) return { status: 'retry', retryAt: waitUntil }
      await new Promise((resolve) => setTimeout(resolve, Math.max(10, ms + 10)))
      continue
    }
    let res: Response
    try {
      res = await fetch('https://musicbrainz.org/ws/2/' + path + '&fmt=json', {
        headers: { 'User-Agent': 'PassTheSet/0.1 (https://github.com/ianwatts22/pressing)' },
        signal: AbortSignal.timeout(12000),
      })
    } catch {
      return { status: 'unavailable' }
    }
    if (res.status === 429 || res.status === 503) {
      const header = res.headers.get('Retry-After') || ''
      const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
      const retryAt: number = await ctx.runMutation(api.gate, {
        cooldown: Math.max(3000, Number.isFinite(delay) ? delay : 3000),
      })
      if (!retried && attempt < 4 && retryAt - Date.now() <= 4000) {
        retried = true
        continue
      }
      return { status: 'retry', retryAt }
    }
    if (res.status === 404) return { status: 'not_found' }
    if (!res.ok) return { status: 'unavailable' }
    try {
      return { status: 'ok', data: await res.json() }
    } catch {
      return { status: 'invalid_response' }
    }
  }
  return { status: 'unavailable' }
}

export const refresh = internalAction({
  args: { isrc: v.string(), force: v.optional(v.boolean()) },
  returns: result,
  handler: async (ctx, args): Promise<Result> => {
    const isrc = normalize(args.isrc)
    if (!args.force) {
      const hit = await ctx.runQuery(api.lookup, { isrc })
      if (hit?.fresh) return { status: hit.entries.length ? 'cached' : 'not_found' }
    }
    const fetchedAt = Date.now()
    const commit = async (entries: Entry[], overflow = false): Promise<Result> => {
      const saved = await ctx.runMutation(api.save, { isrc, entries, fetchedAt, overflow })
      if (!saved) return { status: 'superseded' }
      if (overflow) return { status: 'ambiguous' }
      return { status: entries.length ? 'updated' : 'not_found' }
    }
    const res = await request(ctx, 'isrc/' + isrc + '?inc=artist-credits')
    if (res.status === 'not_found') return commit([])
    if (res.status !== 'ok') return res
    let ids: string[]
    try {
      ids = recordingIds(res.data, isrc)
    } catch {
      return { status: 'invalid_response' }
    }
    if (ids.length > maxRecordings) return commit([], true)
    const entries: Entry[] = []
    for (const id of ids) {
      const detail = await request(
        ctx,
        'recording/' + id + '?inc=artist-credits+isrcs+releases+release-groups+media',
      )
      if (detail.status === 'not_found') return { status: 'invalid_response' }
      if (detail.status !== 'ok') return detail
      try {
        entries.push(parseRecording(detail.data, id, isrc))
      } catch {
        return { status: 'invalid_response' }
      }
    }
    return commit(entries)
  },
})

// Return only the validated catalog identifier. Never fetch a URL supplied by metadata.
export const spotifyAlbum = internalAction({
  args: { releaseId: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { releaseId }): Promise<string | null> => {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(releaseId)) return null
    const res = await request(ctx, 'release/' + releaseId + '?inc=url-rels')
    if (res.status !== 'ok') return null
    const data = res.data as {
      id?: string
      relations?: Array<{ ended?: boolean; url?: { resource?: string } }>
    }
    if (data?.id !== releaseId || !Array.isArray(data.relations)) return null
    const ids = new Set<string>()
    for (const rel of data.relations) {
      const id = rel?.url?.resource?.match(/^https:\/\/open\.spotify\.com\/album\/([A-Za-z0-9]{22})\/?$/)?.[1]
      if (id && rel.ended === false) ids.add(id)
    }
    return ids.size === 1 ? [...ids][0]! : null
  },
})

// Read only existing independent recordings. Never submit library contents to MusicBrainz.
export const alternateRecordings = internalQuery({
  args: { codes: v.array(v.string()) },
  returns: v.array(v.object({ isrc: v.string(), recording })),
  handler: async (ctx, { codes }) => {
    if (codes.length > 50) throw Error('Too many recording codes')
    const results = []
    for (const raw of codes) {
      const isrc = normalize(raw)
      const hit = await ctx.db
        .query('mbLookups')
        .withIndex('by_isrc', (q) => q.eq('isrc', isrc))
        .unique()
      if (
        !hit ||
        hit.ambiguousAt !== undefined ||
        hit.ids.length !== 1 ||
        Date.now() - hit.fetchedAt >= 30 * day
      )
        continue
      const row = await ctx.db
        .query('mbRecordings')
        .withIndex('by_mbid', (q) => q.eq('mbid', hit.ids[0]!))
        .unique()
      if (!row || row.isrcs.length < 2 || row.isrcs.length > 4 || !row.isrcs.includes(isrc)) continue
      const { _id, _creationTime, fetchedAt, ...recording } = row
      results.push({ isrc, recording })
    }
    return results
  },
})
