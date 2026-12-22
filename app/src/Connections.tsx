import { useEffect, useRef, useState } from 'react'
import { useAction, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import type { FunctionReturnType } from 'convex/server'
import { ChevronDown, Link2 } from 'lucide-react'
import { api } from '../convex/_generated/api'
import {
  accountOrigin,
  spotifyCallback,
  spotifyReconnectUri,
  type Challenge,
  type Pending,
  type Service,
} from '../engine/connections'
import { base64url, encryptGrant, musicKit } from './personal/auth'
import { ServiceName } from './parts'
import './connections.css'

const pendingKey = 'pass-the-set.reconnect.spotify'
type Start = FunctionReturnType<typeof api.connections.start>
type Apple = Challenge & { player: Awaited<ReturnType<typeof musicKit>> }

async function openSpotify({
  client,
  scopes,
  revision,
  issuedAt,
  spki,
}: Extract<Start, { service: 'spotify' }>) {
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const params = new URLSearchParams({
    client_id: client,
    response_type: 'code',
    redirect_uri: spotifyReconnectUri,
    scope: scopes.join(' '),
    state,
    code_challenge_method: 'S256',
    code_challenge: base64url(new Uint8Array(digest)),
  })
  const pending: Pending = { state, verifier, revision, issuedAt, spki }
  sessionStorage.setItem(pendingKey, JSON.stringify(pending))
  location.assign('https://accounts.spotify.com/authorize?' + params)
}

// Consume the callback before Clerk mounts, and never put the code or tokens in browser storage.
function consumeReturn() {
  if (typeof window === 'undefined' || location.origin !== accountOrigin || location.pathname !== '/account')
    return
  const params = new URLSearchParams(location.search)
  if (params.get('tool') !== 'connect' || !(params.has('code') || params.has('error'))) return
  history.replaceState(history.state, '', '/account')
  try {
    const raw = sessionStorage.getItem(pendingKey)
    sessionStorage.removeItem(pendingKey)
    return spotifyCallback(params, raw, Date.now())
  } catch {
    return null
  }
}
let callback = consumeReturn()

const errors = {
  busy: 'A sync or scan is running. Try again once it finishes.',
  cooldown: 'The music service is limiting requests. Try again later.',
  cleanup: 'Finish or dismiss your cleanup before reconnecting Apple Music.',
  changed: 'We couldn’t confirm the original playlist and its sharing settings.',
  expired: 'This sign-in expired. Reconnect in this tab.',
  denied: 'Reconnect isn’t available for this account.',
  permissions: 'Spotify didn’t confirm the required playlist permissions.',
}
function message(error: unknown) {
  const code = error instanceof ConvexError && error.data?.code
  if (typeof code === 'string' && Object.hasOwn(errors, code)) return errors[code as keyof typeof errors]
  return 'We couldn’t verify the connection. Try again with the original music account.'
}

export function Connections() {
  const enabled = useQuery(api.connectionData.availability)
  const start = useAction(api.connections.start)
  const finish = useAction(api.connections.finish)
  const [open, setOpen] = useState(callback !== undefined)
  const details = useRef<HTMLDetailsElement>(null)
  const [rejected, setRejected] = useState<Apple['player']>()
  const [apple, setApple] = useState<Apple>()
  const [busy, setBusy] = useState<Service>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (callback === undefined || enabled === undefined) return
    details.current?.scrollIntoView({ block: 'nearest' })
    const pending = callback
    callback = undefined
    if (!enabled?.spotify || !pending) {
      setError('Spotify sign-in wasn’t completed. Reconnect in this tab.')
      return
    }
    setBusy('spotify')
    void encryptGrant(pending.spki, pending.grant)
      .then((box) => finish({ service: 'spotify', box }))
      .then(() => setNotice('Spotify reconnected.'))
      .catch((reason) => setError(message(reason)))
      .finally(() => setBusy(undefined))
  }, [enabled, finish])

  async function connect(service: Service) {
    if (busy || !enabled?.[service]) return
    setBusy(service)
    setError('')
    setNotice('')
    setRejected(undefined)
    setApple(undefined)
    try {
      if (service === 'apple' && apple) {
        const { player, revision, issuedAt, spki } = apple
        const user = await player.authorize()
        if (!user) throw Error()
        const box = await encryptGrant(spki, { service, user, issuedAt, revision })
        await finish({ service, box })
        setNotice('Apple Music reconnected.')
        return
      }
      const auth = await start({ service })
      if (auth.service === 'spotify') return await openSpotify(auth)
      const { spki, revision, issuedAt } = auth
      const player = await musicKit(auth.developerToken)
      setApple({ spki, revision, issuedAt, player })
      setNotice('Continue to open Apple Music. Reconnecting clears pending previews.')
    } catch (error) {
      if (service === 'apple' && apple) setRejected(apple.player)
      setError(message(error))
    } finally {
      setBusy(undefined)
    }
  }

  if (!enabled || location.origin !== accountOrigin || (!enabled.apple && !enabled.spotify)) return null
  return (
    <details
      ref={details}
      className="musicConnections"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <Link2 size={17} />
        Music connections
        <ChevronDown size={16} />
      </summary>
      <p>Reconnect the same accounts for two-way syncs and library scans. Your playlists stay unchanged.</p>
      {(['apple', 'spotify'] as const).map((service) => {
        const name = service === 'apple' ? 'Apple Music' : 'Spotify'
        return (
          <div className="connectionRow" key={service}>
            <ServiceName name={name} />
            {enabled[service] ? (
              <button
                type="button"
                onClick={() => void connect(service)}
                disabled={!!busy}
                aria-label={service === 'apple' && apple ? 'Continue with Apple Music' : 'Reconnect ' + name}
              >
                {busy === service ? 'Connecting…' : service === 'apple' && apple ? 'Continue' : 'Reconnect'}
              </button>
            ) : (
              <span>Reconnect unavailable</span>
            )}
          </div>
        )
      })}
      {error && <p role="alert">{error}</p>}
      {rejected && enabled.apple && (
        <button
          disabled={!!busy}
          onClick={async () => {
            setBusy('apple')
            try {
              await rejected.unauthorize()
              setError('')
              setNotice('Reconnect Apple Music with your original account.')
              setRejected(undefined)
            } catch {
              setError('Couldn’t sign out of Apple Music. Try again in a new browser session.')
            } finally {
              setBusy(undefined)
            }
          }}
        >
          Sign out of Apple Music in this browser
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
    </details>
  )
}
