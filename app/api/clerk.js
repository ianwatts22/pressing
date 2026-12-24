// @ts-check
import { clerkFrontendApiProxy, matchProxyPath } from '@clerk/backend/proxy'

const scriptPath = /^\/__clerk\/npm\/@clerk(?:\/[\w.@-]+)+$/
const publicDirective = /(^|,\s*)public(?=\s*(?:,|$))/i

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
    const cacheControl = response.headers.get('Cache-Control') ?? ''
    const cacheable =
      request.method === 'GET' &&
      scriptPath.test(url.pathname) &&
      response.status < 400 &&
      response.status !== 206 &&
      !response.headers.has('Set-Cookie') &&
      publicDirective.test(cacheControl)
    if (!cacheable) {
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    }
    // Clerk's scripts are public files. Let the browser keep them for as long as Clerk allows, but no
    // shared cache, because the request carried this visitor's cookies to Clerk.
    for (const key of ['CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) response.headers.delete(key)
    response.headers.set('Cache-Control', cacheControl.replace(publicDirective, '$1private'))
    // Read the whole file first, so one cut off on its way from Clerk is never stored as complete.
    try {
      await response.clone().arrayBuffer()
    } catch {
      return new Response(null, { status: 502, headers: { 'Cache-Control': 'private, no-store' } })
    }
    return response
  },
}
