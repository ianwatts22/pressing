import type { AuthConfig } from 'convex/server'
import { env } from './_generated/server'

const domain = env.CLERK_JWT_ISSUER_DOMAIN
export default {
  providers: domain === 'disabled' ? [] : [{ domain, applicationID: 'convex' }],
} satisfies AuthConfig
