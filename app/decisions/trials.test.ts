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

it('fails an incomplete run and preserves a reviewable partial result', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs')
  const { spawnSync } = await import('node:child_process')
  const { tmpdir } = await import('node:os')
  const { resolve } = await import('node:path')
  const cwd = mkdtempSync(resolve(tmpdir(), 'trial-test-'))
  try {
    mkdirSync(resolve(cwd, 'node_modules/.bin'), { recursive: true })
    const data = {
      model: 'gemini-decision-2',
      fixtures: JSON.stringify(trials.slice(0, 5)),
      rows: [
        {
          index: 0,
          reverse: false,
          baseline: null,
          result: { kind: 'review', reason: 'provider_unavailable' },
        },
      ],
    }
    writeFileSync(
      resolve(cwd, 'node_modules/.bin/convex'),
      '#!/usr/bin/env node\nconsole.log(' + JSON.stringify(JSON.stringify(data)) + ')',
      { mode: 0o700 },
    )
    const result = spawnSync(process.execPath, [resolve('decisions/runTrials.mjs'), '--run', 'trial.json'], {
      cwd,
      encoding: 'utf8',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('provider_unavailable')
    expect(readFileSync(resolve(cwd, 'trial.json.html'), 'utf8')).toContain('provider_unavailable')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
