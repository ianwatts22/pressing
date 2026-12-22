export const accountOrigin = 'https://passtheset.vercel.app'
export const spotifyReconnectUri = accountOrigin + '/auth/spotify/callback'
export const challengeDuration = 10 * 60_000

export type Service = 'apple' | 'spotify'
export type Challenge = { issuedAt: number; revision: string; spki: string }
export type Pending = Challenge & { state: string; verifier: string }

export function reconnectScopes(approvals: { public: boolean }[]) {
  return [
    'playlist-read-private',
    ...new Set(approvals.map((pair) => 'playlist-modify-' + (pair.public ? 'public' : 'private'))),
  ]
}

export function spotifyCallback(params: URLSearchParams, raw: string | null, now: number) {
  if (
    !raw ||
    params.has('error') ||
    params.getAll('code').length !== 1 ||
    params.getAll('state').length !== 1
  )
    return null
  try {
    const saved: Pending = JSON.parse(raw)
    const code = params.get('code')
    if (
      !code ||
      !saved?.state ||
      saved.state !== params.get('state') ||
      !saved.verifier ||
      !saved.revision ||
      !saved.spki ||
      !Number.isSafeInteger(saved.issuedAt) ||
      saved.issuedAt > now ||
      now - saved.issuedAt > challengeDuration
    )
      return null
    const { spki, revision, issuedAt, verifier } = saved
    return { spki, grant: { service: 'spotify' as const, code, verifier, issuedAt, revision } }
  } catch {
    return null
  }
}
