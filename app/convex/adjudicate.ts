import { v } from 'convex/values'
import { internalAction } from './_generated/server'
import { trials } from '../decisions/trials'
import { decideRelease, runTrial } from '../decisions'
import { models } from '../decisions/models'
import { syntheticCase } from '../decisions/fixtures'

const geminiRoute = v.union(v.literal('google'), v.literal('gateway'))
function credentials(provider: keyof typeof models) {
  const name = { google: 'GEMINI_API_KEY', gateway: 'AI_GATEWAY_API_KEY', openai: 'OPENAI_API_KEY' }[provider]
  return { provider, apiKey: process.env[name] ?? '' }
}

// Internal smoke test only. User imports are never eligible for this endpoint.
export const tryFixture = internalAction({
  args: { provider: v.union(v.literal('openai'), geminiRoute) },
  returns: v.union(
    v.object({ kind: v.literal('review'), reason: v.string() }),
    v.object({ kind: v.literal('suggestion'), candidateId: v.string(), confidence: v.number() }),
  ),
  handler: async (_, { provider }) => decideRelease(syntheticCase, credentials(provider)),
})

// On demand only. No playlist input, writes, or retries.
export const creditTrial = internalAction({
  args: { start: v.number(), count: v.number(), provider: v.optional(geminiRoute) },
  returns: v.object({
    model: v.string(),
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
  handler: async (_, { start, count, provider = 'google' }) => {
    if (
      !Number.isInteger(start) ||
      start < 0 ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 5 ||
      start + count > trials.length
    )
      throw Error('Invalid trial range')
    const options = credentials(provider)
    const model = models[provider]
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
          return { model, rows, fixtures }
      }
    }
    return { model, rows, fixtures }
  },
})
