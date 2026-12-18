const storageKey = 'pass-the-set.spotify.pending'
const redirect = 'http://127.0.0.1:4357/auth/spotify/callback'
const scopes = ['user-library-read', 'playlist-read-private']
const syncScopes = ['playlist-read-private', 'playlist-modify-private']
const publicScopes = [...syncScopes, 'playlist-modify-public', 'ugc-image-upload']
let granted = syncScopes
export function isPlaylistSyncCallback() {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey) || '{}').sync === true
  } catch {
    return false
  }
}
export function base64url(input: Uint8Array) {
  return btoa(String.fromCharCode(...input))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}
export function dailyCallback() {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey) || '{}').daily === true
  } catch {
    return false
  }
}
type PairScope = 'public' | 'private'
const pairScopes = (visibility: PairScope) => ['playlist-read-private', 'playlist-modify-' + visibility]
let pairRefresh: string | undefined
export function pairGrant(spki: string, client: string, user: string, details: object) {
  if (!pairRefresh || !user) throw Error('Reconnect both services')
  return encryptGrant(spki, { ...details, client, user, refresh: pairRefresh })
}
export async function authorizeSpotify(
  clientId: string,
  sync = false,
  publicId?: string,
  daily = false,
  pair?: PairScope,
) {
  const requested = pair
    ? pairScopes(pair)
    : daily
      ? ['playlist-modify-public']
      : sync
        ? publicId
          ? publicScopes
          : syncScopes
        : scopes
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)))
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    scope: requested.join(' '),
    state,
    code_challenge_method: 'S256',
    code_challenge: base64url(new Uint8Array(digest)),
  })
  sessionStorage.setItem(
    storageKey,
    JSON.stringify({ state, verifier, sync, publicId, daily, pair, at: Date.now() }),
  )
  location.assign('https://accounts.spotify.com/authorize?' + params)
}
export async function exchange(clientId: string, params: URLSearchParams, sync = false) {
  const pending = sessionStorage.getItem(storageKey)
  sessionStorage.removeItem(storageKey)
  const { state, verifier, at, publicId, daily, pair } = JSON.parse(pending || '{}')
  const requested = pair
    ? pairScopes(pair)
    : daily
      ? ['playlist-modify-public']
      : sync
        ? publicId
          ? publicScopes
          : syncScopes
        : scopes
  const code = params.get('code')
  if (
    sync !== (JSON.parse(pending || '{}').sync === true) ||
    (sync && (publicId || '') !== (sessionStorage.getItem('pts.publicId') || '')) ||
    !state ||
    state !== params.get('state') ||
    !verifier ||
    !at ||
    Date.now() - at > 1800000
  )
    throw Error('This sign-in expired. Connect Spotify again in this tab.')
  if (!code || params.has('error')) throw Error('Spotify access wasn’t granted. Connect again to continue.')
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: redirect,
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw Error('Spotify could not complete sign-in. Connect again.')
  const data = await response.json()
  if (
    typeof data.access_token !== 'string' ||
    !data.access_token ||
    !requested.every((s) => data.scope?.split(' ').includes(s))
  )
    throw Error('Spotify permissions are incomplete. Reconnect to continue.')
  if (pair) pairRefresh = data.refresh_token
  if (sync) {
    granted = requested
    refresh = data.refresh_token
    expires = Date.now() + (data.expires_in || 3600) * 1000
    current = data.access_token
  }
  return data.access_token as string
}
type Player = { authorize(): Promise<string>; unauthorize(): Promise<void> }
type MusicKit = {
  configure(config: { developerToken: string; app: { name: string; build: string } }): Promise<Player>
}
export async function musicKit(developerToken: string) {
  const api = () => (window as Window & { MusicKit?: MusicKit }).MusicKit
  if (!api()) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      const timeout = setTimeout(() => reject(Error('Apple Music took too long to load.')), 20000)
      document.addEventListener(
        'musickitloaded',
        () => {
          clearTimeout(timeout)
          resolve()
        },
        { once: true },
      )
      script.onerror = () => {
        clearTimeout(timeout)
        reject(Error('Apple Music could not load.'))
      }
      script.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js'
      document.head.append(script)
    })
  }
  const kit = api()
  if (!kit) throw Error('MusicKit did not initialize.')
  return kit.configure({ developerToken, app: { name: 'Pass the Set', build: '1.0.0' } })
}

// The private sync session ends when its tab closes.
let refresh: string | undefined
let current = ''
let expires = 0
export async function syncAccess(client: string, signal: AbortSignal) {
  if (current && Date.now() < expires - 120000) return current
  const expired = 'Reconnect Spotify for playlist changes.'
  if (!refresh) throw Error(expired)
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: client }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  })
  if (!response.ok) throw Error(expired)
  const data = await response.json()
  if (!data.access_token || (data.scope && !granted.every((s) => data.scope.split(' ').includes(s))))
    throw Error(expired)
  refresh = data.refresh_token || refresh
  current = data.access_token
  expires = Date.now() + (data.expires_in || 3600) * 1000
  return current
}

const encode = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
export async function encryptedGrant(client: string, spki: string) {
  if (!refresh || !granted.includes('playlist-modify-public')) throw Error('Connect Spotify again.')
  return encryptGrant(spki, { client, refresh })
}
export async function encryptGrant(spki: string, grant: object) {
  const key = await crypto.subtle.importKey(
    'spki',
    Uint8Array.from(atob(spki), (x) => x.charCodeAt(0)),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt'],
  )
  const secret = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const body = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    secret,
    new TextEncoder().encode(JSON.stringify(grant)),
  )
  const wrapped = await crypto.subtle.encrypt('RSA-OAEP', key, await crypto.subtle.exportKey('raw', secret))
  return [encode(wrapped), encode(iv.buffer), encode(body)].join('.')
}
