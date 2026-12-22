import { accountOrigin, spotifyCallback, spotifyReconnectUri } from '../engine/connections'

export const pendingKey = 'pass-the-set.reconnect.spotify'

// The callback serves the account shell. Scrub its URL before the router, Clerk or analytics see it.
function consumeReturn() {
  if (
    typeof window === 'undefined' ||
    location.origin !== accountOrigin ||
    location.origin + location.pathname !== spotifyReconnectUri
  )
    return
  const params = new URLSearchParams(location.search)
  history.replaceState(history.state, '', '/account')
  try {
    const raw = sessionStorage.getItem(pendingKey)
    sessionStorage.removeItem(pendingKey)
    return spotifyCallback(params, raw, Date.now())
  } catch {
    return null
  }
}
let result = consumeReturn()
export function takeCallback() {
  const current = result
  result = undefined
  return current
}
