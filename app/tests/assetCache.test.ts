import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import missing from '../api/missing-asset.js'
import config from '../vercel.json'

const forAssets = <T extends { source: string }>(rules: T[]) =>
  rules.filter((rule) => rule.source === '/assets/(.*)')

it('keeps hashed files for a year and leaves every page to be checked again', () => {
  const caching = config.headers.filter((rule) => rule.headers.some(({ key }) => key === 'Cache-Control'))
  expect(caching.map((rule) => rule.source)).toEqual(['/auth/spotify/callback', '/assets/(.*)'])
  expect(forAssets(config.headers)[0]!.headers).toEqual([
    { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
  ])
  // Files copied from public keep their names, so one here would be stuck for a year.
  expect(existsSync('public/assets')).toBe(false)
})

it('never lets a browser keep a missing file', () => {
  expect(forAssets(config.rewrites)).toEqual([{ source: '/assets/(.*)', destination: '/api/missing-asset' }])
  const response = missing.fetch()
  expect(response.status).toBe(404)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
})
