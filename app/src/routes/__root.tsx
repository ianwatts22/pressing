import { createRootRoute, HeadContent, Outlet, Scripts, useLocation } from '@tanstack/react-router'
import theme from '../theme.css?url'
import styles from '../style.css?url'
import { useEffect } from 'react'
import { capture } from '../analytics'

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

export const Route = createRootRoute({
  component: AnalyticsPage,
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
  shellComponent: ({ children }) => (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  ),
})
