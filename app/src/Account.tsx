import { useEffect, useState } from 'react'
import { ClerkProvider, SignIn, SignUp, UserButton, useAuth, useUser } from '@clerk/react'
import { ConvexProviderWithClerk } from 'convex/react-clerk'
import { ConvexReactClient, useAction, useConvexAuth, useMutation, useQuery } from 'convex/react'
import { MusicHome } from './MusicHome'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../convex/_generated/api'
import { ArrowRight, ArrowRightLeft } from 'lucide-react'
import { Brand, ServiceName } from './parts'
import { ConnectedActions, type Panel } from './ConnectedActions'
import { AppleReview } from './AppleReview'
import { SyncPicker } from './SyncPicker'
import './account.css'

function Retry() {
  return (
    <>
      <p role="alert">We couldn’t open your account.</p>
      <a href="/account">Try again</a>
    </>
  )
}

function Pending() {
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), 15000)
    return () => window.clearTimeout(timer)
  }, [])
  return expired ? (
    <>
      <p role="status">Still connecting to your account…</p>
      <a href="/account">Retry connection</a>
    </>
  ) : (
    <p role="status">Checking your account…</p>
  )
}

const states: Record<string, string> = {
  ready: 'Waiting for first check',
  connected: 'Connected',
  checking: 'Checking now',
  unchanged: 'No changes',
  verified: 'Additions verified',
  cooldown: 'Waiting for the service',
  budget: 'Waiting for the next window',
  pending: 'Check recent additions',
  reconnect: 'Connection expired',
  changed: 'Playlist changed · sync paused',
  interrupted: 'Check interrupted',
  unconfirmed: 'Check recent additions',
  batch: 'More tracks to check',
  preview: 'Preview ready',
  stale: 'Playlist has changed',
  failed: 'Check failed',
}

type SyncRow = FunctionReturnType<typeof api.users.syncStatus>[number]

function SyncCard({ row }: { row: SyncRow }) {
  const { name, twoWay, cadence, checked, state, held, checkingUntil } = row
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!checkingUntil || checkingUntil <= now) return
    const timeout = window.setTimeout(() => setNow(Date.now()), Math.max(0, checkingUntil - Date.now()) + 20)
    return () => clearTimeout(timeout)
  }, [checkingUntil, now])
  const checking = !!checkingUntil && checkingUntil > now
  const Direction = twoWay ? ArrowRightLeft : ArrowRight
  return (
    <article>
      <div className="syncTitle">
        <h3>{name}</h3>
        <span>{checking ? 'Checking' : cadence}</span>
      </div>
      <div className="syncRoute">
        <ServiceName name="Apple Music" />
        <Direction size={16} aria-label={twoWay ? 'both ways' : 'to'} />
        <ServiceName name="Spotify" />
      </div>
      <p>
        {checking ? states.checking : (states[state] ?? 'Check incomplete')}
        {row.waiting && <strong> · {row.waiting} to check later</strong>}
        {held > 0 && <strong> · {held} held back</strong>}
      </p>
      {checked > 0 && (
        <small>
          {twoWay ? 'Last successful check' : 'Last check'}{' '}
          {new Date(checked).toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })}
        </small>
      )}
    </article>
  )
}

function Syncs() {
  const rows = useQuery(api.users.syncStatus)
  if (!rows)
    return (
      <p className="accountHint" role="status">
        Checking your syncs…
      </p>
    )
  if (!rows.length) return <p className="accountHint">Start with a playlist file or paste a tracklist.</p>
  return (
    <>
      <section className="syncList" aria-label="Playlist syncs">
        <h2>Playlist syncs</h2>
        {rows.map((row, i) => (
          <SyncCard key={i} row={row} />
        ))}
        <details>
          <summary>How these syncs work</summary>
          <p>Only verified additions go through. Tracks held back need another check. Nothing is removed.</p>
        </details>
      </section>
      <h2 className="fileTitle">File tools</h2>
    </>
  )
}

function Profile() {
  const { user } = useUser()
  const enabled = useQuery(api.users.connected)
  const directory = useAction(api.pairRunner.directory)
  const preview = useAction(api.pairRunner.preview)
  const scan = useAction(api.pairRunner.scan)
  const confirm = useMutation(api.users.confirm)
  const [panel, open] = useState<Panel>()
  const [queued, setQueued] = useState(false)
  const close = () => open(undefined)
  const active = enabled && panel
  const ensure = useMutation(api.users.ensure)
  const [status, setStatus] = useState<'pending' | 'ready' | 'failed'>('pending')
  useEffect(() => {
    void ensure({}).then(
      () => setStatus('ready'),
      () => setStatus('failed'),
    )
  }, [ensure])

  return (
    <MusicHome
      focused={!!active}
      profile={
        <>
          <span className="viewer">{user?.primaryEmailAddress?.emailAddress ?? user?.fullName}</span>
          <UserButton />
        </>
      }
    >
      {status === 'failed' ? (
        <Retry />
      ) : status === 'pending' ? (
        <Pending />
      ) : active === 'sync' ? (
        <SyncPicker
          directory={() => directory({})}
          preview={preview}
          confirm={async (ticket) => {
            await confirm({ ticket })
            setQueued(true)
          }}
          close={close}
        />
      ) : active === 'scan' ? (
        <AppleReview scan={() => scan({})} close={close} />
      ) : (
        <>
          {enabled && (
            <ConnectedActions
              open={(next) => {
                setQueued(false)
                open(next)
              }}
            />
          )}
          {enabled && queued && (
            <p role="status" className="accountHint">
              Daily sync scheduled. Check progress below.
            </p>
          )}
          <Syncs />
        </>
      )}
    </MusicHome>
  )
}

function Session() {
  const { isLoaded, isSignedIn, userId } = useAuth()
  const { isLoading, isAuthenticated } = useConvexAuth()
  if (!isLoaded) return <Pending />
  if (!isSignedIn) {
    return (
      <main className="accountPage">
        <Brand />
        {new URLSearchParams(location.search).has('signup') ? (
          <SignUp routing="hash" signInUrl="/account" forceRedirectUrl="/account" />
        ) : (
          <SignIn routing="hash" signUpUrl="/account?signup=1" forceRedirectUrl="/account" />
        )}
      </main>
    )
  }
  if (!isLoading && isAuthenticated) return <Profile key={userId} />
  return (
    <main className="accountPage">
      <Brand />
      <section className="accountCard">
        <div className="line">
          <h1>Your account</h1>
          <UserButton />
        </div>
        {isLoading ? <Pending /> : <Retry />}
      </section>
    </main>
  )
}

export default function Account() {
  const [client] = useState(() => new ConvexReactClient(import.meta.env.VITE_CONVEX_URL))
  const origin = import.meta.env.VITE_ACCOUNT_ORIGIN
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
  useEffect(() => {
    if (origin && location.origin !== origin) location.replace(origin + '/account')
  }, [origin])
  if (origin && location.origin !== origin) return <p>Opening account…</p>
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      proxyUrl={
        publishableKey.startsWith('pk_live_') && origin?.endsWith('.vercel.app')
          ? origin + '/__clerk'
          : undefined
      }
      afterSignOutUrl="/account"
      appearance={{ variables: { colorPrimary: '#146048', fontFamily: 'Archivo, sans-serif' } }}
    >
      <ConvexProviderWithClerk client={client} useAuth={useAuth}>
        <Session />
      </ConvexProviderWithClerk>
    </ClerkProvider>
  )
}
