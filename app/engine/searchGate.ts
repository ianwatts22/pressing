import * as Effect from 'effect/Effect'

type Permit = { ok: true } | { ok: false; reason: 'pace' | 'budget' | 'provider'; waitMs: number }
type Gate = { claim: () => Promise<Permit>; block: (delayMs: number) => Promise<unknown> }

const gates = new WeakMap<AbortSignal, Gate>()
export function governSearch(signal: AbortSignal, gate: Gate) {
  gates.set(signal, gate)
}
export class SearchPaused extends Error {
  readonly until: number
  constructor(
    readonly reason: 'budget' | 'provider',
    delay: number,
  ) {
    const until = Date.now() + delay
    super(
      (reason === 'budget'
        ? 'Our Spotify search budget is reserved or used up.'
        : 'Spotify searches are paused.') +
        ' Try again after ' +
        new Date(until).toLocaleString() +
        '.',
    )
    this.until = until
  }
}
export async function beforeSearch(signal: AbortSignal) {
  const gate = gates.get(signal)
  if (!gate) return
  const permit = await Effect.runPromise(
    Effect.gen(function* () {
      while (true) {
        const result = yield* Effect.promise(gate.claim)
        if (result?.ok === true) return result
        if (result?.ok !== false || !Number.isFinite(result.waitMs) || result.waitMs <= 0)
          throw Error('Could not verify the search budget.')
        if (result.reason !== 'pace') return result
        yield* Effect.sleep(result.waitMs)
      }
    }),
    { signal },
  )
  signal.throwIfAborted()
  if (!permit.ok && permit.reason !== 'pace') throw new SearchPaused(permit.reason, permit.waitMs)
}
export async function pauseSearch(signal: AbortSignal, ms: number) {
  await gates.get(signal)?.block(Math.ceil(ms))
}
