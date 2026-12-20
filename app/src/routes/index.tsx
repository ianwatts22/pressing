import { createFileRoute } from '@tanstack/react-router'
import { Front, faq } from '../Front'
import css from '../front.css?url'

const url = 'https://passtheset.vercel.app/'
const title = 'Pass the Set — Compare playlists, find duplicates and share tracklists'
const description =
  'Plan a playlist sync between Spotify and Apple Music. Compare exports, catch duplicates and check album versions. Share playlists and DJ tracklists in one link.'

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
      {
        property: 'og:image:alt',
        content: 'Pass the Set. Your playlists, in sync. After hours playlist preview.',
      },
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
