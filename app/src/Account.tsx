import { useState, useEffect } from 'react'
import { Fingerprint, KeyRound, LogOut } from 'lucide-react'
import { ConvexAuthProvider, useAuthActions } from '@convex-dev/auth/react'
import {
  useSignInWithUsernamePasskey,
  useAddPasskey,
  type UsernamePasskeyAutofillError,
  type SignInWithUsernamePasskeyResult,
  type AddPasskeyResult,
} from '@convex-dev/auth/methods/username-passkey/react'
import { ConvexReactClient, Authenticated, Unauthenticated, AuthLoading, useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import { Brand } from './parts'
import './account.css'

type Failure =
  | Extract<SignInWithUsernamePasskeyResult, { status: 'error' }>['userError']
  | UsernamePasskeyAutofillError
  | Extract<AddPasskeyResult, { success: false }>['userError']

function message(reason: Failure) {
  switch (reason.error) {
    case 'ALREADY_PENDING':
      return ''
    case 'USERNAME_TOO_SHORT':
      return 'Use at least ' + reason.minimumLength + ' characters.'
    case 'USERNAME_TOO_LONG':
      return 'Use at most ' + reason.maximumLength + ' characters.'
    case 'USERNAME_HAS_SURROUNDING_WHITESPACE':
      return 'Remove spaces around your username.'
    case 'USERNAME_HAS_INVALID_CHARACTERS':
      return 'Try a username with letters and numbers.'
    case 'USERNAME_TAKEN':
      return 'That username was just taken. Choose another.'
    case 'CHALLENGE_EXPIRED':
      return 'The request expired. Try again.'
    case 'UNKNOWN_CREDENTIAL':
      return 'Choose a passkey registered to this account.'
    case 'PROTOCOL_ERROR':
      return 'We couldn’t verify this passkey. Check the site address and try again.'
    case 'PASSKEY_ALREADY_REGISTERED':
      return 'This passkey is already registered.'
    case 'CEREMONY_ABORTED':
      return 'Passkey request cancelled. Try again when you’re ready.'
    case 'WEBAUTHN_UNSUPPORTED':
      return 'Open this page in a browser with passkey support.'
    case 'TOO_MANY_PASSKEYS':
      return 'This account has reached its passkey limit.'
    case 'NOT_LOGGED_IN':
      return 'Sign in again to add a passkey.'
    case 'OTHER_ERROR':
      return 'Passkeys are unavailable right now. Please try again later.'
    default:
      reason satisfies never
      return 'Try your passkey again.'
  }
}

function Login() {
  const { signIn, pending, autofill } = useSignInWithUsernamePasskey(api.auth)
  const [username, setUsername] = useState('')
  const [error, setError] = useState('')
  const { lastError } = autofill
  useEffect(() => {
    if (lastError) setError(message(lastError))
  }, [lastError])
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault()
        setError('')
        const result = await signIn({ username: username.trim() })
        if (result.status !== 'complete') setError(message(result.userError))
      }}
    >
      <h1>Sign in</h1>
      <p>New here? Choose a username to create your account with a passkey.</p>
      <label>
        Username
        <input
          autoComplete="username webauthn"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          required
          disabled={pending}
          onChange={(event) => setUsername(event.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button disabled={pending || !username.trim()}>
        <Fingerprint aria-hidden />
        {pending ? 'Waiting for your device…' : 'Continue with passkey'}
      </button>
      <small>Keep your passkey safe. There’s no email reset.</small>
    </form>
  )
}

function Profile() {
  const name = useQuery(api.users.current)
  const keys = useQuery(api.auth.listPasskeys, {})
  const { signOut } = useAuthActions()
  const { addPasskey, pending } = useAddPasskey(api.auth)
  const [error, setError] = useState('')
  return (
    <section>
      <h1>Your account</h1>
      {name && (
        <p>
          Signed in as <b>{name}</b>
        </p>
      )}
      {keys?.success && (
        <p role="status">
          {keys.passkeys.length} {keys.passkeys.length === 1 ? 'passkey' : 'passkeys'} registered
        </p>
      )}
      <p>Add a backup on another device or security key in case you lose access.</p>
      {error && <p role="alert">{error}</p>}
      <button
        disabled={pending}
        onClick={async () => {
          setError('')
          const result = await addPasskey()
          if (!result.success) setError(message(result.userError))
        }}
      >
        <KeyRound aria-hidden />
        Add a passkey
      </button>
      <button
        className="leave"
        disabled={pending}
        onClick={async () => {
          try {
            await signOut()
          } catch {
            setError('Couldn’t sign out. Check your connection and retry.')
          }
        }}
      >
        <LogOut aria-hidden />
        Sign out
      </button>
    </section>
  )
}

export default function Account() {
  const [client] = useState(() => new ConvexReactClient(import.meta.env.VITE_CONVEX_URL))
  return (
    <main className="accountPage">
      <Brand />
      <ConvexAuthProvider
        client={client}
        api={{
          refreshSession: api.auth.refreshSession,
          signOut: api.auth.signOut,
          isAuthenticated: api.auth.isAuthenticated,
        }}
      >
        <AuthLoading>
          <p role="status">Checking your account…</p>
        </AuthLoading>
        <Unauthenticated>
          <Login />
        </Unauthenticated>
        <Authenticated>
          <Profile />
        </Authenticated>
      </ConvexAuthProvider>
    </main>
  )
}
