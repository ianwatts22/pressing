import { setupConvexAuth } from '@convex-dev/auth/server'
import { setupUsernamePasskey } from '@convex-dev/auth/methods/username-passkey/server'
import { components, internal } from './_generated/api'
import { env } from './_generated/server'

const auth = setupConvexAuth({ component: components.auth })
export const { signOut, refreshSession, isAuthenticated } = auth
export const {
  startSignInWithUsernamePasskey,
  startAutofillSignInWithUsernamePasskey,
  finishSignUpWithUsernamePasskey,
  finishSignInWithUsernamePasskey,
  listPasskeys,
  startAddPasskey,
  verifyAddPasskey,
  finishAddPasskey,
} = setupUsernamePasskey(auth, {
  component: components.authPasskey,
  usernameComponent: components.authUsername,
  rpId: env.PASSKEY_RP_ID ?? 'localhost',
  origin: env.PASSKEY_ORIGIN ?? 'http://localhost:4349',
}).attachUserCallbacks({ createUser: internal.users.createUser })
