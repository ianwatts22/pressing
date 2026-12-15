import { expect, it, vi } from 'vitest'
import { runTrial } from './index'
import { trials } from './trials'

function simulate(choice: string, score: number) {
  const probabilities = Object.fromEntries(
    ['release_1', 'release_2', 'review'].map((key) => [key, choice === key ? score : (1 - score) / 2]),
  )
  const fetch = vi.fn(async (_url: unknown, _options?: RequestInit) =>
    Response.json({ answers: { release: { type: 'choice', choice, confidence: score, probabilities } } }),
  )
  return { apiKey: 'mock', provider: 'google' as const, fetch }
}
it('presents both candidates blind, remaps reversed choices and keeps raw uncertainty for review', async () => {
  const options = simulate('release_1', 0.61)
  const first = await runTrial(0, false, options)
  const second = await runTrial(0, true, options)
  expect(first.result).toEqual({ kind: 'prediction', candidateId: 'a', confidence: 0.61, probability: 0.61 })
  expect(second.result).toMatchObject({ kind: 'prediction', candidateId: 'b' })
  expect(first.baseline).toBeNull()
  const bodies = options.fetch.mock.calls.map(([, opts]) => JSON.parse(JSON.parse(String(opts?.body)).input))
  expect(bodies[0].candidates[0].title).toBe(bodies[1].candidates[1].title)
  for (const b of bodies)
    expect(JSON.stringify(b)).not.toMatch(/"id"|isrc|expected|note|origin|licenseId|baseline|ZZQZX/i)
})
it('keeps deferrals distinct from transport or validation failures', async () => {
  const opts = simulate('review', 0.8)
  for (const i of trials.keys())
    expect((await runTrial(i, false, opts)).result).toMatchObject({ kind: 'prediction', candidateId: null })
  expect((await runTrial(0, false, simulate('review', 0.1))).result).toEqual({
    kind: 'review',
    reason: 'invalid_answer',
  })
  expect(
    (await runTrial(0, false, { ...opts, fetch: async () => new Response(null, { status: 429 }) })).result,
  ).toEqual({ kind: 'review', reason: 'provider_unavailable' })
  await expect(runTrial(-1, false, opts)).rejects.toThrow()
  expect(opts.fetch).toHaveBeenCalledTimes(trials.length)
})
