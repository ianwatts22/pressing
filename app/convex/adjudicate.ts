import { v } from 'convex/values'
import { internalAction } from './_generated/server'
import { decideRelease } from '../decisions'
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
