import { describe, expect, it, vi } from 'vitest'
import { evaluateSynthetic } from './evaluate'
import { evaluationCases, syntheticCase } from './fixtures'
import { decideRelease, type DecisionInput, type DecisionProvider, type DecisionTrack } from './index'

const mockKey = 'unit-test-only'
const blocked = { kind: 'review', reason: 'origin_blocked' }
const denied = vi.fn<typeof fetch>(async () => {
  throw new Error('unexpected request')
})
const defaults = { provider: 'openai', apiKey: mockKey, fetch: denied } as const

const licensedTrack = (track: DecisionTrack): DecisionTrack => ({
  ...track,
  origin: 'licensed',
  licenseId: 'grant-1',
  isrc: 'ZZEXA2600017',
})
const licensed: DecisionInput = {
  source: licensedTrack(syntheticCase.source),
  candidates: syntheticCase.candidates.map(licensedTrack),
}

function replay(provider: DecisionProvider, winner: string, confidence = 0.98) {
  const labels = ['release_1', 'release_2', 'review']
  const probabilities = labels.map((value) => ({
    value,
    probability: value === winner ? confidence : (1 - confidence) / 2,
  }))
  const choice = { type: 'choice', choice: winner, confidence }
  if (provider !== 'google')
    return {
      answers: [{ ...choice, name: 'release', probabilities }],
    }
  return {
    answers: {
      release: {
        ...choice,
        probabilities: Object.fromEntries(probabilities.map((p) => [p.value, p.probability])),
      },
    },
  }
}

describe.each(['openai', 'google', 'gateway'] as const)('%s Decisions', (provider) => {
  it.each(evaluationCases)('checks the offline replay for $name', async ({ input, expected }) => {
    // These are canned wire responses, not predictions or a measure of model accuracy.
    const winner = expected === 'owned' || input.candidates[0]?.id === 'reissue' ? 'release_2' : 'release_1'
    const send = vi.fn<typeof fetch>(async () => Response.json(replay(provider, winner)))
    const result = await decideRelease(input, { provider, apiKey: mockKey, fetch: send })
    expect(send).toHaveBeenCalledTimes(expected === null ? 0 : 1)
    if (expected === null) {
      expect(result.kind).toBe('review')
      return
    }
    expect(result).toEqual({ kind: 'suggestion', candidateId: expected, confidence: 0.98 })
    const [url, options] = send.mock.calls[0]!
    expect(options?.method).toBe('POST')
    expect(options?.redirect).toBe('error')
    const body = JSON.parse(String(options?.body))
    const request = JSON.parse(body.input)
    expect(request.candidates.map((c: { label: string }) => c.label)).toEqual(['release_1', 'release_2'])
    expect(body.input).not.toMatch(/School Dance Hits|"id"|"origin"/)
    const headers = new Headers(options?.headers)
    if (provider !== 'google') {
      expect(url).toBe(
        provider === 'gateway'
          ? 'https://ai-gateway.vercel.sh/v1/decisions'
          : 'https://api.openai.com/v1/decisions',
      )
      expect(headers.has('x-goog-api-key')).toBe(false)
      if (provider === 'gateway') expect(body.prompt_cache_options).toBeUndefined()
      expect(headers.get('authorization')).toBe('Bearer ' + mockKey)
      expect(body.model).toBe(provider === 'gateway' ? 'google/gemini-decision-2' : 'gpt-6-luna')
      expect(body.questions[0].name).toBe('release')
      expect(body.questions[0].choices.map((c: { value: string }) => c.value)).toEqual([
        'release_1',
        'release_2',
        'review',
      ])
    } else {
      expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/decisions')
      expect(headers.get('x-goog-api-key')).toBe(mockKey)
      expect(body.model).toBe('gemini-decision-2')
      expect(headers.has('authorization')).toBe(false)
      expect(Object.keys(body.questions.release.criteria)).toEqual(['release_1', 'release_2', 'review'])
    }
  })

  it.each([
    ['unknown', 0.99, 'invalid_answer'],
    ['review', 0.98, 'abstained'],
    ['release_1', 0.6, 'uncertain'],
  ] as const)('abstains for %s at %s', async (value, confidence, reason) => {
    const result = await decideRelease(syntheticCase, {
      provider,
      apiKey: mockKey,
      fetch: async () => Response.json(replay(provider, value, confidence)),
    })
    expect(result).toEqual({ kind: 'review', reason })
  })
})

it.each(['spotify', 'soundcloud', 'apple', 'youtube', 'unknown'] as const)(
  'blocks every %s source or candidate before a model call, even a filtered candidate',
  async (origin) => {
    const opts = { ...defaults, allowsLicense: () => true }
    const source = { ...licensed.source, origin }
    const disallowed = { ...source, id: 'blocked', available: false }
    expect(await decideRelease({ ...licensed, source }, opts)).toEqual(blocked)
    expect(
      await decideRelease({ ...licensed, candidates: [...licensed.candidates, disallowed] }, opts),
    ).toEqual(blocked)
    expect(denied).not.toHaveBeenCalled()
  },
)

