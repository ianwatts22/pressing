import { ClientOnly, createFileRoute, notFound } from '@tanstack/react-router'
import { lazy, Suspense } from 'react'

const Account = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ? lazy(() => import('../Account')) : null

export const Route = createFileRoute('/account')({
  beforeLoad: () => {
    if (!Account) throw notFound()
  },
  head: () => ({ meta: [{ title: 'Account · Pass the Set' }, { name: 'robots', content: 'noindex' }] }),
  component: () => (
    <ClientOnly>
      <Suspense fallback={<p>Opening account…</p>}>{Account && <Account />}</Suspense>
    </ClientOnly>
  ),
})
