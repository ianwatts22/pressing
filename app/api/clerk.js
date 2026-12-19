// @ts-check
import { clerkFrontendApiProxy, matchProxyPath } from '@clerk/backend/proxy'

export default {
  /** @param {Request} request */
  async fetch(request) {
    const url = new URL(request.url)
    const publishableKey = process.env.VITE_CLERK_PUBLISHABLE_KEY
    const secretKey = process.env.CLERK_SECRET_KEY
    if (
      url.origin !== process.env.VITE_ACCOUNT_ORIGIN ||
      !matchProxyPath(request) ||
      !publishableKey?.startsWith('pk_live_') ||
      !secretKey?.startsWith('sk_live_')
    ) {
      return new Response(null, { status: 404 })
    }

    const headers = new Headers(request.headers)
    for (const key of [...headers.keys()]) {
      if (key.startsWith('x-vercel-')) headers.delete(key)
    }
    headers.set('x-forwarded-host', url.host)
    headers.set('x-forwarded-proto', 'https')
    const response = await clerkFrontendApiProxy(new Request(request, { headers }), {
      secretKey,
      publishableKey,
    })
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  },
}
