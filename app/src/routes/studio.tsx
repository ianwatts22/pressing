import { ClientOnly, createFileRoute } from '@tanstack/react-router'
import { ConvexProvider, ConvexReactClient } from 'convex/react'
import { useState } from 'react'
import { Studio } from '../Studio'
import earlyShare from '../earlyShareEntry?worker&url'

const backend = import.meta.env.VITE_CONVEX_URL
// A shared link connects and asks for its encrypted playlist while the app downloads. Other visits skip this.
const openShare = `if (location.hash.startsWith('#listen=')) {
  document.head.append(
    Object.assign(document.createElement('link'), {
      rel: 'preconnect',
      crossOrigin: 'anonymous',
      href: ${JSON.stringify(backend)},
    }),
  )
  import(${JSON.stringify(earlyShare)}).catch(() => {})
}`

export const Route = createFileRoute('/studio')({
  head: () => ({
    meta: [{ title: 'Playlist studio · Pass the Set' }, { name: 'robots', content: 'noindex, nofollow' }],
    scripts: backend ? [{ type: 'module', async: true, children: openShare }] : [],
  }),
  component: Page,
})
function Page() {
  const [client] = useState(() => new ConvexReactClient(backend))
  return (
    <ConvexProvider client={client}>
      <ClientOnly>
        <Studio />
      </ClientOnly>
    </ConvexProvider>
  )
}
