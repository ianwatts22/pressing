// Plays real rounds at phone size against the live SoundCloud, Deezer and MusicBrainz services.
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

const { chromium, devices } = createRequire(import.meta.url)('playwright')
const site = process.env.SITE ?? 'http://localhost:4360/'
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const browser = await chromium.launch()
const page = await (await browser.newContext({ ...devices['iPhone 15'] })).newPage()
page.setDefaultTimeout(15_000)
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
const shot = (name) => shots && page.screenshot({ path: `${shots}/${name}.png` })
const button = (name) => page.getByRole('button', { name })

async function addPlayer(name, paste) {
  await button(/^Add /).tap()
  await page.getByLabel('Name').fill(name)
  if (paste) await page.getByLabel('Playlist').fill(paste)
  else {
    await button('No playlist? Use a hits mix').tap()
    await page.locator('.sources li').waitFor()
  }
  if (name === 'Maya') await shot('add-player')
  await button('Done').tap()
  await page.locator('dialog').waitFor({ state: 'detached' })
}

await page.goto(site)
await shot('start')
await addPlayer('Maya', 'https://soundcloud.com/forss/sets/soulhack?si=abc&utm_source=clipboard')
await addPlayer('Theo')
await addPlayer(
  'Jules',
  'Bee Gees - Stayin’ Alive\nNirvana - Smells Like Teen Spirit\nDaft Punk - One More Time\nToto - Africa',
)
await shot('players')
await page.getByLabel('5', { exact: true }).check({ force: true })
await button('Start game').tap()

const kinds = new Set()
let wins = 0
for (let round = 0; round < 40; round++) {
  await page.locator('[data-stage=listen], .over').first().waitFor()
  if (await page.locator('.over').count()) break
  const game = await page.evaluate(() => JSON.parse(localStorage.needledrop).game)
  const { card, players, turn } = game
  const line = players[turn % players.length].line
  if (!kinds.has(card.from)) {
    const label = page.locator('.label')
    if (card.from === 'soundcloud') await page.locator('.soundcloud[data-ready=true]').waitFor()
    await label.tap()
    await page.locator('.record[data-playing=true]').waitFor()
    kinds.add(card.from)
    await shot('playing-' + card.from)
  }
  const right = line.findIndex((song) => song.year >= card.year)
  const slot = right < 0 ? line.length : right
  const wrong = round === 1
  await page
    .locator('.timeline > li > .gap')
    .nth(wrong ? (slot + 1) % (line.length + 1) : slot)
    .tap()
  await button('Lock it in').tap()
  if (round === 0) await shot('steal')
  await button('No one. Show the song').tap()
  const result = await page.locator('.reveal').getAttribute('data-result')
  if (!wrong) assert.equal(result, 'right')
  wins += result === 'right'
  if (round < 3) {
    await page.waitForTimeout(1500)
    await shot('reveal-' + round)
  }
  await button(/^Pass to/).tap()
}
await page.locator('.over').waitFor()
await shot('over')
assert.ok(kinds.has('soundcloud') && kinds.has('deezer'), `Played only ${[...kinds]}`)
const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
assert.ok(!wide, 'The page scrolls sideways')
assert.deepEqual(errors, [])
console.log(`Full game finished: ${wins} right answers, played from ${[...kinds].join(' and ')}`)
await browser.close()
