import { useEffect, useState } from 'react'
import { ClerkProvider, SignIn, SignUp, UserButton, useAuth, useUser } from '@clerk/react'
import { ConvexProviderWithClerk } from 'convex/react-clerk'
import { ConvexReactClient, useConvexAuth, useMutation } from 'convex/react'
import { ArrowUpRight } from 'lucide-react'
import { api } from '../convex/_generated/api'
import { Brand } from './parts'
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

function Profile() {
  const { user } = useUser()
  const ensure = useMutation(api.users.ensure)
  const [status, setStatus] = useState<'pending' | 'ready' | 'failed'>('pending')
  useEffect(() => {
    void ensure({}).then(
      () => setStatus('ready'),
      () => setStatus('failed'),
    )
  }, [ensure])

  if (status === 'failed') return <Retry />
  if (status === 'pending') return <Pending />
  return (
    <>
      <p>{user?.primaryEmailAddress?.emailAddress ?? user?.fullName}</p>
      <a href="/studio">
        Open studio <ArrowUpRight size={18} />
      </a>
    </>
  )
}

function Session() {
  const { isLoaded, isSignedIn, userId } = useAuth()
  const { isLoading, isAuthenticated } = useConvexAuth()
  if (!isLoaded) return <Pending />
  if (!isSignedIn) {
    return new URLSearchParams(location.search).has('signup') ? (
      <SignUp routing="hash" signInUrl="/account" forceRedirectUrl="/account" />
    ) : (
      <SignIn routing="hash" signUpUrl="/account?signup=1" forceRedirectUrl="/account" />
    )
  }
  return (
    <section className="accountCard">
      <div className="line">
        <h1>Your account</h1>
        <UserButton />
      </div>
      {isLoading ? <Pending /> : isAuthenticated ? <Profile key={userId} /> : <Retry />}
    </section>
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
    <main className="accountPage">
      <Brand />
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
    </main>
  )
}
