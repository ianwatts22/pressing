import { useEffect, useRef, useState } from 'react'
import { useAction, useMutation, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import type { FunctionReturnType } from 'convex/server'
import { ChevronDown, Link2 } from 'lucide-react'
import { api } from '../convex/_generated/api'
import {
  accountOrigin,
  spotifyReconnectUri,
  type Challenge,
  type Pending,
  type Service,
} from '../engine/connections'
import { base64url, encryptGrant, musicKit } from './personal/auth'
import { Modal, ServiceName } from './parts'
import type { Id } from '../convex/_generated/dataModel'
import { SyncPicker } from './SyncPicker'
import './connections.css'

import { pendingKey, takeCallback } from './spotifyReturn'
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

let callback = takeCallback()

const errors = {
  busy: 'A sync or scan is running. Try again once it finishes.',
  cooldown: 'The music service is limiting requests. Try again later.',
  cleanup: 'Finish or dismiss your cleanup before reconnecting Apple Music.',
  changed: 'We couldn’t confirm the original playlist and its sharing settings.',
  expired: 'This sign-in expired. Reconnect in this tab.',
  denied: 'Music access isn’t available for this account.',
  permissions: 'Spotify didn’t confirm the required playlist permissions.',
}
function message(error: unknown) {
  const code = error instanceof ConvexError && error.data?.code
  if (typeof code === 'string' && Object.hasOwn(errors, code)) return errors[code as keyof typeof errors]
  return 'We couldn’t verify the connection. Check your music account and try again.'
}

function Disconnect({ pairs, disabled }: { pairs: Id<'playlistPairs'>[]; disabled: boolean }) {
  const remove = useMutation(api.connectionData.disconnect)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const close = () => {
    if (!busy) setOpen(false)
  }
  async function confirm() {
    if (busy || disabled) return
    setBusy(true)
    try {
      await remove({ pairs })
      setOpen(false)
    } catch (e) {
      setError(
        e instanceof ConvexError && e.data?.code === 'busy'
          ? 'A music check is running. Try again when it finishes.'
          : 'Your connections changed. Refresh and try again.',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setError('')
          setOpen(true)
        }}
      >
        Disconnect music accounts
      </button>
      {open && (
        <Modal title="Disconnect music accounts?" close={close}>
          <p>
            Stop {pairs.length === 1 ? 'this sync' : pairs.length + ' syncs'} and weekly scans. Remove saved
            connections, cleanup plans, history and preferences from Pass the Set.
          </p>
          <p>
            Your playlists and music stay as they are. Access in Apple and Spotify settings stays unchanged.
            You’ll need a new invitation to reconnect.
          </p>
          <div className="disconnectActions">
            <button type="button" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button type="button" disabled={disabled || busy} onClick={() => void confirm()}>
              {busy ? 'Disconnecting…' : 'Disconnect both'}
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
    </>
  )
}

type Invitation = NonNullable<FunctionReturnType<typeof api.invitations.status>>
export function Connections({ initial }: { initial?: Invitation }) {
  const available = useQuery(api.connectionData.availability, initial ? 'skip' : {})
  const enabled = initial
    ? { spotify: !initial.spotify, apple: initial.spotify && !initial.apple }
    : available
  const start = useAction(initial ? api.firstSync.start : api.connections.start)
  const finish = useAction(initial ? api.firstSync.finish : api.connections.finish)
  const directory = useAction(api.firstSync.directory)
  const preview = useAction(api.firstSync.preview)
  const confirm = useMutation(api.invitations.confirm)
  const cancel = useMutation(api.invitations.cancel)
  const [picking, setPicking] = useState(false)
  const [open, setOpen] = useState(!!initial || callback !== undefined)
  const details = useRef<HTMLDetailsElement>(null)
  const [playerForSignOut, setPlayerForSignOut] = useState<Apple['player']>()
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
      .then(() => setNotice(initial ? '' : 'Spotify reconnected.'))
      .catch((reason) => setError(message(reason)))
      .finally(() => setBusy(undefined))
  }, [enabled, finish])

  async function connect(service: Service) {
    if (busy || !enabled?.[service]) return
    setBusy(service)
    setError('')
    setNotice('')
    setPlayerForSignOut(undefined)
    setApple(undefined)
    try {
      if (service === 'apple' && apple) {
        const { player, revision, issuedAt, spki } = apple
        const user = await player.authorize()
        if (!user) throw Error()
        const box = await encryptGrant(spki, { service, user, issuedAt, revision })
        await finish({ service, box })
        if (initial) setPlayerForSignOut(player)
        setNotice(initial ? '' : 'Apple Music reconnected.')
        return
      }
      const auth = await start({ service })
      if (auth.service === 'spotify') return await openSpotify(auth)
      const { spki, revision, issuedAt } = auth
      const player = await musicKit(auth.developerToken)
      setApple({ spki, revision, issuedAt, player })
      setNotice(
        initial
          ? 'Continue to approve Apple Music.'
          : 'Continue to open Apple Music. Reconnecting clears pending previews.',
      )
    } catch (error) {
      if (service === 'apple' && apple) setPlayerForSignOut(apple.player)
      setError(message(error))
    } finally {
      setBusy(undefined)
    }
  }

  if (!enabled || (!initial && !available?.selfService && !enabled.apple && !enabled.spotify)) return null
  if (location.origin !== accountOrigin)
    return initial ? <a href={accountOrigin + '/account'}>Connect on Pass the Set</a> : null
  if (initial?.apple && picking)
    return (
      <>
        <button className="bare" type="button" onClick={() => setPicking(false)}>
          ← Music connections
        </button>
        <SyncPicker
          directory={() => directory({})}
          preview={preview}
          confirm={async (ticket) => {
            await confirm({ ticket })
          }}
          close={() => setPicking(false)}
        />
      </>
    )
  const action = initial ? 'Connect' : 'Reconnect'
  const services: Service[] = initial ? ['spotify', 'apple'] : ['apple', 'spotify']
  return (
    <details
      ref={details}
      className="musicConnections"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <Link2 size={17} />
        {initial ? 'Connect your music' : 'Music connections'}
        <ChevronDown size={16} />
      </summary>
      {initial ? (
        <p>
          {initial.apple
            ? 'Choose two playlists to preview. Sync starts only after you confirm.'
            : 'Link Spotify first, then Apple Music. You’ll choose exactly which playlists to sync.'}
        </p>
      ) : (
        <p>Reconnect the same accounts for two-way syncs and library scans. Your playlists stay unchanged.</p>
      )}
      {services.map((service) => {
        const name = service === 'apple' ? 'Apple Music' : 'Spotify'
        return (
          <div className="connectionRow" key={service}>
            <ServiceName name={name} />
            {enabled[service] ? (
              <button
                type="button"
                onClick={() => void connect(service)}
                disabled={!!busy}
                aria-label={service === 'apple' && apple ? 'Continue with Apple Music' : action + ' ' + name}
              >
                {busy === service ? 'Connecting…' : service === 'apple' && apple ? 'Continue' : action}
              </button>
            ) : (
              <span>{initial ? (initial[service] ? 'Connected' : 'Up next') : 'Reconnect unavailable'}</span>
            )}
          </div>
        )
      })}
      {initial?.spotify && (
        <div className="connectionSetup">
          {initial.apple && (
            <button
              type="button"
              className="choosePlaylists"
              disabled={!!busy}
              onClick={() => setPicking(true)}
            >
              Choose playlists
            </button>
          )}
          <button
            type="button"
            disabled={!!busy}
            onClick={async () => {
              setBusy('spotify')
              try {
                await cancel({})
                setNotice('')
                setError('')
                setApple(undefined)
                setPicking(false)
                if (playerForSignOut) {
                  try {
                    await playerForSignOut.unauthorize()
                  } catch {
                    setError(
                      'Setup cleared. Sign out of Apple Music in this browser before switching accounts.',
                    )
                    return
                  }
                }
                setPlayerForSignOut(undefined)
              } catch (e) {
                setError(message(e))
              } finally {
                setBusy(undefined)
              }
            }}
          >
            Start over
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {(playerForSignOut || (initial && apple)) && !initial?.apple && (
        <button
          disabled={!!busy}
          onClick={async () => {
            setBusy('apple')
            try {
              await (playerForSignOut ?? apple!.player).unauthorize()
              setError('')
              setNotice(
                initial
                  ? 'Select Apple Music again to switch accounts.'
                  : 'Reconnect Apple Music with your original account.',
              )
              setApple(undefined)
              setPlayerForSignOut(undefined)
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
      {!initial && available?.selfService && (
        <Disconnect key={available.selfService.join(',')} pairs={available.selfService} disabled={!!busy} />
      )}
      {notice && <p role="status">{notice}</p>}
    </details>
  )
}
