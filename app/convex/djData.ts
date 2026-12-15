import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, internalQuery, type QueryCtx, type MutationCtx } from './_generated/server'
import { matcherVersion, planChecks, type Analysis, type Observation } from '../engine/setEvidence'
import type { VideoCredits } from '../engine/youtubeCredits'
import type { Doc } from './_generated/dataModel'

const video = { videoId: v.string() }
const key = { ...video, revision: v.string() }
const day = 86400000
export type Sheet = {
  base: VideoCredits
  analysis: Analysis
  observations: Observation[]
  reports: number[]
  audioPending?: { start: number; offset: number; until: number }
  excluded?: Pick<Observation, 'start' | 'offset'>[]
}
async function get(ctx: QueryCtx, id: string) {
  return ctx.db
    .query('djSets')
    .withIndex('by_video', (q) => q.eq('videoId', id))
    .unique()
}
function needsRefresh(sheet: Sheet) {
  return (
    sheet.analysis.matcherVersion !== matcherVersion && !sheet.observations.length && !sheet.reports.length
  )
}
function read(row: Doc<'djSets'>, cached: boolean) {
  const sheet: Sheet = JSON.parse(row.sheet)
  const evidence = sheet.base.evidence!
  Object.assign(
    evidence,
    planChecks(sheet.analysis, row.requests, sheet.reports, sheet.observations, sheet.excluded),
    {
      cached,
      expiresAt: row.expires,
    },
  )
  return JSON.stringify(sheet.base)
}
export const expire = internalMutation({
  args: { id: v.id('djSets') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id)
    if (row && row.expires <= Date.now()) await ctx.db.delete(id)
    return null
  },
})
export const reserve = internalMutation({
  args: video,
  returns: v.object({ id: v.optional(v.id('djSets')), cached: v.optional(v.string()) }),
  handler: async (ctx, { videoId }) => {
    const row = await get(ctx, videoId)
    const now = Date.now()
    if (row && row.expires > now && (!row.sheet || !needsRefresh(JSON.parse(row.sheet)))) {
      if (!row.sheet) return {}
      const requests = row.requests + 1
      await ctx.db.patch(row._id, { requests })
      return { cached: read({ ...row, requests }, true) }
    }
    if (row) await ctx.db.delete(row._id)
    const id = await ctx.db.insert('djSets', {
      videoId,
      expires: now + 60000,
      requests: 1,
      revision: '',
      sheet: '',
    })
    await ctx.scheduler.runAt(now + 61000, internal.djData.expire, { id })
    return { id }
  },
})
export const save = internalMutation({
  args: { id: v.id('djSets'), revision: v.string(), sheet: v.string(), partial: v.boolean() },
  returns: v.string(),
  handler: async (ctx, { id, revision, sheet, partial }) => {
    const row = await ctx.db.get(id)
    if (!row || row.sheet || row.expires <= Date.now()) throw Error('Lookup expired')
    const expires = Date.now() + (partial ? 300000 : day)
    await ctx.db.patch(id, { sheet, revision, expires })
    await ctx.scheduler.runAt(expires + 1000, internal.djData.expire, { id })
    return read({ ...row, sheet, revision, expires }, false)
  },
})
export const report = internalMutation({
  args: { ...key, start: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, { videoId, revision, start }) => {
    const row = await get(ctx, videoId)
    if (!row?.sheet || row.revision !== revision || row.expires <= Date.now()) return { ok: false }
    const sheet: Sheet = JSON.parse(row.sheet)
    if (!sheet.analysis.sections.some((c) => c.start === start)) return { ok: false }
    sheet.reports = [...new Set([...sheet.reports, start])]
    if (sheet.audioPending && sheet.audioPending.until > Date.now()) return { ok: false }
    delete sheet.audioPending
    const prior = sheet.observations.find((o) => o.start === start)
    if (prior) (sheet.excluded ??= []).push({ start, offset: prior.offset })
    sheet.observations = sheet.observations.filter((o) => o.start !== start)
    const nextRevision = Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join(
      '',
    )
    sheet.base.evidence!.revision = nextRevision
    await ctx.db.patch(row._id, { revision: nextRevision, sheet: JSON.stringify(sheet) })
    return { ok: true }
  },
})
export const observe = internalMutation({
  args: {
    ...key,
    observations: v.array(
      v.object({
        start: v.number(),
        offset: v.number(),
        artist: v.string(),
        title: v.string(),
        score: v.number(),
        margin: v.number(),
      }),
    ),
  },
  returns: v.object({ accepted: v.number() }),
  handler: async (ctx, { videoId, revision, observations }) => {
    const row = await get(ctx, videoId)
    if (!row?.sheet || row.revision !== revision || row.expires <= Date.now())
      throw Error('Refresh this set before verifying')
    const sheet: Sheet = JSON.parse(row.sheet)
    if (sheet.audioPending && sheet.audioPending.until > Date.now()) throw Error('Audio check in progress')
    const { checks } = planChecks(
      sheet.analysis,
      row.requests,
      sheet.reports,
      sheet.observations,
      sheet.excluded,
    )
    if (!observations.length || observations.length > checks.length) throw Error('Invalid observation count')
    const starts = new Set<number>()
    for (const o of observations) {
      const c = checks.find((c) => c.start === o.start)
      if (
        !c ||
        starts.has(o.start) ||
        !Number.isInteger(o.offset) ||
        o.offset < c.start + 5 ||
        c.exclude?.some((offset) => Math.abs(offset - o.offset) < 10) ||
        o.offset + 15 > c.end ||
        !Number.isFinite(o.score) ||
        !Number.isFinite(o.margin) ||
        o.score < 0 ||
        o.score > 100 ||
        o.margin < 0 ||
        o.margin > o.score ||
        o.artist.length > 2048 ||
        o.title.length > 512
      )
        throw Error('Invalid observation')
      starts.add(o.start)
    }
    const { verdicts } = planChecks(sheet.analysis, row.requests, [], observations)
    const supported = new Set(verdicts.filter((v) => v.state === 'supported').map((v) => v.start))
    for (const { start, offset, ...result } of observations) {
      if (sheet.reports.includes(start) && !supported.has(start)) {
        ;(sheet.excluded ??= []).push({ start, offset })
        continue
      }
      sheet.observations.push({ start, offset, ...result })
    }
    sheet.reports = sheet.reports.filter((s) => !supported.has(s))
    await ctx.db.patch(row._id, { sheet: JSON.stringify(sheet) })
    return { accepted: observations.length }
  },
})

