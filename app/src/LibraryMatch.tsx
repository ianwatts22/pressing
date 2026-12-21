import { useEffect, useRef, useState } from 'react'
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
      const { pages, market, skipped, degraded } = await library({})
      if (!active.current) return
      const destination = pages.flat()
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
        code === 'busy' || code === 'cooldown'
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
      <p>
        <a href={accountUrl()} target="_blank" rel="noreferrer">
          Sign in to your account
        </a>
        , then reopen this comparison.
      </p>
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
      <p>Check {current.name} against your saved Apple Music songs. Nothing will be added or removed.</p>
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

function Viewer(props: Pick<Props, 'current' | 'open'>) {
  const { userId } = useAuth()
  return <Compare key={userId} {...props} />
}
export default function LibraryMatch({ close, ...props }: Props) {
  return (
    <Modal title="Match my library" close={close}>
      <AccountProviders>
        <Viewer {...props} />
      </AccountProviders>
    </Modal>
  )
}
