import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ClerkProvider, SignIn, SignUp, UserButton, useAuth } from '@clerk/react'
import { ConvexProviderWithClerk } from 'convex/react-clerk'
import { ConvexReactClient, useAction, useConvexAuth, useMutation, useQuery } from 'convex/react'

import type { FunctionReturnType } from 'convex/server'
import { api } from '../convex/_generated/api'
import { ArrowRight, ArrowRightLeft } from 'lucide-react'
import { Connections } from './Connections'
import { SyncActivity } from './SyncActivity'
import { Brand, ServiceName } from './parts'
import { accountUrl, requestedTool, type Panel } from './accountLinks'
import { SharePicker } from './SharePicker'
import { MusicHome, MusicTools } from './MusicHome'
import { Cleanup } from './Cleanup'
import { SyncPicker } from './SyncPicker'
import './account.css'

function Retry() {
  return (
    <>
      <p role="alert">We couldn’t open your account.</p>
      <a href={accountUrl(requestedTool(location.search))}>Try again</a>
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
      <a href={accountUrl(requestedTool(location.search))}>Retry connection</a>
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

const attention = new Set(['pending', 'reconnect', 'changed', 'interrupted', 'unconfirmed', 'failed'])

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
      <div className="syncMain">
        <div className="syncTitle">
          <h3>{name}</h3>
          <span>{checking ? 'Checking' : cadence}</span>
        </div>
        <div className="syncRoute">
          <ServiceName name="Apple Music" />
          <Direction size={16} aria-label={twoWay ? 'both ways' : 'to'} />
          <ServiceName name="Spotify" />
        </div>
      </div>
      <div className="syncState">
        <p>
          <span className={!checking && attention.has(state) ? 'needsAttention' : undefined}>
            {checking
              ? states.checking
              : state === 'verified' &&
                  row.history?.[0] &&
                  !row.history[0].addedApple &&
                  !row.history[0].addedSpotify
                ? 'Checked'
                : (states[state] ?? 'Check incomplete')}
          </span>
          {row.coverage && (
            <span className="syncCount">
              {' '}
              · {row.coverage.shared.toLocaleString()} {row.coverage.shared === 1 ? 'match' : 'matches'}
            </span>
          )}
          {!!row.waiting && <span className="syncCount"> · {row.waiting} to check later</span>}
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
      </div>
      {row.pairId && <SyncActivity row={row} checking={checking} />}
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
  if (!rows.length) return null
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
    </>
  )
}

function AccountTools({ open }: { open: (tool: Panel) => void }) {
  const status = useQuery(api.maintenance.status, {})
  const latest = status?.history.find((entry) => entry.kind === 'scan' || entry.kind === 'weekly')
  let cleanup: string | undefined
  if (status?.running) cleanup = 'Checking your Apple Music library…'
  else if (latest?.duplicates !== undefined) {
    cleanup =
      (latest.partial ? 'Partial scan' : 'Last scan') +
      ' · ' +
      latest.duplicates +
      (latest.duplicates === 1 ? ' duplicate group' : ' duplicate groups')
  }
  return <MusicTools open={open} cleanup={cleanup} />
}

