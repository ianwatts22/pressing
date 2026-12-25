// @ts-check
import { clerkFrontendApiProxy, matchProxyPath } from '@clerk/backend/proxy'

const scriptPath = /^\/__clerk\/npm\/@clerk(?:\/[\w.@-]+)+$/
const publicDirective = /(^|,\s*)public(?=\s*(?:,|$))/i

// Cloudflare adds its bot cookie for Clerk's own domain to every reply. A browser ignores a cookie whose
// Domain doesn't cover the page's host, so only the others matter here.
/** @param {Response} response @param {string} host */
function setsCookie(response, host) {
  return response.headers.getSetCookie().some((cookie) => {
    const domain = /;\s*domain=\.?([^;\s]+)/i.exec(cookie)?.[1]?.toLowerCase()
    return !domain || host === domain || host.endsWith('.' + domain)
  })
}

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
      !setsCookie(response, url.hostname) &&
      publicDirective.test(cacheControl)
    if (!cacheable) {
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    }
    // Clerk's scripts are public files. Let the browser keep them for as long as Clerk allows, but no
    // shared cache, because the request carried this visitor's cookies to Clerk.
    for (const key of ['Set-Cookie', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) response.headers.delete(key)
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
