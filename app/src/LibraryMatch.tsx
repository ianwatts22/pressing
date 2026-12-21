import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAuth } from '@clerk/react'
import { useAction, useConvexAuth, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { api } from '../convex/_generated/api'
import type { Batch } from '../engine'
import { AccountProviders } from './Account'
import { accountUrl } from './accountLinks'
import { Modal } from './parts'

type Props = { current: Batch; close: () => void; open: (batch: Batch) => void }

function Compare({ current, open }: Pick<Props, 'current' | 'open'>) {
  const { isLoaded, isSignedIn } = useAuth()
  const { isAuthenticated, isLoading } = useConvexAuth()
  const enabled = useQuery(api.users.connected, isAuthenticated ? {} : 'skip')
  const library = useAction(api.pairRunner.library)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [partial, setPartial] = useState<{ batch: Batch; message: string }>()
  const active = useRef(false)
  useEffect(() => {
    active.current = !!enabled && isAuthenticated
    return () => {
      active.current = false
    }
  }, [enabled, isAuthenticated])
  async function check() {
    if (reading || !active.current) return
    setReading(true)
    setError('')
    try {
      const { songs, market, skipped, degraded } = await library({})
      if (!active.current) return
      const stream = new Blob([songs]).stream().pipeThrough(new DecompressionStream('gzip'))
      const destination: Batch['destination'] = await new Response(stream).json()
      if (!active.current) return
      if (!destination.length) {
        setError('No readable songs in this library.')
        return
      }
      const batch: Batch = {
        ...current,
        scope: [current.scope[0], current.scope[1], 'Apple Music', market.toUpperCase() || current.scope[3]],
        destinationRole: 'library',
        destination,
      }
      if (skipped || degraded) {
        setPartial({
          batch,
          message: [
            skipped && skipped + ' songs couldn’t be read',
            degraded && degraded + ' songs have incomplete details',
          ]
            .filter(Boolean)
            .join(' · '),
        })
      } else open(batch)
    } catch (e) {
      const code = e instanceof ConvexError ? e.data?.code : ''
      setError(
        code === 'tooLarge'
          ? 'This library is too large to compare here. Use Find duplicates to check one playlist at a time.'
          : code === 'busy' || code === 'cooldown'
            ? 'Another check is running or just finished. Try again in a moment.'
            : 'Couldn’t read your Apple Music library. Try again later.',
      )
    } finally {
      setReading(false)
    }
  }
  if (!isLoaded || isLoading) return <p role="status">Checking your account…</p>
  if (!isSignedIn || !isAuthenticated)
    return (
      <>
        <p>Sign in, then return here and reopen this comparison.</p>
        <a className="primary" href={accountUrl()} target="_blank" rel="noreferrer">
          Sign in to your account
        </a>
      </>
    )
  if (enabled === undefined) return <p role="status">Checking Apple Music access…</p>
  if (!enabled) return <p>Apple Music isn’t linked to this account. Connections are in private beta.</p>
  if (partial)
    return (
      <>
        <p>{partial.message}</p>
        <button className="primary" onClick={() => open(partial.batch)}>
          Compare readable songs
        </button>
      </>
    )
  return (
    <>
      <p>
        Compare <strong>{current.name}</strong> with your saved songs. Your Apple Music library stays
        unchanged.
      </p>
      {error && <p role="alert">{error}</p>}
      {reading ? (
        <p role="status">
          Reading Apple Music… Large libraries can take a few minutes. Keep this window open.
        </p>
      ) : (
        <button className="primary" onClick={check}>
          Compare with Apple Music
        </button>
      )}
    </>
  )
}

type ViewProps = Omit<Props, 'open'> & {
  visible: boolean
  children: (batch: Batch) => ReactNode
}

// Keep the private destination inside the authenticated session, even after the dialog closes.
function Session({ current, visible, children, close }: ViewProps) {
  const [match, setMatch] = useState<Pick<Batch, 'destination' | 'scope'>>()
  const batch = useMemo<Batch>(
    () =>
      match
        ? {
            ...current,
            destination: match.destination,
            destinationRole: 'library',
            scope: [current.scope[0], current.scope[1], match.scope[2], match.scope[3]],
          }
        : current,
    [current, match],
  )
  return (
    <>
      {children(batch)}
      {visible && (
        <Modal title="Match my library" close={close}>
          <Compare
            current={current}
            open={({ destination, scope }) => {
              setMatch({ destination, scope })
              close()
            }}
          />
        </Modal>
      )}
    </>
  )
}
function Viewer(props: ViewProps) {
  const { sessionId, userId } = useAuth()
  const { isAuthenticated } = useConvexAuth()
  const enabled = useQuery(api.users.connected, isAuthenticated ? {} : 'skip')
  return <Session key={enabled && isAuthenticated ? sessionId + '-' + userId : 'guest'} {...props} />
}
export default function LibraryMatch(props: ViewProps) {
  const origin = import.meta.env.VITE_ACCOUNT_ORIGIN
  if (origin && location.origin !== origin) {
    return (
      <>
        {props.children(props.current)}
        {props.visible && (
          <Modal title="Match my library" close={props.close}>
            <p>Music accounts are available on the main site.</p>
            <a
              className="primary"
              href={
                origin + '/studio' + (location.hash.startsWith('#listen=') ? location.hash : '?tracklist=1')
              }
              target="_blank"
              rel="noreferrer"
            >
              Open Studio
            </a>
          </Modal>
        )}
      </>
    )
  }
  return (
    <AccountProviders>
      <Viewer {...props} />
    </AccountProviders>
  )
}
