type Counts = { eligible: number; setSeconds: number; checks: number }

// Marginal price for one 10s check. Excludes monthly minimums and optional metadata.
const rates = { audD: 5 / 1000, acrCloudMusic: (3 * 1.8) / 1000 }

export function estimatedRecognitionUsd({ eligible, setSeconds, checks }: Counts) {
  if (![eligible, setSeconds, checks].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw Error('Invalid DJ benchmark counts')
  const round = (n: number) => Number(n.toFixed(8))
  function estimate(perRequest: number) {
    const total = checks * perRequest
    return {
      perRequest,
      total: round(total),
      perTrack: eligible ? round(total / eligible) : null,
      perSetHour: setSeconds ? round((total * 3600) / setSeconds) : null,
    }
  }
  return { audD: estimate(rates.audD), acrCloudMusic: estimate(rates.acrCloudMusic) }
}