const windowArgs = { start: v.number(), offset: v.number(), control: v.boolean() }
const cueArgs = { ...key, ...windowArgs }
const match = v.union(v.null(), v.object({ artist: v.string(), title: v.string() }))

// Previewing checks should not increase the popularity count or trigger discovery.
export const currentPlan = internalQuery({
  args: video,
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { videoId }) => {
    const row = await get(ctx, videoId)
    if (!row?.sheet || row.expires <= Date.now()) return null
    return read(row, true)
  },
})

async function active(ctx: MutationCtx, { videoId, revision }: { videoId: string; revision: string }) {
  const row = await get(ctx, videoId)
  if (!row?.sheet || row.revision !== revision || row.expires <= Date.now())
    throw Error('Refresh this set before verifying')
  const sheet: Sheet = JSON.parse(row.sheet)
  return { row, sheet }
}

function eligible(
  row: Doc<'djSets'>,
  sheet: Sheet,
  { start, offset, control }: { start: number; offset: number; control: boolean },
) {
  const section = sheet.analysis.sections.find((c) => c.start === start)
  if (
    !section ||
    section.end > sheet.analysis.duration ||
    section.end - start < 30 ||
    !Number.isSafeInteger(offset) ||
    offset < start + 5 ||
    offset + 15 > section.end
  )
    throw Error('Invalid sample window')
  const existing = sheet.observations.find((o) => o.start === start)
  if (existing) {
    if (existing.offset !== offset || existing.provider !== 'audd') throw Error('Cue already checked')
    return {
      cached: true as const,
      match: existing.title ? { artist: existing.artist, title: existing.title } : null,
    }
  }
  if (row.expires - Date.now() < 30000) throw Error('Refresh this set before verifying')
  if (sheet.audioPending && sheet.audioPending.until > Date.now()) throw Error('Audio check in progress')
  const { checks } = planChecks(
    sheet.analysis,
    row.requests,
    sheet.reports,
    sheet.observations,
    sheet.excluded,
  )
  const check = checks.find((c) => c.start === start)
  if (control ? !section.expected || sheet.reports.includes(start) || section.state === 'conflict' : !check)
    throw Error('Cue is outside the requested plan')
  if (sheet.excluded?.some((o) => o.start === start && Math.abs(o.offset - offset) < 10))
    throw Error('Use a fresh sample')

  return { cached: false as const }
}

export const previewAudio = internalQuery({
  args: { ...video, cues: v.array(v.object(windowArgs)) },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { videoId, cues }) => {
    const row = await get(ctx, videoId)
    if (!row?.sheet || row.expires <= Date.now() + 30000 || !cues.length || cues.length > 100) return null
    const sheet: Sheet = JSON.parse(row.sheet)
    for (const cue of cues) eligible(row, sheet, cue)
    return row.revision
  },
})

export const beginAudio = internalMutation({
  args: cueArgs,
  returns: v.union(
    v.object({ cached: v.literal(false), until: v.number() }),
    v.object({ cached: v.literal(true), match }),
  ),
  handler: async (ctx, args) => {
    const { start, offset } = args
    const { row, sheet } = await active(ctx, args)
    const slot = eligible(row, sheet, args)
    if (slot.cached) return slot
    sheet.audioPending = { start, offset, until: Date.now() + 30000 }
    await ctx.db.patch(row._id, { sheet: JSON.stringify(sheet) })
    return { cached: false as const, until: sheet.audioPending.until }
  },
})

export const finishAudio = internalMutation({
  args: {
    ...cueArgs,
    until: v.number(),
    result: v.union(
      match,
      v.literal('rejected'),
      v.literal('unavailable'),
      v.literal('limited'),
      v.literal('credentials'),
    ),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { start, offset, result } = args
    const { row, sheet } = await active(ctx, args)
    const pending = sheet.audioPending
    if (
      !pending ||
      pending.until !== args.until ||
      pending.start !== start ||
      pending.offset !== offset ||
      pending.until <= Date.now()
    )
      throw Error('Audio reservation expired')
    delete sheet.audioPending
    if (typeof result !== 'string') {
      const sample: Observation = {
        start,
        offset,
        provider: 'audd',
        artist: result?.artist ?? '',
        title: result?.title ?? '',
      }
      if (sheet.reports.includes(start)) {
        const verified = planChecks(sheet.analysis, row.requests, [], [sample]).verdicts.some(
          (v) => v.start === start && v.state === 'supported',
        )
        if (verified) sheet.reports = sheet.reports.filter((s) => s !== start)
        else (sheet.excluded ??= []).push({ start, offset })
      }
      if (!sheet.reports.includes(start)) sheet.observations.push(sample)
    }
    await ctx.db.patch(row._id, { sheet: JSON.stringify(sheet) })
    return null
  },
})
