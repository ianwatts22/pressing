// Plays real rounds at phone size against the live SoundCloud, Deezer and MusicBrainz services.
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

const { chromium, devices } = createRequire(import.meta.url)('playwright')
const site = process.env.SITE ?? 'http://localhost:4360/'
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const browser = await chromium.launch()
const errors = []
async function phone() {
  const page = await (await browser.newContext({ ...devices['iPhone 15'] })).newPage()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', (error) => errors.push(error.message))
  return page
}
const page = await phone()
const shot = (name, on = page) => shots && on.screenshot({ path: `${shots}/${name}.png` })
const button = (name, on = page) => on.getByRole('button', { name })

async function fill(on, name, paste, done) {
  await on.getByLabel('Name').fill(name)
  if (paste) await on.getByLabel('Playlist').fill(paste)
  else {
    await button('No playlist? Use a hits mix', on).tap()
    await on.locator('.sources li').waitFor()
  }
  await shot('add-' + name, on)
  await button(done, on).tap()
}

await page.goto(site)
await shot('start')
await button('How to play').tap()
await shot('how-to-play')
await button('Got it').tap()
await page.locator('dialog').waitFor({ state: 'detached' })
await button(/^Add yourself/).tap()
await fill(page, 'Maya', 'https://soundcloud.com/forss/sets/soulhack?si=abc&utm_source=clipboard', 'Done')
await page.locator('dialog').waitFor({ state: 'detached' })

await button(/^Invite friends/).tap()
await page.getByRole('img', { name: 'QR code' }).waitFor()
await shot('invite')
const room = await page.evaluate(() => JSON.parse(localStorage.needledrop).room)
const friends = [
  ['Theo', ''],
  [
    'Jules',
    'Bee Gees - Stayin’ Alive\nNirvana - Smells Like Teen Spirit\nDaft Punk - One More Time\nToto - Africa',
  ],
]
await Promise.all(
  friends.map(async ([name, paste]) => {
    const friend = await phone()
    await friend.goto(`${site}?join=${room.id}`)
    await fill(friend, name, paste, 'Join the game')
    await friend.getByRole('heading', { name: `You’re in, ${name}` }).waitFor()
    await shot('joined-' + name, friend)
    await friend.close()
  }),
)
for (const [name] of friends) await page.locator('.invite', { hasText: name }).waitFor()
await shot('invite-full')
await button('Everyone’s in').tap()
await shot('players')
await page.getByLabel('5', { exact: true }).check({ force: true })
await button('Start game').tap()

await page.locator('[data-stage=listen]').waitFor()
const late = await phone()
await late.goto(`${site}?join=${room.id}`)
await fill(late, 'Remy', 'Toto - Rosanna', 'Join the game')
await late.getByText('your songs go in the next one').waitFor()
await shot('joined-late', late)
await late.close()

const kinds = new Set()
let wins = 0
let guesses = 0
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
  let paid
  await page
    .locator('.timeline > li > .gap')
    .nth(wrong ? (slot + 1) % (line.length + 1) : slot)
    .tap()
  if (round === 0) await shot('chosen')
  await button('Lock it in').tap()
  await page.locator('[data-stage=whose], [data-stage=steal]').waitFor()
  const active = players[turn % players.length]
  if (await page.locator('[data-stage=whose]').count()) {
    if (!guesses) await shot('whose')
    guesses++
    const owner = players.find((player) => player !== active && card.by.includes(player.id))
    await button(owner?.name ?? 'No guess').tap()
    if (owner && !card.by.includes(active.id)) paid = `${active.name} guessed ${owner.name}. +1 token`
  }
  if (round === 0) await shot('steal')
  if (wrong) {
    // Someone else takes the card by tapping the right gap twice.
    await page.locator('.thieves button').first().tap()
    await page.locator('.timeline > li > .gap').nth(slot).tap()
    await shot('steal-chosen')
    await button('Steal for 1 token').tap()
  } else await button('No one. Show the song').tap()
  const result = await page.locator('.reveal').getAttribute('data-result')
  assert.equal(result, wrong ? 'stolen' : 'right')
  if (paid) await page.getByText(paid).waitFor()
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
await button('Play again').tap()
await page.locator('.seat', { hasText: 'Remy' }).waitFor()
const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
assert.ok(guesses, 'Never asked whose song it was')
assert.ok(!wide, 'The page scrolls sideways')
assert.deepEqual(errors, [])
console.log(`Full game finished: ${wins} right answers, played from ${[...kinds].join(' and ')}`)
await browser.close()
