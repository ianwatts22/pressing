import { createFileRoute } from '@tanstack/react-router'
import { Missing } from '../Missing'

// Prerendered to 404.html, which the static host serves for unknown addresses.
export const Route = createFileRoute('/404')({
  head: () => ({
    meta: [{ title: 'Page not found · Pass the Set' }, { name: 'robots', content: 'noindex' }],
  }),
  component: Missing,
})
