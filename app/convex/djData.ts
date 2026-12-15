import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, type MutationCtx } from './_generated/server'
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
  excluded?: Pick<Observation, 'start' | 'offset'>[]
}
async function get(ctx: MutationCtx, id: string) {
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
