import { v } from 'convex/values'
import { internalAction } from './_generated/server'
import { trials } from '../decisions/trials'
import { decideRelease, runTrial } from '../decisions'
import { syntheticCase } from '../decisions/fixtures'

// Internal smoke test only. User imports are never eligible for this endpoint.
export const tryFixture = internalAction({
  args: { provider: v.union(v.literal('openai'), v.literal('google')) },
  returns: v.union(
    v.object({ kind: v.literal('review'), reason: v.string() }),
    v.object({ kind: v.literal('suggestion'), candidateId: v.string(), confidence: v.number() }),
  ),
  handler: async (_, { provider }) =>
    decideRelease(syntheticCase, {
      provider,
      apiKey: process.env[provider === 'google' ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY'] ?? '',
    }),
})

// On demand only. No playlist input, writes, or retries.
export const creditTrial = internalAction({
  args: { start: v.number(), count: v.number() },
  returns: v.object({
    fixtures: v.string(),
    rows: v.array(
      v.object({
        index: v.number(),
        reverse: v.boolean(),
        baseline: v.union(v.string(), v.null()),
        result: v.union(
          v.object({
            kind: v.literal('prediction'),
            candidateId: v.union(v.string(), v.null()),
            confidence: v.number(),
            probability: v.number(),
          }),
          v.object({ kind: v.literal('review'), reason: v.string() }),
        ),
      }),
    ),
  }),
  handler: async (_, { start, count }) => {
    if (
      !Number.isInteger(start) ||
      start < 0 ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 5 ||
      start + count > trials.length
    )
      throw Error('Invalid trial range')
    const options = { provider: 'google' as const, apiKey: process.env.GEMINI_API_KEY ?? '' }
    const fixtures = JSON.stringify(trials.slice(start, start + count))
    const rows = []
    for (let i = start; i < start + count; i++) {
      for (const reverse of [false, true]) {
        const row = await runTrial(i, reverse, options)
        rows.push(row)
        if (
          row.result.kind === 'review' &&
          ['not_configured', 'provider_unavailable'].includes(row.result.reason)
        )
          return { rows, fixtures }
      }
    }
    return { rows, fixtures }
  },
})
