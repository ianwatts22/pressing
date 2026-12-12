const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { pathToFileURL } = require('node:url')
const { resolve } = require('node:path')
const assert = require('node:assert/strict')
;(async () => {
  const browser = await chromium.launch()
  try {
    for (const width of [1300, 390]) {
      const p = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 940 } })
      const errors = []
      p.on('pageerror', (e) => errors.push(e.message))
      p.on('dialog', (d) => d.accept())
      await p.goto(pathToFileURL(resolve('Pressing.html')).href)
      await p.screenshot({ path: 'preview-' + width + '.png', fullPage: true })
      assert.equal(await p.locator('.track').count(), 12)
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await p.click('[data-filter=review]')
      assert.equal(await p.locator('.track').count(), 2)
      await p.click('[data-choice=skip]')
      await p.click('[data-choice="0"]')
      await p.reload()
      assert.equal(await p.locator('.track .review').count(), 0)
      const download = p.waitForEvent('download')
      await p.click('#export')
      const plan = JSON.parse(require('node:fs').readFileSync(await (await download).path(), 'utf8'))
      assert.equal(plan.append.length, 10)
      assert(!plan.append.includes('party'))
      await p.click('#import')
      await p.fill('[name=set]', '01:22 Air - All I Need')
      await p.setInputFiles('[name=destination]', 'examples/destination.json')
      await p.click('form .primary')
      await p.waitForFunction(
        () => !document.querySelector('dialog').open || document.getElementById('error').textContent,
        null,
        { timeout: 3000 },
      )
      assert.equal(await p.innerText('#error'), '')
      assert.equal(await p.locator('.track').count(), 1)
      assert.match(await p.innerText('#detail'), /Moon Safari/)
      await p.click('#import')
      await p.selectOption('[name=from]', { label: 'DJ set' })
      await p.setInputFiles('[name=source]', 'examples/set.txt')
      await p.setInputFiles('[name=destination]', 'examples/library.csv')
      await p.click('form .primary')
      await p.waitForSelector('dialog', { state: 'hidden', timeout: 3000 })
      for (const i of [0, 2, 1]) {
        await p.click('[data-index="' + i + '"]')
        await p.click('[data-choice="0"]')
      }
      assert.match(await p.innerText('#detail'), /After dark/)
      assert.deepEqual(errors, [])
      console.log(width, 'passed')
      await p.close()
    }
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
