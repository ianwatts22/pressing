import { ClientOnly, createFileRoute } from '@tanstack/react-router'
import { ConvexProvider, ConvexReactClient } from 'convex/react'
import { useState } from 'react'
import { Studio } from '../Studio'

export const Route = createFileRoute('/')({ component: Page })
function Page() {
  const [client] = useState(() => new ConvexReactClient(import.meta.env.VITE_CONVEX_URL))
  return (
    <ConvexProvider client={client}>
      <ClientOnly>
        <Studio />
      </ClientOnly>
    </ConvexProvider>
  )
}
