import { createFileRoute } from '@tanstack/react-router'
import { Front } from '../Front'
import css from '../front.css?url'

export const Route = createFileRoute('/looks')({
  head: () => ({
    meta: [
      { title: 'Three visual directions · Pass the Set' },
      { name: 'robots', content: 'noindex, nofollow' },
    ],
    links: [{ rel: 'stylesheet', href: css }],
  }),
  component: () => <Front preview />,
})
