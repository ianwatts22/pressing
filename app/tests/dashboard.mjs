// Run after building the private UI. All requests, including OAuth, are fulfilled in memory.
import { chromium, expect } from '@playwright/test'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'

const dir = process.argv[2] || 'dist/personal'
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const base = 'http://127.0.0.1:4357'
  const calls = []
  const unexpected = []
  let limited = true
  let cooldown = false
  let sharedPause = false
  let pending = false
  let validatedEvents = 0
  let syncs = 0
  let scheduleGate
  let verifyRefresh = false
  let pairLoads = 0
  const videoId = 'abcdefghij2'
  const revision = 'a'.repeat(64)
  const expiresAt = Date.now() + 3600000
  const checks = [{ start: 101, end: 342, reason: 'conflict', exclude: [118, 140] }]
  const manualUrl = 'https://example.org/set/echo?mix=1&rev=3#f'
  let expiryLoads = 0
  const sourceUrl = 'https://setlist.id/tracklist/youtube/' + videoId
  const otherUrl = 'https://dancefloor.fm/en/set/' + videoId
  const reports = []
  const states = ['candidate', 'conflict', 'supported', 'reported', 'unresolved', 'corroborated']
  const scope = 'user-library-read playlist-read-private'
  const data = {
    '/v1/me/playlists': {
      total: 2,
      offset: 0,
      items: [
        { id: 'dial', name: 'dial' },
        { id: 'night', name: 'Night', items: { total: 1 } },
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
  // Two cross-checks should expose a renamed pair from this tab, with no third read.
  const spotifyDirectory = data['/v1/me/playlists']
  spotifyDirectory.total++
  spotifyDirectory.items.push({ id: 'renamed', name: 'Sunrise' })
  data['/v1/me/library/playlists'].data.push({ id: 'p.other', attributes: { name: 'Moon' } })
  const original = data['/v1/me/library/playlists/p.n/tracks'].data[0]
  data['/v1/me/library/playlists/p.other/tracks'] = {
    data: [{ ...original, attributes: { ...original.attributes, isrc: 'USAAA2400100' } }],
  }
  const codes = ['USAAA2400001', 'USAAA2400002', 'USAAA2400003']
  data['/v1/me/library/playlists/p.n/tracks'].data = codes.map((isrc, i) => ({
    ...original,
    id: 'i.track' + i,
    attributes: { ...original.attributes, isrc },
  }))
  const spotifyTrack = data['/v1/playlists/night/items'].items[0].item
  data['/v1/playlists/renamed/items'] = {
    total: 3,
    offset: 0,
    items: codes.map((isrc, i) => ({ item: { ...spotifyTrack, id: 'track' + i, external_ids: { isrc } } })),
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
    if (url.hostname === 'ryser.id' && path === '/api/public/tracklist') {
      const link = url.searchParams.get('url')
      if (link === 'https://www.youtube.com/watch?v=abcdefghij5') return ok({ found: false })
      expect(link).toBe('https://www.youtube.com/watch?v=abcdefghij4')
      return ok({
        found: true,
        run_id: '64a2e138-4520-43f4-91e7-198b5c216ee9',
        tracks: [{ start: 0, artist: 'Rider', title: 'Early' }],
      })
    }
    if (url.origin === base) {
      if (path === '/set-report') {
        reports.push({
          body: request.postData(),
          method: request.method(),
          type: request.headers()['content-type'],
          mode: request.headers()['x-audit'],
        })
        return ok({ ok: reports.length > 1 })
      }
      if (path === '/video-credits') {
        const id = request.postData()
        if (id === 'abcdefghij4' || id === 'abcdefghij5' || id === 'abcdefghij6') {
          const timed = id === 'abcdefghij6'
          if (timed) expiryLoads++
          return ok({
            status: timed ? 'description' : 'empty',
            title: 'References',
            ...(timed ? { text: '00:00 Name - Early' } : {}),
            evidence: {
              videoId: id,
              revision,
              checks,
              cached: false,
              discovery: 'available',
              expiresAt: timed && expiryLoads === 1 ? Date.now() - 5000 : expiresAt,
              links: [{ url: manualUrl, title: 'Publisher' }],
              verdicts: [{ start: 0, state: 'supported' }],
            },
          })
        }
        if (request.postData() === 'abcdefghij3')
          return ok({
            status: 'discovery',
            title: 'Unlinked set',
            text: '00:00 Name - Song',
            evidence: {
              videoId: 'abcdefghij3',
              revision,
              checks: [],
              cached: false,
              discovery: 'unavailable',
              links: [
                { url: 'http://example.invalid/', title: 'Omitted source' },
                { url: otherUrl, title: 'Separate source' },
              ],
              verdicts: [],
            },
          })
        if (request.postData() === videoId)
          return ok({
            status: 'discovery',
            title: 'Night radio',
            text: '00:00 First - Track A\n01:41 Other - Track B\n05:42 Day - Track C\n09:00 Place - Track D\n11:00 ID - ID\n13:00 Third - Closing',
            evidence: {
              videoId,
              revision,
              checks,
              expiresAt,
              cached: true,
              discovery: 'available',
              links: [
                { url: sourceUrl, title: 'Tracklist <em>one</em>' },
                { url: otherUrl, title: 'Second source' },
                { url: 'http://example.invalid/', title: 'Omitted source' },
                { url: 'data:text/plain,hello', title: 'Omitted source' },
                { url: 'https://user@example.invalid', title: 'Omitted source' },
              ],
              verdicts: [0, 101, 342, 540, 660, 780].map((start, i) => ({
                start,
                state: i === 1 && reports.length === 2 ? 'reported' : states[i],
                ...(i === 4 ? { audioLead: 'Moonlight – Night <i>mix</i>' } : {}),
                ...(i === 1
                  ? {
                      suggestion: 'Alternate title',
                      url: otherUrl,
                      audioLead: 'Alternate title',
                      audioCheck: 'alternate',
                    }
                  : {}),
                ...(i === 5 ? { audioCheck: 'miss' } : {}),
                ...(i === 2 ? { suggestion: 'No source', url: 'https://else.example/' } : {}),
              })),
            },
          })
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
        if (command === 'pairs') {
          if (!verifyRefresh) return ok({ result: [] })
          pairLoads++
          if (pairLoads === 2) return route.fulfill({ status: 503 })
          return ok({
            result: [
              {
                id: 'linked',
                apple: 'p.other',
                spotify: 'reserved',
                phase: pairLoads === 1 ? 'checking' : 'verified',
                cadence: 'daily',
              },
            ],
          })
        }
        if (command === 'status' && scheduleGate) await scheduleGate.promise
        if (command === 'sync') {
          syncs++
          return ok({ result: 'queued' })
        }
        const at = Date.now()
        if (command === 'status')
          return ok({
            result: {
              target: 'dial',
              enabled: true,
              checkedAt: Date.now(),
              size: 109,
              pending,
              spotifyPauseUntil: sharedPause ? at + 80003 : 0,
              recentRuns: sharedPause
                ? [
                    {
                      requests: [],
                      incidents: [
                        {
                          provider: 'Spotify',
                          endpoint: 'search',
                          status: 429,
                          reason: 'quota',
                          at,
                          delayMs: 80000,
                          retryAfterMs: 80000,
                          retry: false,
                        },
                      ],
                    },
                  ]
                : [],
              recoveryAt: cooldown ? Date.now() + 140000 : undefined,
              outcome: cooldown ? 'cooldown' : 'verified',
              retryAt: cooldown || sharedPause ? at + 80000 : 0,
              budgetResetAt: limited ? Date.now() + 100000 : 0,
              coverage: {
                apple: 109,
                spotify: 20,
                matched: 20,
                appleSeconds: 38465,
                spotifySeconds: 6493,
                planned: cooldown ? 45 : 0,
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
  await expect(page.getByText(/20 of 109 recordings matched/)).toBeVisible()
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
  sharedPause = true
  await page.reload()
  await expect(page.getByText(/Earliest retry/)).toBeVisible()
  await expect(button('Sync now')).toBeDisabled()
  await expect(button('Connect Spotify')).toBeDisabled()
  await page.getByRole('link', { name: 'Daily sync details' }).click()
  await expect(page.getByText(/Spotify · search · HTTP 429/)).toBeVisible()
  await expect(page.getByText(/Shared Spotify pause/)).toBeVisible()
  await page.getByRole('link', { name: 'Your music' }).click()
  sharedPause = false
  cooldown = true
  await page.reload()
  await expect(page.getByText(/Retry scheduled for/)).toBeVisible()
  await expect(button('Sync now')).toBeDisabled()
  await expect(button('Connect Spotify')).toBeDisabled()
  await expect(page.locator('.coverageGaps')).toHaveText('89 unmatched · 45 queued · 44 for review')
  if (process.env.SCREEN_DIR)
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'recovery.png'), fullPage: true })
  cooldown = false
  pending = true
  await page.reload()
  await expect(page.getByText(/Spotify did not confirm/)).toBeVisible()
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await expect(button('Sync now')).toHaveCount(0)
  pending = false
  await page.reload()
  await button('Sync now').click()
  await expect.poll(() => syncs).toBe(1)
  await button('Connect Spotify').click()
  await expect(button('Connect Apple Music')).toBeEnabled()
  expect(calls).toEqual([])
  await button('Connect Apple Music').click()
  await expect(button('Compare')).toHaveCount(1)
  expect(calls.slice().sort()).toEqual(Object.keys(data).slice(0, 2).sort())
  await expect(page.getByText('Possible transfer copy')).toBeVisible()
  await expect(page.getByText('1 track', { exact: true })).toBeVisible()
  await page.getByText('Choose two playlists', { exact: true }).click()
  await page.getByLabel('Apple Music playlist', { exact: true }).selectOption('p.n')
  await page.getByLabel('Spotify playlist', { exact: true }).selectOption('night')
  await expect(button('Check pair')).toBeEnabled()
  expect(calls).toHaveLength(2)
  await button('Compare').click()
  await expect(page.getByText(/1 shared recording/)).toBeVisible()
  await expect(page.getByText('2 unmatched on Apple · 0 on Spotify')).toBeVisible()
  await page.getByText('Choose two playlists', { exact: true }).click()
  await expect(button('Compared')).toBeDisabled()
  await page.getByLabel('Apple Music playlist', { exact: true }).selectOption('p.other')
  await page.getByLabel('Spotify playlist', { exact: true }).selectOption('renamed')
  await button('Check pair').click()
  await expect(page.getByText('3 shared recordings', { exact: true })).toBeVisible()
  expect(calls).toHaveLength(6)
  if (process.env.SCREEN_DIR) {
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'checked-pair.png'), fullPage: true })
    await page.setViewportSize({ width: 1200, height: 840 })
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'checked-pair-desktop.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
  }
  await button('Review').click()
  await expect(page.getByText('All recordings overlap')).toBeVisible()
  await button('Clear checks').click()
  await expect(button('Compare')).toHaveCount(1)
  expect(calls.slice().sort()).toEqual(Object.keys(data).sort())
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('link', { name: 'Daily sync details' }).click()
  await expect(page.getByRole('heading', { name: 'dial' })).toBeVisible()
  if (process.env.SCREEN_DIR)
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'daily.png'), fullPage: true })
  await page.getByRole('link', { name: 'Your music' }).click()
  await expect(page.getByRole('heading', { name: 'Your music' })).toBeVisible()
  expect(calls).toHaveLength(6)
  expect(unexpected).toEqual([])
  expect(syncs).toBe(1)
  // Search combines directories locally. Multiple picks create separate comparisons.
  data['/v1/me/library/playlists'].data.push({ id: 'p.sunrise', attributes: { name: 'Sunrise' } })
  const playlistId = '1234567890abcdefghijkl'
  spotifyDirectory.total++
  spotifyDirectory.items.push({ id: playlistId, name: 'Rain' })
  data['/v1/playlists/' + playlistId + '/items'] = data['/v1/playlists/night/items']
  data['/v1/me/library/playlists'].data.push({
    id: 'p.rain',
    attributes: { name: 'Rain', playParams: { globalId: 'pl.u-rain' } },
  })
  data['/v1/me/library/playlists/p.rain/tracks'] = data['/v1/me/library/playlists/p.other/tracks']
  scheduleGate = Promise.withResolvers()
  verifyRefresh = true
  await button('Connect Spotify').click()
  await button('Connect Apple Music').click()
  await expect(page.getByText('Checking existing syncs…')).toBeVisible()
  await expect(page.getByRole('searchbox')).toHaveCount(0)
  scheduleGate.resolve()
  const search = page.getByRole('searchbox')
  await search.fill('Moon')
  await expect(page.getByText(/No available playlist/)).toBeVisible()
  await search.fill('https://music.apple.com/us/playlist/rain/pl.u-rain?ls=1')
  await search.press('Enter')
  await expect(page.getByText('1 selected · 1 pair to check')).toBeVisible()
  await search.fill('https://open.spotify.com/playlist/' + playlistId + '?si=test')
  await search.press('Enter')
  await expect(page.getByText('2 selected · 1 pair to check')).toBeVisible()
  await search.fill('Night')
  const options = page.getByRole('group', { name: 'Connected playlists' })
  await expect(options.getByRole('button')).toHaveCount(2)
  await options.getByRole('button', { name: /Spotify/ }).click()
  await button('Done').click()
  await expect(page.getByText('3 selected · 2 pairs to check')).toBeVisible()
  expect(calls).toHaveLength(8)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (process.env.SCREEN_DIR)
    await page
      .locator('section.suggestions')
      .filter({ has: search })
      .screenshot({ path: join(process.env.SCREEN_DIR, 'selection.png') })
  await button('Compare 2 pairs').click()
  await expect(button('Preview merge')).toHaveCount(2)
  expect(calls).toHaveLength(12)
  await button('Clear checks').click()
  await button('Clear selection').click()
  await search.fill('Night (transfer)')
  await search.press('Enter')
  await search.fill('Sunrise')
  await options.getByRole('button', { name: /Spotify/ }).click()
  await button('Done').click()
  await expect(button('Compare 2 pairs')).toBeVisible()
  await button('Find matches by tracks').click()
  await expect(page.getByText('3 shared recordings', { exact: true })).toBeVisible()
  await button('Review').click()
  await expect(page.getByText('All recordings overlap')).toBeVisible()
  await expect(button('Try again')).toBeVisible({ timeout: 15000 })
  await expect(button('Preview merge')).toBeDisabled()
  await button('Try again').click()
  await expect(button('Preview merge')).toBeEnabled()
  await expect(page.getByText('All recordings overlap')).toBeVisible()
  verifyRefresh = false
  expect(calls).toHaveLength(14)
  expect(syncs).toBe(1)
  expect(unexpected).toEqual([])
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
  await expect(page.locator('.setEvidence')).toHaveCount(0)
  await page.locator('#setLink').fill('https://youtu.be/' + videoId)
  await button('Find tracks').click()
  await expect(page.getByRole('link', { name: /External tracklist · Unverified/ })).toHaveAttribute(
    'href',
    sourceUrl,
  )
  await expect(page.locator('ol li .cueVerdict')).toHaveText([
    'Possible match',
    'Sources disagree',
    'Audio supports match',
    'Mismatch reported',
    'Unresolved',
    'Tracklists agree',
  ])
  await expect(page.getByText('Audio lead · Moonlight – Night <i>mix</i>')).toBeVisible()
  await expect(page.getByText('No audio match', { exact: true })).toBeVisible()
  await expect(page.getByText('Audio supports the alternate credit · Alternate title')).toBeVisible()
  await expect(page.locator('ol li i')).toHaveCount(0)
  const lead = page.getByRole('link', { name: 'Alternate title' })
  await expect(lead).toHaveAttribute('href', otherUrl)
  await expect(lead).toHaveAttribute('rel', 'noreferrer')
  await expect(page.getByText('No source', { exact: true })).toHaveCount(0)
  await page.getByText('2 sources · Cached').click()
  await expect(page.locator('.setEvidence details a')).toHaveCount(2)
  await expect(page.locator('.setEvidence em')).toHaveCount(0)
  await expect(page.locator('.setEvidence details a').first()).toContainText('Tracklist <em>one</em>')
  await expect(page.locator('.setEvidence details a').first()).toHaveAttribute('rel', 'noreferrer')
  await expect(page.getByText(/Plan expires/)).toBeVisible()
  const downloaded = page.waitForEvent('download')
  await page.locator('.scanPlan').click()
  const plan = await downloaded
  expect(plan.suggestedFilename()).toBe('scan-' + videoId + '.json')
  expect(JSON.parse(await readFile(await plan.path(), 'utf8'))).toEqual({
    videoId,
    revision,
    checks,
    expiresAt,
  })
  expect(reports).toEqual([])
  const cue = page.locator('ol li').nth(1)
  if (process.env.SCREEN_DIR)
    await page.screenshot({ path: join(process.env.SCREEN_DIR, 'verification.png'), fullPage: true })
  await cue.getByText('Report mismatch').click()
  await expect(cue.getByRole('alert')).toContainText('Couldn’t save')
  await cue.getByText('Report mismatch').click()
  await expect(cue).toContainText('Mismatch reported')
  await expect(cue.getByText('Report mismatch')).toHaveCount(0)
  await expect(page.locator('.scanPlan')).toHaveCount(0)
  await button('Refresh checks').click()
  await expect(page.locator('.scanPlan')).toBeVisible()
  await expect(cue).toContainText('Mismatch reported')
  expect(reports).toEqual(
    Array(2).fill({
      body: JSON.stringify({ videoId, revision, start: 101 }),
      method: 'POST',
      type: 'text/plain',
      mode: 'local',
    }),
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.locator('#setLink').fill('https://youtu.be/abcdefghij3')
  await button('Find tracks').click()
  await expect(page.getByText('Source search unavailable')).toBeVisible()
  await expect(page.getByText('External tracklist · Unverified')).toBeVisible()
  await expect(page.getByRole('link', { name: /External tracklist/ })).toHaveCount(0)
  await expect(page.locator('.scanPlan')).toHaveCount(0)
  await expect(page.locator('.cueVerdict')).toHaveCount(0)
  for (const id of ['abcdefghij4', 'abcdefghij5']) {
    await page.locator('#setLink').fill('https://youtu.be/' + id)
    await button('Find tracks').click()
    await page.getByText('Review 1 source manually').click()
    const publisher = page.getByRole('link', { name: /Publisher/ })
    await expect(publisher).toHaveAttribute('href', manualUrl)
    await expect(publisher).toHaveAttribute('rel', 'noreferrer')
    await expect(page.locator('ol li')).toHaveCount(id === 'abcdefghij4' ? 1 : 0)
    await expect(page.locator('.cueVerdict, .scanPlan, .reportMismatch')).toHaveCount(0)
  }
  await page.clock.install({ time: new Date(expiresAt - 60000) })
  await page.locator('#setLink').fill('https://youtu.be/abcdefghij6')
  await button('Find tracks').click()
  await expect(page.getByText(/Checks expired/)).toBeVisible()
  await expect(page.locator('.scanPlan, .reportMismatch')).toHaveCount(0)
  await button('Refresh checks').click()
  await expect(page.locator('.scanPlan')).toBeVisible()
  await page.clock.fastForward(61000)
  await expect(button('Refresh checks')).toBeVisible()
  await expect(page.locator('.scanPlan, .reportMismatch')).toHaveCount(0)
  expect(expiryLoads).toBe(2)
  await page.locator('#setLink').fill('')
  await expect(page.locator('.setEvidence')).toHaveCount(0)
  expect(unexpected).toEqual([])
  console.log('Private dashboard verified with synthetic playlists')
} finally {
  await browser.close()
}
