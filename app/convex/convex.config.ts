import { defineApp } from 'convex/server'
import { v } from 'convex/values'
import auth from '@convex-dev/auth/convex.config.js'
import authPasskey from '@convex-dev/auth/components/passkey/convex.config.js'
import authUsername from '@convex-dev/auth/components/username/convex.config.js'
import rateLimiter from '@convex-dev/rate-limiter/convex.config.js'

const app = defineApp({
  env: {
    PASSKEY_ORIGIN: v.optional(v.string()),
    PASSKEY_RP_ID: v.optional(v.string()),
  },
})
app.use(rateLimiter)
app.use(auth)
app.use(authPasskey)
app.use(authUsername)
export default app
