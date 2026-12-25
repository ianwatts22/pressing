import { ClientOnly, createFileRoute } from '@tanstack/react-router'
import { ConvexProvider, ConvexReactClient } from 'convex/react'
import { useState } from 'react'
import { Brand } from '../parts'
import { Studio } from '../Studio'

export const Route = createFileRoute('/studio')({
  head: () => ({
    meta: [{ title: 'Playlist studio · Pass the Set' }, { name: 'robots', content: 'noindex, nofollow' }],
  }),
  component: Page,
})
// Prerendered, so the page isn't blank while the app downloads. Laid out like a demo or shared playlist.
function Opening() {
  return (
    <>
      <header className="studioBar">
        <div className="wrap">
          <Brand />
        </div>
      </header>
      <main className="wrap studioPage">
        <div className="empty" role="status">
          Opening…
        </div>
      </main>
    </>
  )
}
function Page() {
  const [client] = useState(() => new ConvexReactClient(import.meta.env.VITE_CONVEX_URL))
  return (
    <ConvexProvider client={client}>
      <ClientOnly fallback={<Opening />}>
        <Studio />
      </ClientOnly>
    </ConvexProvider>
  )
}
