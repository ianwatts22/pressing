// Run after building the private UI. All requests, including OAuth, are fulfilled in memory.
import { chromium, expect } from '@playwright/test'
import { join } from 'node:path'

const dir = process.argv[2] || 'dist/personal'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const base = 'http://127.0.0.1:4357'
  const calls = []
  const unexpected = []
  let limited = true
  let cooldown = false
  let validatedEvents = 0
  let syncs = 0
  const scope = 'user-library-read playlist-read-private'
  const data = {
    '/v1/me/playlists': {
      total: 2,
      offset: 0,
      items: [
        { id: 'dial', name: 'dial' },
        { id: 'night', name: 'Night' },
      ],
    },
    '/v1/me/library/playlists': {
      data: [
        { id: 'p.dial', attributes: { name: 'dial' } },
        { id: 'p.n', attributes: { name: 'Night (transfer)' } },
      ],
    },
    '/v1/playlists/night/items': {
      total: 1,
      offset: 0,
      items: [
        {
          item: {
            id: 'x',
            type: 'track',
            name: 'Dawn',
            artists: [{ name: 'Day' }],
            album: { name: 'Morning' },
            duration_ms: 205000,
            explicit: true,
            external_ids: { isrc: 'USAAA2400001' },
          },
        },
      ],
    },
    '/v1/me/library/playlists/p.n/tracks': {
      data: [
        {
          id: 'i.x',
          type: 'library-songs',
          attributes: {
            name: 'Dawn',
            artistName: 'Day',
            albumName: 'Morning',
            durationInMillis: 205000,
            contentRating: 'explicit',
            playParams: { id: 'i.x', kind: 'song' },
            isrc: 'USAAA2400001',
          },
        },
      ],
    },
  }
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const ok = (json) => route.fulfill({ json })
    if (url.href === 'https://us.i.posthog.com/i/v0/e/' && request.method() === 'POST') {
      const { api_key, ...body } = request.postDataJSON()
      const { event, properties, distinct_id } = body
      expect(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(distinct_id)).toBe(
        true,
      )
      expect(event).toBe('monitoring_ready')
      expect(properties).toMatchObject({ $process_person_profile: false, $geoip_disable: true })
      expect(JSON.stringify(body)).not.toMatch(
        /Night|Dawn|Morning|Bearer|playlistId|callback|127\.0\.0\.1|youtu\.be|Artist - Track/i,
      )
      validatedEvents++
      return ok({ status: 1 })
    }
    if (url.origin === base) {
      if (path === '/video-credits') {
        expect(request.postData()).toBe('abcdefghijk')
        return ok({
          status: 'comment',
          title: 'Test set',
          commentId: 'credited',
          text: '00:00 First - Track A\n01:41 ID - ID\n05:42 Other - Track B',
        })
      }
      if (path === '/daily') {
        const { command } = request.postDataJSON()
        if (command === 'sync') {
          syncs++
          return ok({ result: 'queued' })
        }
        if (command === 'status')
          return ok({
            result: {
              target: 'dial',
              enabled: true,
              checkedAt: Date.now(),
              size: 109,
              outcome: 'verified',
              retryAt: cooldown ? Date.now() + 80000 : 0,
              budgetResetAt: limited ? Date.now() + 100000 : 0,
              coverage: {
                apple: 109,
                spotify: 20,
                matched: 20,
                appleSeconds: 38465,
                spotifySeconds: 6493,
                planned: 0,
                reasons: [],
                at: Date.now(),
              },
            },
          })
      }
      if (path === '/config') return ok({ clientId: 'test', developer: 'mock' })
      if (path === '/' || path === '/auth/spotify/callback')
        return route.fulfill({ path: join(dir, 'index.html') })
      if (path.startsWith('/assets/')) return route.fulfill({ path: join(dir, path) })
    }
    if (url.hostname === 'accounts.spotify.com') {
      const q = url.searchParams
      if (path === '/authorize' && q.get('scope') === scope)
        return route.fulfill({
          contentType: 'text/html',
          body: `<script>location.assign(${JSON.stringify(base + '/auth/spotify/callback?code=fake&state=' + q.get('state'))})</script>`,
        })
      if (path === '/api/token') return ok({ scope, access_token: 'test' })
    }
    if (url.hostname === 'js-cdn.music.apple.com')
      return route.fulfill({
        contentType: 'text/javascript',
        body: "window.MusicKit={configure:async()=>({authorize:async()=>'mock'})};document.dispatchEvent(new Event('musickitloaded'))",
      })
    if (request.method() === 'GET' && data[path]) {
      calls.push(path)
      return ok(data[path])
    }
    unexpected.push(path)
    return route.abort()
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(base + '/?home=1')
  if (process.env.EXPECT_MONITORING === '1') await expect.poll(() => validatedEvents).toBeGreaterThan(0)
  await expect(page.getByText(/20 of 109 recording codes/)).toBeVisible()
  await expect(button('Sync now')).toBeDisabled()
  await expect(page.getByText(/App request limit/)).toBeVisible()
  expect(calls).toEqual([])
  if (process.env.SCREEN_DIR) {
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'home-mobile.png'), fullPage: true })
    await page.setViewportSize({ width: 1200, height: 840 })
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'home-desktop.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
  }
  limited = false
  cooldown = true
  await page.reload()
  await expect(page.getByText(/Earliest retry/)).toBeVisible()
  await expect(button('Sync now')).toBeDisabled()
  await expect(button('Connect Spotify')).toBeDisabled()
  cooldown = false
  await page.reload()
  await button('Sync now').click()
  await expect.poll(() => syncs).toBe(1)
  await button('Connect Spotify').click()
  await expect(button('Connect Apple Music')).toBeEnabled()
  expect(calls).toEqual([])
  await button('Connect Apple Music').click()
  await expect(button('Compare')).toHaveCount(1)
  expect(calls.slice().sort()).toEqual(Object.keys(data).slice(0, 2).sort())
  await button('Compare').click()
  await expect(page.getByText(/1 shared recording/)).toBeVisible()
  expect(calls.slice().sort()).toEqual(Object.keys(data).sort())
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('link', { name: 'Daily sync details' }).click()
  await expect(page.getByRole('heading', { name: 'dial' })).toBeVisible()
  if (process.env.SCREEN_DIR)
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'daily.png'), fullPage: true })
  await page.getByRole('link', { name: 'Your music' }).click()
  await expect(page.getByRole('heading', { name: 'Your music' })).toBeVisible()
  expect(calls).toHaveLength(4)
  expect(unexpected).toEqual([])
  expect(syncs).toBe(1)
  await page.getByRole('link', { name: 'Identify a DJ set' }).click()
  await page.getByText('Paste your own tracklist').click()
  await page.getByLabel('Tracklist', { exact: true }).fill('00:00 Artist - Track\n04:31 ID - ID')
  await page.locator('#setLink').fill('https://youtu.be/abcdefghijk?si=test')
  await page.locator('#setLink').press('Enter')
  await button('Unknown 1').click()
  await expect(page.getByRole('link', { name: '4:31' })).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=abcdefghijk&t=271s',
  )
  await expect(button('Copy ID request')).toBeVisible()
  await expect(page.getByText('Track', { exact: true })).toHaveCount(0)
  expect(unexpected).toEqual([])
  if (process.env.SCREEN_DIR)
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'set.png'), fullPage: true })
  await page.getByLabel('Tracklist', { exact: true }).fill('')
  await button('Find tracks').click()
  await expect(page.getByRole('link', { name: /YouTube comment/ })).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=abcdefghijk&lc=credited',
  )
  await expect(page.locator('ol li')).toHaveCount(3)
  const hints = await page.getByText('Export scan timestamps').getAttribute('href')
  expect(decodeURIComponent(hints)).toContain('0:01:41 ID - ID')
  expect(hints).not.toContain('First')
  if (process.env.SCREEN_DIR)
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'credits.png'), fullPage: true })
  console.log('Private dashboard verified with synthetic playlists')
} finally {
  await browser.close()
}