it('rejects metadata falsely relabeled synthetic, unknown fields, or repeated IDs', async () => {
  const forged = { ...syntheticCase.source, title: 'Unverified source' }
  expect(await decideRelease({ ...syntheticCase, source: forged }, defaults)).toEqual(blocked)
  const extra = { ...syntheticCase.source, playlist: 'private name' }
  const repeated = [syntheticCase.source, syntheticCase.source]
  const invalid = { kind: 'review', reason: 'invalid_input' }
  expect(await decideRelease({ ...syntheticCase, source: extra }, defaults)).toEqual(invalid)
  expect(await decideRelease({ ...syntheticCase, candidates: repeated }, defaults)).toEqual(invalid)
  expect(denied).not.toHaveBeenCalled()
})

it('requires trusted grants covering the entire shortlist before sending only permitted fields', async () => {
  expect(await decideRelease(licensed, defaults)).toEqual(blocked)
  expect(await decideRelease(licensed, { ...defaults, allowsLicense: (t) => t.id !== 'collection' })).toEqual(
    blocked,
  )
  expect(
    await decideRelease(licensed, {
      ...defaults,
      allowsLicense: () => {
        throw Error('grant expired')
      },
    }),
  ).toEqual(blocked)
  expect(denied).not.toHaveBeenCalled()
  const send = vi.fn<typeof fetch>(async () => Response.json(replay('openai', 'release_1')))
  const result = await decideRelease(licensed, {
    ...defaults,
    allowsLicense: (t, provider) => provider === 'openai' && t.licenseId === 'grant-1',
    fetch: send,
  })
  expect(result.kind).toBe('suggestion')
  expect(send.mock.calls[0]![1]?.body).not.toMatch(/grant-1|ZZEXA|licensed|unit-test-only/)
})

it.each([
  { explicit: true },
  { seconds: 246 },
  { isrc: 'ZZEXA2600018' },
  { artist: 'Another band' },
  { album: 'Various Artists' },
  { albumArtist: 'Various Artists' },
  { version: 'radio' },
])('holds hard conflicts before inference %j', async (conflict) => {
  const candidates = [{ ...licensed.source, id: 'candidate', ...conflict }]
  const result = await decideRelease({ ...licensed, candidates }, { ...defaults, allowsLicense: () => true })
  expect(result).toEqual({ kind: 'review', reason: 'no_compatible_release' })
  expect(denied).not.toHaveBeenCalled()
})

it('turns refusal, incomplete and contradictory answers into review', async () => {
  const payloads = [
    { answers: [{ name: 'release', type: 'refusal' }] },
    { answers: [] },
    {
      answers: [
        { name: 'release', type: 'choice', choice: 'release_1', confidence: 0.99, probabilities: [] },
      ],
    },
    {
      answers: [
        {
          name: 'release',
          type: 'choice',
          choice: 'release_1',
          confidence: 0.99,
          probabilities: ['release_1', 'release_2', 'review'].map((value) => ({
            value,
            probability: 0.99,
          })),
        },
      ],
    },
  ]
  for (const answer of payloads) {
    const result = await decideRelease(syntheticCase, {
      ...defaults,
      fetch: async () => Response.json(answer),
    })
    expect(result.kind).toBe('review')
  }
})

it('never retries unavailable providers or exposes their raw messages', async () => {
  const fail = vi.fn<typeof fetch>(async () => new Response('private diagnostic', { status: 429 }))
  const result = await decideRelease(syntheticCase, { ...defaults, fetch: fail })
  expect(result).toEqual({ kind: 'review', reason: 'provider_unavailable' })
  expect(fail).toHaveBeenCalledOnce()
  expect(await decideRelease(syntheticCase, { ...defaults, apiKey: '' })).toEqual({
    kind: 'review',
    reason: 'not_configured',
  })
  expect(denied).not.toHaveBeenCalled()
})

it('counts wrong suggestions separately from missed suggestions and expected reviews', async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(replay('openai', 'release_1')))
    .mockResolvedValueOnce(Response.json(replay('openai', 'release_1')))
    .mockResolvedValueOnce(Response.json(replay('openai', 'review')))
  const summary = await evaluateSynthetic({ ...defaults, fetch: send })
  expect(send).toHaveBeenCalledTimes(3)
  expect(summary).toMatchObject({
    correctSuggestions: 1,
    wrongSuggestions: 1,
    correctReviews: 2,
    missedSuggestions: 1,
  })
})

it('aborts a stalled request and falls back to review', async () => {
  vi.useFakeTimers()
  try {
    const pending = decideRelease(syntheticCase, {
      ...defaults,
      fetch: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        }),
    })
    await vi.advanceTimersByTimeAsync(8001)
    expect(await pending).toEqual({ kind: 'review', reason: 'provider_unavailable' })
  } finally {
    vi.useRealTimers()
  }
})

it('keeps the trial gateway closed to even licensed imports and never retries a rejected gateway request', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 401 }))
  const options = { provider: 'gateway' as const, apiKey: mockKey, allowsLicense: () => true, fetch }
  expect(await decideRelease(licensed, options)).toEqual(blocked)
  expect(fetch).not.toHaveBeenCalled()
  expect(await decideRelease(syntheticCase, options)).toEqual({
    kind: 'review',
    reason: 'provider_unavailable',
  })
  expect(fetch).toHaveBeenCalledTimes(1)
})