function Profile() {
  const enabled = useQuery(api.users.connected)
  const invitation = useQuery(api.invitations.status, enabled === false ? {} : 'skip')
  const directory = useAction(api.pairRunner.directory)
  const preview = useAction(api.pairRunner.preview)
  const confirm = useMutation(api.users.confirm)
  const [panel, open] = useState<Panel | undefined>(() => requestedTool(location.search))
  const [queued, setQueued] = useState(false)
  useEffect(() => {
    function restore() {
      open(requestedTool(location.search))
      setQueued(false)
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])
  function select(next?: Panel) {
    if (next === panel) return
    if (next) setQueued(false)
    history.pushState(history.state, '', accountUrl(next))
    open(next)
    window.scrollTo(0, 0)
  }
  const close = () => select()
  const active = enabled ? panel : undefined
  const ensure = useMutation(api.users.ensure)
  const [status, setStatus] = useState<'pending' | 'ready' | 'failed'>('pending')
  useEffect(() => {
    void ensure({}).then(
      () => setStatus('ready'),
      () => setStatus('failed'),
    )
  }, [ensure])

  return (
    <MusicHome panel={active} go={enabled ? select : undefined} profile={<UserButton />}>
      {status === 'failed' ? (
        <Retry />
      ) : status === 'pending' || enabled === undefined || (!enabled && invitation === undefined) ? (
        <Pending />
      ) : active === 'sync' ? (
        <SyncPicker
          directory={() => directory({})}
          preview={preview}
          confirm={async (ticket) => {
            await confirm({ ticket })
          }}
          close={() => {
            setQueued(true)
            close()
          }}
        />
      ) : active === 'share' ? (
        <SharePicker directory={() => directory({ readOnly: true })} close={close} />
      ) : active === 'scan' ? (
        <Cleanup />
      ) : (
        <>
          {!enabled && invitation && <Connections initial={invitation} />}
          {!enabled && !invitation && (
            <p className="accessNote">
              Music connections are in private beta. While your account is unlinked, you can try the demo or
              share a DJ tracklist.
            </p>
          )}
          {enabled && <AccountTools open={select} />}
          {enabled && queued && (
            <p role="status" className="accountHint">
              Daily sync scheduled. Check progress below.
            </p>
          )}
          <Syncs />
          {enabled && <Connections />}
        </>
      )}
    </MusicHome>
  )
}

function Session() {
  const { isLoaded, isSignedIn, userId } = useAuth()
  const { isLoading, isAuthenticated } = useConvexAuth()
  if (!isLoaded)
    return (
      <main className="accountPage">
        <Brand />
        <Pending />
      </main>
    )
  if (!isSignedIn) {
    const tool = requestedTool(location.search)
    const destination = accountUrl(tool)
    const signup = new URLSearchParams(location.search).has('signup')
    const intent =
      tool &&
      {
        sync: 'sync playlists',
        scan: 'find duplicates',
        share: 'share a playlist',
      }[tool]
    return (
      <main className="accountPage">
        <Brand />
        <h1 className="intent">
          {signup ? 'Sign up' : 'Sign in'}
          {intent && ' to ' + intent}
        </h1>
        {signup ? (
          <SignUp routing="hash" signInUrl={destination} forceRedirectUrl={destination} />
        ) : (
          <SignIn routing="hash" signUpUrl={accountUrl(tool, true)} forceRedirectUrl={destination} />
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
  return (
    <AccountProviders>
      <Session />
    </AccountProviders>
  )
}

export function AccountProviders({ children }: { children: ReactNode }) {
  const [client] = useState(() => new ConvexReactClient(import.meta.env.VITE_CONVEX_URL))
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      queueMicrotask(() => {
        if (!mounted.current) void client.close()
      })
    }
  }, [client])
  const origin = import.meta.env.VITE_ACCOUNT_ORIGIN
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
  useEffect(() => {
    if (origin && location.origin !== origin)
      location.replace(
        accountUrl(requestedTool(location.search), new URLSearchParams(location.search).has('signup')),
      )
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
      appearance={{
        variables: {
          colorPrimary: 'var(--primary)',
          colorPrimaryForeground: 'var(--on-primary)',
          colorBackground: 'var(--surface)',
          colorForeground: 'var(--ink)',
          colorNeutral: 'var(--ink)',
          colorMutedForeground: 'var(--gray)',
          colorMuted: 'var(--soft)',
          colorBorder: 'var(--line)',
          colorInput: 'var(--paper)',
          colorInputForeground: 'var(--ink)',
          fontFamily: '"Hanken Grotesk", sans-serif',
          fontSize: '16px',
        },
      }}
    >
      <ConvexProviderWithClerk client={client} useAuth={useAuth}>
        {children}
      </ConvexProviderWithClerk>
    </ClerkProvider>
  )
}
