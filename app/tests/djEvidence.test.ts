import { convexTest } from 'convex-test'
import { afterEach, expect, it, vi } from 'vitest'
import schema from '../convex/schema'
import { internal } from '../convex/_generated/api'
import { assess, planChecks } from '../engine/setEvidence'
import type { VideoCredits } from '../engine/youtubeCredits'

const modules = import.meta.glob('../convex/**/*.ts')
const videoId = 'abcdefghijk'
const source = (text: string, url = 'https://traklista.com/video/' + videoId) => ({
  text,
  url,
  title: 'Example',
})
const original = '00:00 A - Song\n01:00 ID - ID\n02:00 C - Three'
const lead = '00:00 A - Song\n01:00 B - Two\n02:00 C - Three'
const scan = { start: 60, offset: 70, score: 99, margin: 20, artist: 'B', title: 'Two' }
const stub = vi.fn<typeof fetch>()
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  stub.mockReset()
})
function setup() {
  vi.stubEnv('YOUTUBE_API_KEY', 'mock')
  vi.stubEnv('DJ_EXA_DISABLED', 'false')
  vi.stubGlobal('fetch', stub)
  const t = convexTest(schema, modules)
  const lookup = async () => JSON.parse(await t.action(internal.dj.lookup, { videoId })) as VideoCredits
  return { t, lookup }
}
const video = (privacyStatus = 'public', description = original) =>
  Response.json({
    items: [
      {
        snippet: { title: 'Example', description },
        contentDetails: { duration: 'PT3M' },
        status: { privacyStatus },
      },
    ],
  })
const mcp = () =>
  new Response(
    'event: message\ndata: ' +
      JSON.stringify({
        result: {
          content: [
            {
              type: 'text',
              text: 'Title: Set\nURL: https://traklista.com/video/' + videoId + '\nHighlights:\n' + lead,
            },
          ],
        },
      }) +
      '\n\n',
  )
