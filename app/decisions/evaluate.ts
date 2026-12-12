import { evaluationCases } from './fixtures'
import { decideRelease, type DecisionOptions, type DecisionResult } from './index'

// Server-side only. With an API key and no injected transport, this makes billable calls.
export async function evaluateSynthetic(options: DecisionOptions) {
  const cases: Array<{ name: string; expected: string | null; result: DecisionResult }> = []
  let correctSuggestions = 0
  let wrongSuggestions = 0
  let correctReviews = 0
  let missedSuggestions = 0
  for (const { name, input, expected } of evaluationCases) {
    const result = await decideRelease(input, options)
    cases.push({ name, expected, result })
    if (result.kind === 'review') {
      if (expected === null) correctReviews++
      else missedSuggestions++
    } else if (result.candidateId === expected) correctSuggestions++
    else wrongSuggestions++
  }
  return { cases, correctSuggestions, wrongSuggestions, correctReviews, missedSuggestions }
}
