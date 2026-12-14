import { chromium, expect } from '@playwright/test'
import { createHash } from 'node:crypto'

const browser = await chromium.launch(
  process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {},
)
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const base = 'http://127.0.0.1:4357'
  const scope = 'user-library-read playlist-read-private'
  const track = {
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
    '/v1/me/library/songs': { data: [song('i.album', 'Studio')] },
    '/v1/me/library/playlists/p.set/tracks': { data: [party, party] },
  }
  let challenge
  let exchanges = 0
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const ok = (json) => route.fulfill({ json })
    if (url.origin === base) {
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
    expect(req.method()).toBe('GET')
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
  const callback = await page.goto(base + '/auth/spotify/callback?state=wrong&code=mock')
  expect(callback.headers()['referrer-policy']).toBe('strict-origin')
  await expect(page.getByRole('alert')).toContainText('expired')
  expect(exchanges).toBe(0)
  await page.getByText('Connect Spotify', { exact: true }).click()
  await page.getByText('Check Spotify only', { exact: true }).click()
  await expect(page.locator('#spotify-check')).toContainText('1 readable · 0 skipped · 1 with ISRC')
  await page.getByText('Connect Apple Music', { exact: true }).click()
  await expect(page.locator('#report')).toContainText('Possible compilations · 1')
  expect(consentOrigin).toBe(base + '/')
  await expect(page.locator('#report')).toContainText('Also in your library')
  expect(page.url()).toBe(base + '/')
  expect(exchanges).toBe(1)
  await page.getByRole('button', { name: 'Duplicate groups · 1' }).click()
  await expect(page.locator('article')).toContainText('Repeated ID')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  console.log(
    'Passed simulated consent, invalid state, read-only requests, automatic playlist selection, compilation and duplicate review on mobile.',
  )
} finally {
  await browser.close()
}
