import { chromium, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const remote = process.env.PRESSING_SITE
const server = createServer(async (req, res) => {
  const route = new URL(req.url, 'http://localhost').pathname.slice(1).replace(/\/$/, '')
  const path = ['looks', 'studio', 'account'].includes(route) ? route + '/index.html' : route || 'index.html'
  if (!/^((?:studio\/|looks\/|account\/)?index.html|assets\/[a-z0-9_.-]+)$/i.test(path))
    return res.writeHead(404).end()
  try {
    const data = await readFile('dist/client/' + path)
    res.writeHead(200, {
      'Content-Type': path.endsWith('.woff2')
        ? 'font/woff2'
        : path.endsWith('.css')
          ? 'text/css'
          : path.endsWith('.js')
            ? 'application/javascript'
            : 'text/html',
    })
    res.end(data)
  } catch {
    res.writeHead(404).end()
  }
})
if (!remote) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
}
const url = remote || 'http://127.0.0.1:' + server.address().port + '/studio'
const errors = []
const screenshot = async (page, name) => {
  if (process.env.SHOTS)
    await page.screenshot({
      path: process.env.SHOTS + '/' + name + '.png',
      fullPage: true,
      animations: 'disabled',
    })
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
let browser
try {
  browser = await chromium.launch(process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {})
  const [owner, fan] = await Promise.all([
    browser.newPage({ viewport: { width: 1320, height: 935 } }),
    browser.newPage({ viewport: { width: 390, height: 844 } }),
  ])
  for (const p of [owner, fan]) {
    p.setDefaultTimeout(12000)
    p.on('pageerror', (err) => {
      errors.push(err.message)
      console.error(err.message.slice(0, 160))
    })
    p.on('dialog', (d) => d.accept())
    p.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text().slice(0, 160))
    })
  }
  const home = new URL('/', url).href
  for (const [page, name] of [
    [owner, 'home'],
    [fan, 'mobile'],
  ]) {
    await page.goto(home)
    await expect(page.locator('h1')).toHaveText(/^(Playlist tools|Your playlists, in sync\.)$/)
    await page.evaluate(() => document.fonts.ready)
    await screenshot(page, name)
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /playlist sync/i)
    await expect(page.getByRole('link', { name: 'Try the demo' })).toHaveAttribute(
      'href',
      '/studio?demo=playlist',
    )
    // Native details can open before the local development bundle hydrates.
    if (new URL(home).hostname === '127.0.0.1') await page.waitForLoadState('networkidle')
    await page.locator('summary').first().click()
    await expect(page.locator('details p').first()).toBeVisible()
  }
  if (process.env.POSTER && !remote) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
    await page.goto(home)
    await page.addStyleTag({
      content: `
      .front .jump, .front .open, .front .ctas, .front .platforms {display:none}
      .front .mast {height:115px; border:0; position:absolute}
      .front .wordmark {font-size:40px}
      .front .pitch {height:630px;padding:30px 0 0}
      .front .intro>p {font-size:22px;margin-bottom:0}
    `,
    })
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: 'public/social.png' })
    await page.close()
  }

  const connected = (await fan.getByRole('link', { name: /Sync playlists/ }).count()) > 0
  if (connected) {
    for (const [label, action, legacy] of [
      [/Sync playlists/, 'sync', 'new'],
      [/Find duplicates/, 'scan', 'duplicates'],
      [/Share a playlist/, 'share', 'share'],
    ]) {
      await fan.goto(home)
      const destination = new URL(await fan.getByRole('link', { name: label }).getAttribute('href'), home)
      assert.equal(destination.pathname + destination.search, '/account?tool=' + action)
      await fan.goto(url + '?' + legacy + '=1')
      await expect(fan).toHaveURL(destination.href)
      await expect(fan.locator('.intent')).toContainText(/sign in/i, { timeout: 15000 })
      await expect(fan.locator('input[type=file]')).toHaveCount(0)
    }
    await fan.goto(url + '?tracklist=1')
    await fan.fill('[name=set]', 'Air - All I Need')
    await expect(fan.locator('input[type=file]')).toHaveCount(0)
    await button(fan, 'Review tracklist').click()
    await expect(fan.locator('.track')).toHaveCount(1)
  } else {
    await fan.getByRole('link', { name: /Find duplicates/ }).click()
    await expect(fan.locator('.dupPage')).toBeVisible()
    await screenshot(fan, 'duplicates')
    await fan.fill('[name=tracks]', 'Air - All I Need\nAir - All I Need')
    await button(fan, 'Check for duplicates').click()
    await expect(fan.getByRole('status')).toContainText('1 keep all')
    await expect(fan.locator('.dupPage article')).toContainText('Keep all')
    await button(fan, 'Matched').click()
    await expect(fan.locator('.dupPage article')).toHaveCount(0)
    await button(fan, 'Keep all').click()
    await expect(fan.locator('.dupPage article')).toHaveCount(1)
    await fan.getByRole('link', { name: 'Playlist tools' }).click()
    await fan.getByRole('link', { name: /Share a tracklist/ }).click()
    await expect(fan.locator('[name=destination]')).toHaveCount(0)
    await fan.fill('[name=set]', 'Air - All I Need')
    await button(fan, 'Review tracklist').click()
    await expect(fan.locator('.track')).toHaveCount(1)
    await fan.goto(home)
    await fan.getByRole('link', { name: /Compare playlists/ }).click()
    await expect(fan.getByRole('dialog', { name: 'Compare playlists' })).toBeVisible()
    await screenshot(fan, 'compare')
    await expect(fan.locator('[name=market]')).toBeHidden()
    await button(fan, 'Paste tracks instead').click()
    const same = 'title,artist,album,isrc,explicit\nAll I Need,Air,Moon Safari,USABC2300001,false'
    const file = { name: 'other.csv', mimeType: 'text/csv', buffer: Buffer.from(same) }
    await fan.fill('[name=set]', same)
    await fan.setInputFiles('[name=destination]', file)
    await button(fan, 'Compare tracks').click()
    await expect(fan.locator('.track')).toHaveCount(1)
    await expect(fan.locator('.track')).toContainText('In list')
    await button(fan, 'Change destination').click()
    await fan.setInputFiles('[name=destination]', file)
    await button(fan, 'Compare tracks').click()
    await expect(fan.locator('dialog')).toHaveCount(0)
    await expect(fan.locator('.track')).toContainText('In list')
  }
  await fan.goto(url + '?demo=playlist')
  await fan.getByRole('button', { name: /Review 2/ }).click()
  await fan.locator('.track').first().click()
  await expect(fan.getByRole('dialog', { name: 'Review match' })).toBeVisible()
  await screenshot(fan, 'detail')
  await button(fan, 'Skip track').click()
  await expect(fan.getByRole('dialog')).toHaveCount(0)
  await expect(fan.locator('.track')).toHaveCount(1)
  await fan.getByRole('button', { name: /All 12/ }).click()
  await screenshot(fan, 'tracks')
  assert(await fan.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await owner.goto(home + 'looks')
  for (const direction of ['SameTape', 'Mixspool']) {
    await owner.locator('.concept').getByRole('link', { name: direction }).click()
    await expect(owner).toHaveURL(home + 'looks?brand=' + direction.toLowerCase())
    await expect(owner.locator('.wordmark')).toHaveText(direction)
    await owner.evaluate(() => document.fonts.ready)
    await screenshot(owner, direction)
  }
  await owner.getByRole('link', { name: 'Try a DJ set' }).click()
  await expect(owner.locator('.track')).toHaveCount(7)
  await owner.goto(url)
  await expect(owner.locator('.track')).toHaveCount(0)
  await owner.getByRole('link', { name: 'Try the demo' }).click()
  await expect(owner.locator('.track')).toHaveCount(12, { timeout: 12000 })
  await screenshot(owner, 'desktop')
  await owner.getByRole('button', { name: /Review 2/ }).click()
  await button(owner, 'Skip track').click()
  await owner.reload()
  await expect(owner.locator('.track .skip')).toHaveCount(1)
  await button(owner, 'Try DJ set demo').click()
  await owner.locator('.track').nth(1).click()
  await expect(owner.locator('aside')).toContainText('Late night drive')
  await screenshot(owner, 'dj')
  if (process.env.READ_ONLY) {
    assert.deepEqual(errors, [])
    console.log('Read-only checks passed')
  } else {
    await button(owner, 'Share').click()
    await owner.locator('dialog button.option').nth(1).click()
    await screenshot(owner, 'share')
    await button(owner, 'Create link').click()
    const copy = owner.getByLabel('Share URL')
    await expect(copy).toBeVisible({ timeout: 15000 })
    const link = await copy.inputValue()
    assert(link.startsWith(new URL(owner.url()).origin + new URL(owner.url()).pathname + '#listen='))
    await button(owner, 'Close').click()
    await fan.goto(link)
    await expect(fan.locator('.track')).toHaveCount(7, { timeout: 16000 })
    await fan.locator('.track').first().click()
    await expect(fan.locator('aside')).toContainText('SoundCloud')
    await button(fan, 'Close').click()
    await button(fan, 'Follow').click()
    await screenshot(fan, 'phone')
    assert(await fan.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await button(fan, 'Match my library').click()
    if (connected) {
      await expect(fan.getByRole('link', { name: 'Sign in to your account' })).toBeVisible({ timeout: 15000 })
      await expect(fan.locator('input[type=file]')).toHaveCount(0)
      await button(fan, 'Close').click()
    } else {
      await fan.setInputFiles('[name=destination]', '../examples/library.csv')
      await button(fan, 'Compare tracks').click()
      await expect(fan.locator('.route')).toContainText('Apple Music')
      await expect(fan.locator('dialog')).toHaveCount(0)
      await expect(fan.locator('.track')).toHaveCount(7)
      await fan.locator('.track').first().click()
      await expect(fan.locator('aside')).toContainText('Moon Safari')
      await button(fan, 'Close').click()
    }
    await button(owner, 'Skip track').click()
    await button(owner, 'Share').click()
    await owner.getByRole('button', { name: /Update a sync link/ }).click()
    await button(owner, 'Publish revision').click()
    await expect(copy).toBeVisible({ timeout: 15000 })
    assert.equal(await copy.inputValue(), link)
    await expect(fan.locator('.track')).toHaveCount(6, { timeout: 12000 })
    await expect(fan.locator('.update')).toContainText('0 added, 1 removed')
    if (!connected) {
      await expect(fan.locator('.route')).toContainText('Apple Music')
      await fan.locator('.track').first().click()
      await expect(fan.locator('aside')).toContainText('Moon Safari')
      await button(fan, 'Close').click()
    }
    await button(owner, 'Close').click()
    await fan.goto(url)
    await fan.getByRole('button', { name: /[Ll]inks/ }).click()
    await fan.getByRole('link', { name: 'Open', exact: true }).click()
    await expect(fan.locator('.route')).toContainText('Sync v2')
    await expect(fan.locator('.track')).toHaveCount(6)
    await owner.getByRole('button', { name: /[Ll]inks/ }).click()
    await button(owner, 'Revoke').click()
    await expect(owner.locator('dialog')).toContainText('Share a playlist or save', { timeout: 5000 })
    await expect(fan.locator('h1')).toHaveText('Link unavailable', { timeout: 12000 })
    await button(owner, 'Close').click()
    if (connected) await owner.goto(url + '?tracklist=1')
    else {
      await button(owner, 'New playlist').click()
      await owner.locator('dialog summary').click()
    }
    await owner.fill('[name=name]', 'Test set')
    await owner.fill('[name=set]', '00:00 Air - All I Need\n04:11 Solange - Losing You')
    await button(owner, connected ? 'Review tracklist' : 'Open playlist').click()
    await expect(owner.locator('.track')).toHaveCount(2)
    await button(owner, 'Share').click()
    await button(owner, 'Create link').click()
    await expect(copy).toBeVisible({ timeout: 15000 })
    await fan.goto(await copy.inputValue())
    await expect(fan.locator('.track')).toHaveCount(2, { timeout: 12000 })
    await expect(fan.locator('.route')).toContainText('Snapshot')
    await button(owner, 'Close').click()
    await owner.getByRole('button', { name: /[Ll]inks/ }).click()
    await button(owner, 'Revoke').click()
    await expect(owner.locator('dialog')).toContainText('Share a playlist or save', { timeout: 5000 })
    await expect(fan.locator('h1')).toHaveText('Link unavailable', { timeout: 12000 })
    assert.deepEqual(errors, [])
    console.log(
      'Verified playlist, DJ set, persistence, private library, follow, live revision, snapshot and revocation with two browser profiles.',
    )
  }
} finally {
  await browser?.close()
  server.close()
}
