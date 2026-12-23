import { createRootRoute, HeadContent, Outlet, Scripts, useLocation } from '@tanstack/react-router'
import theme from '../theme.css?url'
import styles from '../style.css?url'
import { useEffect, type ReactNode } from 'react'
import { capture } from '../analytics'
import { Missing } from '../Missing'

function AnalyticsPage() {
  const location = useLocation()
  useEffect(() => {
    if (location.pathname === '/') capture('landing_viewed')
    if (location.pathname === '/looks') capture('brand_preview_viewed')
    if (location.pathname === '/studio') {
      const origin = window.location.hash.startsWith('#listen=')
        ? 'shared'
        : new URLSearchParams(window.location.search).has('new')
          ? 'new'
          : new URLSearchParams(window.location.search).has('demo')
            ? 'demo'
            : 'direct'
      capture('studio_opened', { origin })
    }
  }, [location.pathname])
  return <Outlet />
}

function Shell({ children }: { children: ReactNode }) {
  // 404.html is served at any unknown address, where hydrating the /404 route would mismatch.
  const isStatic = useLocation({ select: ({ pathname }) => pathname.replace(/\/$/, '') === '/404' })
  return (
    <html lang="en">
      <head>
        <HeadContent />
        {/* Not in head(): the router keeps only one meta tag per name. */}
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0d0d0f" />
      </head>
      <body>
        {children}
        {!isStatic && <Scripts />}
      </body>
    </html>
  )
}

export const Route = createRootRoute({
  component: AnalyticsPage,
  notFoundComponent: Missing,
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      { name: 'referrer', content: 'no-referrer' },
    ],
    links: [
      { rel: 'stylesheet', href: styles },
      { rel: 'stylesheet', href: theme },
      {
        rel: 'icon',
        href: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"%3E%3Ccircle cx="16" cy="16" r="16" fill="%23334fe7"/%3E%3Ccircle cx="16" cy="16" r="7" fill="%23ffffff"/%3E%3C/svg%3E',
      },
    ],
  }),
  shellComponent: Shell,
})
