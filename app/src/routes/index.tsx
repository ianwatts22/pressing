import { createFileRoute } from '@tanstack/react-router'
import { Front, faq } from '../Front'
import css from '../front.css?url'

const url = 'https://passtheset.vercel.app/'
const title = 'Pass the Set — Share DJ tracklists and check playlist matches'
const description =
  'Share a DJ set or playlist in one link. Find tracks across Spotify, Apple Music, SoundCloud and YouTube Music. Compare releases with your library before adding songs.'

export const Route = createFileRoute('/')({
  head: () => ({
    meta: [
      { title },
      { name: 'description', content: description },
      { property: 'og:type', content: 'website' },
      { property: 'og:url', content: url },
      { property: 'og:title', content: title },
      { property: 'og:description', content: description },
      { property: 'og:image', content: url + 'social.png' },
      { property: 'og:image:alt', content: 'Pass the Set. Share the set. Keep the right versions.' },
      { name: 'twitter:card', content: 'summary_large_image' },
    ],
    links: [
      { rel: 'canonical', href: url },
      { rel: 'stylesheet', href: css },
    ],
    scripts: [
      {
        type: 'application/ld+json',
        children: JSON.stringify({
          '@context': 'https://schema.org',
          '@graph': [
            { '@type': 'WebSite', url, name: 'Pass the Set' },
            {
              '@type': 'WebApplication',
              name: 'Pass the Set',
              url,
              description,
              applicationCategory: 'MusicApplication',
              operatingSystem: 'Web',
              browserRequirements: 'Requires JavaScript and Web Crypto',
            },
            {
              '@type': 'FAQPage',
              mainEntity: faq.map(([name, text]) => ({
                '@type': 'Question',
                name,
                acceptedAnswer: { '@type': 'Answer', text },
              })),
            },
          ],
        }),
      },
    ],
  }),
  component: () => <Front />,
})
