import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const origin = 'https://passtheset.vercel.app'
const callback = origin + '/auth/spotify/callback'
const remote = process.env.PRESSING_SITE
if (remote)
  assert.equal(
    new URL(remote).origin,
    origin,
    'Spotify reconnect only runs on the canonical production origin',
  )
const options = process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {}
const browser = await chromium.launch(options)
try {
  const page = await browser.newPage()
  const urls = []
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    urls.push(url.href)
    if (url.origin !== origin || url.pathname.startsWith('/__clerk')) return route.abort()
    if (remote) return route.continue()
    const asset = url.pathname === new URL(callback).pathname ? '/account/index.html' : url.pathname
    if (!/^\/(account\/index\.html|assets\/[a-zA-Z0-9_.-]+)$/.test(asset)) return route.abort()
    const contentType = asset.endsWith('.js')
      ? 'application/javascript'
      : asset.endsWith('.html')
        ? 'text/html'
        : asset.endsWith('.css')
          ? 'text/css'
          : 'application/octet-stream'
    return route.fulfill({ body: await readFile('dist/client' + asset), contentType })
  })
  const res = await page.goto(callback + '?error=access_denied&state=mock-state', {
    waitUntil: 'domcontentloaded',
  })
  assert.equal(res?.status(), 200)
  await page.waitForURL(origin + '/account', { timeout: 8000, waitUntil: 'commit' })
  assert.equal(await page.title(), 'Account · Pass the Set')
  assert.ok(!urls.slice(1).some((u) => u.includes('mock-state')))
  assert.equal(await page.evaluate(() => JSON.stringify(sessionStorage).includes('mock-state')), false)
  assert.deepEqual(errors, [])
  if (remote) assert.match(res.headers()['cache-control'], /no-store/)
  console.log('Spotify cancellation returned to account. No OAuth parameters forwarded.')
} finally {
  await browser.close()
}