it('uses the real action flow, reports a mismatch and consumes only a current verification once', async () => {
  const { lookup, t } = setup()
  stub.mockResolvedValueOnce(video()).mockResolvedValueOnce(mcp())
  const first = await lookup()
  expect(first.text).toBe(original)
  const e = first.evidence!
  expect(e.cached).toBe(false)
  expect(e.checks).toEqual([{ start: 60, end: 120, reason: 'unknown' }])
  expect(e.verdicts[1]).toMatchObject({ state: 'candidate', suggestion: 'B – Two' })
  expect(JSON.parse(String(stub.mock.calls[1]![1]!.body)).params.arguments.query).toContain(videoId)
  const key = { videoId, revision: e.revision }
  expect((await lookup()).evidence?.cached).toBe(true)
  expect(stub).toHaveBeenCalledTimes(2)
  const send = (offset: number) =>
    t.mutation(internal.djData.observe, { ...key, observations: [{ ...scan, offset }] })
  await expect(send(61)).rejects.toThrow()
  await expect(
    t.mutation(internal.djData.observe, { ...key, revision: 'old', observations: [scan] }),
  ).rejects.toThrow()
  expect(await send(70)).toEqual({ accepted: 1 })
  await expect(send(70)).rejects.toThrow()
  expect((await lookup()).evidence?.verdicts[1]?.state).toBe('supported')
  expect(await t.mutation(internal.djData.report, { ...key, start: 60 })).toEqual({ ok: true })
  const reported = (await lookup()).evidence!
  expect(reported.expiresAt).toBeGreaterThan(Date.now())
  expect(reported.checks[0]).toMatchObject({ reason: 'reported', exclude: [70] })
  await expect(send(85)).rejects.toThrow()
  key.revision = reported.revision
  await expect(send(79)).rejects.toThrow()
  await t.mutation(internal.djData.observe, { ...key, observations: [{ ...scan, offset: 85, score: 70 }] })
  expect((await lookup()).evidence!.checks[0]).toMatchObject({ reason: 'reported', exclude: [70, 85] })
  await send(97)
  expect((await lookup()).evidence?.verdicts[1]?.state).toBe('supported')
})
it('rechecks cached empty sets before allowing external fallback', async () => {
  const { lookup } = setup()
  stub
    .mockResolvedValueOnce(video('public', ''))
    .mockResolvedValueOnce(Response.json({ items: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(video('unlisted'))
  expect((await lookup()).status).toBe('empty')
  expect((await lookup()).status).toBe('notPublic')
  expect(stub).toHaveBeenCalledTimes(4)
})
it('never sends an unlisted video to search', async () => {
  const { lookup } = setup()
  stub.mockResolvedValueOnce(video('unlisted'))
  expect((await lookup()).status).toBe('notPublic')
  expect(stub).toHaveBeenCalledTimes(1)
})
it('preserves the original when Exa is limited and prevents retry storms', async () => {
  const { lookup } = setup()
  stub.mockResolvedValueOnce(video()).mockResolvedValueOnce(new Response(null, { status: 429 }))
  expect((await lookup()).evidence?.discovery).toBe('unavailable')
  expect((await lookup()).text).toBe(original)
  expect(stub).toHaveBeenCalledTimes(2)
})
it('deduplicates concurrent requests and expires old revisions without deleting newer ones', async () => {
  const { t } = setup()
  const [a, b] = await Promise.all([1, 2].map(() => t.mutation(internal.djData.reserve, { videoId })))
  expect([a, b].filter((s) => s?.id)).toHaveLength(1)
  const id = (a?.id || b?.id)!
  await t.run(async (ctx) => ctx.db.patch(id, { expires: 0 }))
  const next = await t.mutation(internal.djData.reserve, { videoId })
  expect(next.id).toBeTruthy()
  await t.mutation(internal.djData.expire, { id })
  expect(await t.run(async (ctx) => ctx.db.get(next.id!))).toBeTruthy()
})
it('treats identical cue sheets as one lead, never independent evidence', () => {
  expect(assess(original, [source(original), source(lead), source(lead, 'other')], 180).distinctLists).toBe(1)
  expect(assess(original, [source(original)], 180).distinctLists).toBe(0)
})
it('waits for ten lookups before planning extra checks and respects the 30s cutoff', () => {
  const a = assess('00:00 A - A\n00:29 B - B\n00:59 C - C', [], 89)
  expect(planChecks(a, 9, [], []).checks).toEqual([])
  expect(planChecks(a, 10, [], []).checks.map((c) => c.start)).toEqual([29, 59])
})
it('handles inconclusive fingerprints without resolving unknowns', () => {
  const sheet = assess(original, [source(lead)], 180)
  for (const o of [
    { ...scan, score: 89 },
    { ...scan, margin: 9 },
    { ...scan, title: 'Two (Radio Edit)' },
    { ...scan, title: '' },
  ]) {
    expect(planChecks(sheet, 1, [], [o]).verdicts[1]!.state).not.toBe('supported')
  }
  expect(planChecks(assess(original, [], 180), 1, [], [scan]).verdicts[0]).toMatchObject({
    state: 'candidate',
    audioLead: 'B – Two',
  })
})

it('refreshes older analysis once while retaining user reports', async () => {
  const { lookup, t } = setup()
  stub
    .mockResolvedValueOnce(video())
    .mockResolvedValueOnce(mcp())
    .mockResolvedValueOnce(video())
    .mockResolvedValueOnce(mcp())
  const e = (await lookup()).evidence!
  const age = () =>
    t.run(async (ctx) => {
      const row = (await ctx.db.query('djSets').unique())!
      const sheet = JSON.parse(row.sheet)
      delete sheet.analysis.matcherVersion
      await ctx.db.patch(row._id, { sheet: JSON.stringify(sheet) })
    })
  await age()
  const refreshed = (await lookup()).evidence!
  expect(refreshed.revision).not.toBe(e.revision)
  await t.mutation(internal.djData.report, { videoId, revision: refreshed.revision, start: 60 })
  await age()
  expect((await lookup()).evidence!.checks[0]?.reason).toBe('reported')
  expect(stub).toHaveBeenCalledTimes(4)
})
const wav = Buffer.concat([
  Buffer.from(
    '5249464624e2040057415645666d74201000000001000100803e0000007d0000020010006461746100e20400',
    'hex',
  ),
  Buffer.alloc(320000),
]).toString('base64')
async function audioSetup() {
  const { t, lookup } = setup()
  vi.stubEnv('AUDD_API_TOKEN', 'fake-audd')
  stub.mockResolvedValueOnce(video()).mockResolvedValueOnce(mcp())
  const { revision } = (await lookup()).evidence!
  const input = { videoId, revision, start: 60, offset: 70, control: false, wav }
  const read = async () =>
    JSON.parse((await t.query(internal.djData.currentPlan, { videoId }))!) as VideoCredits
  return {
    t,
    input,
    read,
    send: (args: Partial<typeof input> = {}) => t.action(internal.audd.identify, { ...input, ...args }),
  }
}
it('sends a single bounded WAV to AudD, caches the match and never saves audio, scores or tokens', async () => {
  const { t, read, send } = await audioSetup()
  const match = { artist: 'B', title: 'Two' }
  stub.mockImplementationOnce(async (url, options) => {
    expect(url).toBe('https://api.audd.io/')
    const form = options!.body as FormData
    expect(form.get('api_token')).toBe('fake-audd')
    expect((form.get('file') as Blob).size).toBe(320044)
    return Response.json({ status: 'success', result: { ...match, album: 'skip extra fields' } })
  })
  expect(await send()).toEqual({ status: 'checked', match, cached: false })
  expect(await send()).toEqual({ status: 'checked', match, cached: true })
  expect(stub).toHaveBeenCalledTimes(3)
  const stored = await t.run((ctx) => ctx.db.query('djSets').unique())
  expect(stored?.sheet).not.toMatch(/fake-audd|UklGR|skip extra fields|"score"/)
  expect((await read()).evidence?.verdicts[1]).toMatchObject({ state: 'supported', audioLead: 'B – Two' })
})
it('does not bill for a missing key, malformed audio, stale plan, unplanned cue, concurrent request or cut shorter than 30 seconds', async () => {
  const { t, input, send } = await audioSetup()
  vi.stubEnv('AUDD_API_TOKEN', '')
  await expect(send()).rejects.toThrow(/configured/)
  vi.stubEnv('AUDD_API_TOKEN', 'fake-audd')
  for (const change of [
    { revision: 'stale' },
    { wav: 'invalid' },
    { wav: 'A'.repeat(wav.length) },
    { offset: 62 },
    { start: 0, offset: 20 },
    { control: true },
  ]) {
    await expect(send(change)).rejects.toThrow()
  }
  const { wav: _, ...cue } = input
  await t.mutation(internal.djData.beginAudio, cue)
  await expect(send()).rejects.toThrow(/progress/)
  expect(stub).toHaveBeenCalledTimes(2)
})
it('caches a no-match, retains ambiguous cues and does not manufacture a winner', async () => {
  const { send, read } = await audioSetup()
  stub.mockResolvedValueOnce(Response.json({ status: 'success', result: null }))
  expect(await send()).toMatchObject({ match: null, cached: false })
  expect(await send()).toMatchObject({ match: null, cached: true })
  expect((await read()).evidence?.verdicts[1]?.state).toBe('candidate')
  expect((await read()).evidence?.checks).toEqual([])
})
it('allows an explicit control and preserves a version disagreement', async () => {
  const { send, read } = await audioSetup()
  stub.mockResolvedValueOnce(
    Response.json({ status: 'success', result: { artist: 'A', title: 'Song (Remix)' } }),
  )
  expect(await send({ control: true, start: 0, offset: 10 })).toMatchObject({ status: 'checked' })
  expect((await read()).evidence?.verdicts[0]).toMatchObject({
    state: 'conflict',
    audioLead: 'A – Song (Remix)',
  })
})
it.each([
  [429, 'limited'],
  [500, 'unavailable'],
  [401, 'credentials'],
  [200, 'rejected'],
] as const)('does not store a negative result on provider error %s', async (code, status) => {
  const { send, read } = await audioSetup()
  stub.mockResolvedValueOnce(
    Response.json({ status: 'error', error: { message: 'do not print' } }, { status: code }),
  )
  expect(await send()).toEqual({ status })
  expect(stub).toHaveBeenCalledTimes(3)
  expect((await read()).evidence!.checks).toHaveLength(1)
})
it('keeps a reported remix unresolved when audio returns only the original', () => {
  const a = assess('00:00 B - Two (ID Remix)', [], 90)
  const result = planChecks(a, 1, [], [{ start: 0, offset: 20, artist: 'B', title: 'Two', provider: 'audd' }])
  expect(result.verdicts[0]).toMatchObject({ state: 'unresolved', audioLead: 'B – Two' })
})

it('checks every window including controls before billing any of them', async () => {
  const { t, input } = await audioSetup()
  const args = {
    videoId,
    cues: [
      { start: 60, offset: 70, control: false },
      { start: 0, offset: 10, control: true },
    ],
  }
  expect(await t.query(internal.djData.previewAudio, args)).toBe(input.revision)
  args.cues[1]!.offset = 56
  await expect(t.query(internal.djData.previewAudio, args)).rejects.toThrow(/window/)
  expect(stub).toHaveBeenCalledTimes(2)
})
it('protects a pending check from reports and delayed completions', async () => {
  const { t, input } = await audioSetup()
  const { wav: _, ...cue } = input
  const first = await t.mutation(internal.djData.beginAudio, cue)
  if (first.cached) throw Error()
  expect(await t.mutation(internal.djData.report, { videoId, revision: cue.revision, start: 0 })).toEqual({
    ok: false,
  })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(first.until + 1)
  try {
    const second = await t.mutation(internal.djData.beginAudio, cue)
    if (second.cached) throw Error()
    await expect(
      t.mutation(internal.djData.finishAudio, { ...cue, until: first.until, result: null }),
    ).rejects.toThrow(/expired/)
    await t.mutation(internal.djData.finishAudio, { ...cue, until: second.until, result: null })
  } finally {
    clock.mockRestore()
  }
})
