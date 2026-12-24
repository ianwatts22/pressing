import {
  Asset,
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
  useLocation,
  useTags,
} from '@tanstack/react-router'
import theme from '../theme.css?url'
import styles from '../style.css?url'
import { useEffect, type ReactNode } from 'react'
import { capture } from '../analytics'
import { Missing } from '../Missing'
// Bundled on its own as a worker entry so it can load as a plain script without the app.
import landing from '../landing?worker&url'

function AnalyticsPage() {
  const location = useLocation()
  useEffect(() => {
    // The built home page doesn't run this. It loads ../landing instead.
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

// The home page is plain links and native details, so its build ships without the app bundle.
// 404.html is served at any unknown address, where hydrating the /404 route would mismatch.
const staticPages = ['', '/404']

function StaticHead() {
  return useTags()
    .filter((tag) => tag.attrs?.rel !== 'modulepreload')
    .map((tag) => <Asset key={JSON.stringify(tag)} {...tag} />)
}

function Shell({ children }: { children: ReactNode }) {
  const page = useLocation({ select: ({ pathname }) => pathname.replace(/\/$/, '') })
  // The dev server keeps its scripts for hot reload.
  const isStatic = import.meta.env.PROD && staticPages.includes(page)
  return (
    <html lang="en">
      <head>
        {isStatic ? <StaticHead /> : <HeadContent />}
        {/* Not in head(): the router keeps only one meta tag per name. */}
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#e8f0f5" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0605" />
      </head>
      <body>
        {children}
        {!isStatic && <Scripts />}
        {isStatic && page === '' && <script type="module" src={landing} />}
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
        href: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"%3E%3Ccircle cx="16" cy="16" r="16" fill="%23f0671f"/%3E%3Ccircle cx="16" cy="16" r="7" fill="%23fff3e2"/%3E%3C/svg%3E',
      },
    ],
  }),
  shellComponent: Shell,
})
