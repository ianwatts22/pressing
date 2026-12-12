import { createRootRoute, HeadContent, Scripts } from '@tanstack/react-router'
import styles from '../style.css?url'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Pressing · Playlists & DJ sets' },
      { name: 'referrer', content: 'no-referrer' },
      {
        name: 'description',
        content: 'Share a playlist or DJ set. Find the right album version in your own library.',
      },
      { property: 'og:title', content: 'Pressing · Playlists & DJ sets' },
      {
        property: 'og:description',
        content: 'Open a set, explore each track, and compare it with your own library.',
      },
    ],
    links: [
      { rel: 'stylesheet', href: styles },
      {
        rel: 'icon',
        href: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"%3E%3Ccircle cx="16" cy="16" r="16" fill="%23211f24"/%3E%3Ccircle cx="16" cy="16" r="7" fill="%23ff654f"/%3E%3C/svg%3E',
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
