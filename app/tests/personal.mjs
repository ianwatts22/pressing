import { chromium, expect } from '@playwright/test'
import { createHash } from 'node:crypto'

const browser = await chromium.launch(
  process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {},
)
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const base = 'http://127.0.0.1:4357'
  let writes = 0
  let scope = 'user-library-read playlist-read-private'
  const track = {
    duration_ms: 205000,
    id: 'test',
    type: 'track',
    name: 'Home',
    artists: [{ name: 'Citrine' }],
    explicit: true,
    album: { name: 'Studio' },
    external_ids: { isrc: 'USAAA2400001' },
  }
  const song = (id, albumName) => ({
    id,
    type: 'library-songs',
    attributes: {
      name: 'Home',
      artistName: 'Citrine',
      durationInMillis: 205000,
      playParams: { id, kind: 'song' },
      contentRating: 'explicit',
      albumName,
      isrc: 'USAAA2400001',
    },
  })
  const party = song('i.party', 'Party Hits')
  const pages = {
    '/v1/me/playlists': { total: 0, offset: 0, items: [] },
    '/v1/me/tracks': { total: 1, offset: 0, items: [{ track }] },
    '/v1/me/library/playlists': { data: [{ id: 'p.set', attributes: { name: 'liked (transfer)' } }] },
    '/v1/me/library/songs': { data: [song('i.album', 'Studio'), party] },
    '/v1/me/library/playlists/p.set/tracks': { data: [party, party] },
  }
  let preference = null
  let lookups = 0
  pages['/v1/catalog/us/search'] = { results: {} }
  pages['/v1/me/storefront'] = { data: [{ id: 'us' }] }
  pages['/v1/catalog/us/songs'] = {
    data: ['Overnight Hits', 'Studio'].map((name, i) => ({
      ...song(String(i + 1), name),
      type: 'songs',
      relationships: {
        albums: {
          data: [{ attributes: { artistName: i ? 'Citrine' : 'Various Artists', isCompilation: !i } }],
        },
      },
    })),
  }
  const held = new Set()
  let pause = false
  let release
  const barrier = new Promise((resolve) => {
    release = resolve
  })
  let challenge
  let exchanges = 0
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const ok = (json) => route.fulfill({ json })
    if (url.hostname === 'us.i.posthog.com') {
      const { properties } = req.postDataJSON()
      expect(JSON.stringify(properties)).not.toMatch(
        /Night|Citrine|Studio|Bearer|playlistId|callback|127\.0\.0\.1/,
      )
      return ok({ status: 1 })
    }
    if (url.origin === base) {
      if (url.pathname === '/preference') {
        const body = req.postDataJSON()
        expect(body.key).toMatch(/^[a-f0-9]{64}$/)
        if ('choice' in body) {
          expect(Object.keys(body).sort()).toEqual(['choice', 'expected', 'key'])
          expect(body.expected).toBe(preference)
          preference = body.choice
          return ok({ result: true })
        }
        return ok({ result: preference })
      }
      if (url.pathname === '/config') return ok({ clientId: 'test', developer: 'mock' })
      return route.continue()
    }
    if (url.hostname === 'accounts.spotify.com') {
      if (url.pathname === '/authorize') {
        const q = url.searchParams
        expect(q.get('scope')).toBe(scope)
        expect(q.get('code_challenge_method')).toBe('S256')
        challenge = q.get('code_challenge')
        return route.fulfill({
          status: 302,
          headers: { location: q.get('redirect_uri') + '?code=fake&state=' + q.get('state') },
        })
      }
      expect(url.pathname).toBe('/api/token')
      const verifier = new URLSearchParams(req.postData()).get('code_verifier')
      expect(createHash('sha256').update(verifier).digest('base64url')).toBe(challenge)
      exchanges++
      return ok({ scope, access_token: 'test' })
    }
    if (url.hostname === 'js-cdn.music.apple.com')
      return route.fulfill({
        contentType: 'text/javascript',
        body: `window.MusicKit={configure:async()=>({authorize:async()=>{
          const popup=window.open('https://authorize.music.apple.com/','music-consent')
          return new Promise(resolve=>window.addEventListener('message',event=>{
            if(event.source===popup && event.origin==='https://authorize.music.apple.com') {
              popup.close()
              resolve('mock')
            }
          }))
        }})}; document.dispatchEvent(new Event('musickitloaded'))`,
      })
    if (url.hostname === 'api.spotify.com' && req.method() === 'POST') {
      expect(scope).toBe('playlist-read-private playlist-modify-private')
      writes++
      if (url.pathname === '/v1/me/playlists') {
        expect(req.postDataJSON()).toEqual({ name: 'Night', public: false, collaborative: false })
        pages['/v1/me/playlists'] = {
          offset: 0,
          total: 1,
          next: null,
          items: [{ name: 'Night', id: 'night', owner: { id: 'me' }, public: false, collaborative: false }],
        }
        pages['/v1/playlists/night/items'] = { items: [], offset: 0, total: 0, next: null }
        return ok({ id: 'night' })
      }
      expect(url.pathname).toBe('/v1/playlists/night/items')
      expect(req.postDataJSON()).toEqual({ uris: ['spotify:track:test'] })
      pages['/v1/playlists/night/items'] = { items: [{ item: track }], offset: 0, total: 1, next: null }
      return ok({ snapshot_id: 'snapshot' })
    }
    expect(req.method()).toBe('GET')
    if (url.pathname === '/v1/catalog/us/songs') lookups++
    if (pause && pages[url.pathname] && !url.pathname.endsWith('/playlists')) {
      held.add(url.pathname)
      await barrier
    }
    return pages[url.pathname] ? ok(pages[url.pathname]) : route.abort()
  })
  let consentOrigin
  await page.context().route('https://authorize.music.apple.com/**', async (route) => {
    consentOrigin = route.request().headers().referer
    await route.fulfill({
      contentType: 'text/html',
      body: '<script>if(document.referrer)opener.postMessage("approved",new URL(document.referrer).origin)</script>',
    })
  })
  const callback = await page.goto(base + '/auth/spotify/callback?state=wrong&code=mock&releases=1')
  expect(callback.headers()['referrer-policy']).toBe('strict-origin')
  await expect(page.getByRole('alert')).toContainText('expired')
  expect(exchanges).toBe(0)
  await page.getByText('Connect Spotify', { exact: true }).click()
  await page.getByText('Check Spotify only', { exact: true }).click()
  await expect(page.locator('#spotify-check')).toContainText('1 readable · 0 skipped · 1 with ISRC')
  pause = true
  await page.getByText('Connect Apple Music', { exact: true }).click()
  await expect.poll(() => held.size).toBe(3)
  await expect(page.getByRole('progressbar')).toHaveCount(3)
  await expect(page.getByText('Apple playlist · liked (transfer)', { exact: true })).toBeVisible()
  await expect(page.getByText('Apple Music · All saved songs', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  release()
  pause = false
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await expect(page.locator('#report')).toHaveCount(0)
  await page.getByText('Run audit', { exact: true }).click()
  await expect(page.locator('#report')).toContainText('Possible compilations · 1')
  expect(consentOrigin).toBe(base + '/')
  await expect(page.locator('#report')).toContainText('Also in your library')
  expect(page.url()).toBe(base + '/')
  expect(exchanges).toBe(1)
  expect(lookups).toBe(0)
  await page.getByText('Find releases', { exact: true }).click()
  await expect(page.locator('.edition').first()).toContainText('Studio')
  await expect(page.getByText('Remember release', { exact: true })).toHaveCount(1)
  await page.getByText('Remember release', { exact: true }).click()
  await expect(page.locator('.edition').first()).toContainText('Remembered')
  expect(preference).toMatch(/^[a-f0-9]{64}$/)
  await page.getByText('Close releases', { exact: true }).click()
  await page.getByText('Find releases', { exact: true }).click()
  await expect(page.locator('.edition').first()).toContainText('Remembered')
  expect(lookups).toBe(1)
  await page.getByText('Forget choice', { exact: true }).click()
  await expect(page.getByText('Remember release', { exact: true })).toBeEnabled()
  expect(preference).toBeNull()
  const save = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save review sample' }).click()
  const download = await save
  const sample = JSON.parse(await (await import('node:fs/promises')).readFile(await download.path(), 'utf8'))
  expect(sample.decisions[0].review).toBeNull()
  expect(sample.decisions[0].alternative.id).toBe('i.album')
  await page.locator('#report summary').click()
  await expect(page.locator('#report details')).toContainText('Would replace entries 1, 2')
  await page.getByRole('button', { name: 'Check all Apple playlists' }).click()
  await expect(page.locator('#report details')).toContainText('accessible playlists checked')
  await page.getByRole('button', { name: /Duplicate groups ·/ }).click()
  await expect(page.locator('article').filter({ hasText: 'Repeated ID' })).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(writes).toBe(0)
  scope = 'playlist-read-private playlist-modify-private'
  pages['/v1/me'] = { id: 'me' }
  pages['/v1/me/playlists'] = { items: [], offset: 0, total: 0, next: null }
  pages['/v1/me/library/playlists'] = { data: [{ id: 'p.night', attributes: { name: 'Night' } }] }
  pages['/v1/me/library/playlists/p.night/tracks'] = { data: [song('i.one', 'Studio')] }
  pages['/v1/search'] = {
    tracks: {
      items: [{ ...track, album: { name: 'Studio (Deluxe)', album_type: 'album', artists: track.artists } }],
    },
  }
  await page.goto(base + '/?sync=1')
  await page.locator('input').fill('Night')
  await page.getByText('Connect Spotify for sync').click()
  await page.getByText('Connect Apple Music', { exact: true }).click()
  await page.getByText('Preview playlist').click()
  await expect(page.getByText('Preview ready. No changes made.')).toBeVisible()
  expect(writes).toBe(0)
  await page.getByRole('button', { name: /Create private playlist with 1/ }).click()
  await expect(page.getByText(/Verified 1 additions/)).toBeVisible()
  expect(writes).toBe(2)
  await page.getByText('Enable automatic additions').click()
  await page.getByText('Pause automatic additions').click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  console.log(
    'Passed simulated consent, invalid state, read-only requests, parallel reads, cancellation, local export, compilation and playlist cleanup preview on mobile.',
  )
} finally {
  await browser.close()
}
