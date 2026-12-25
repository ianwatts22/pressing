import { ClientOnly, createFileRoute, notFound } from '@tanstack/react-router'
import { lazy, Suspense } from 'react'
import { Brand } from '../parts'

const Account = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ? lazy(() => import('../Account')) : null

// Prerendered, and laid out like the first account view that replaces it.
const opening = (
  <main className="accountPage">
    <Brand />
    <p role="status">Opening account…</p>
  </main>
)

export const Route = createFileRoute('/account')({
  beforeLoad: () => {
    if (!Account) throw notFound()
  },
  head: () => ({ meta: [{ title: 'Account · Pass the Set' }, { name: 'robots', content: 'noindex' }] }),
  component: () => (
    <ClientOnly fallback={opening}>
      <Suspense fallback={opening}>{Account && <Account />}</Suspense>
    </ClientOnly>
  ),
})
