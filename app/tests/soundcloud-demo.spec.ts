import { test, expect } from '@playwright/test'
import { pathToFileURL } from 'node:url'
for (const width of [390, 1200]) {
  test('offline playlist sync at ' + width, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) errors.push(request.url())
    })
    await page.setViewportSize({ width, height: 940 })
    await page.goto(pathToFileURL('dist/soundcloud-demo.html').href)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await expect(page.getByText('3 ready to add')).toBeVisible({ timeout: 3500 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.screenshot({ path: test.info().outputPath('demo.png'), fullPage: true })
    await button('Simulate sync').click()
    await expect(page.getByRole('status')).toContainText('Added 3 to Spotify')
    await button('Check again').click()
    await expect(page.getByRole('status')).toContainText('No new matches')
    await page.getByRole('button', { name: /Use Signals/ }).click()
    await button('Simulate sync').click()
    await expect(page.getByRole('status')).toContainText('Added 1 to Spotify')
    await button('+ Sample track').click()
    await expect(page.getByText('1 ready to add')).toBeVisible()
    await button('Simulate sync').click()
    await expect(page.getByRole('status')).toContainText('8 tracks now')
    await button('Reset demo').click()
    await button('Apple Music').click()
    await button('Reverse sync direction').click()
    await button('Simulate sync').click()
    await expect(page.getByRole('status')).toContainText('Added 1 to SoundCloud')
    await page.getByRole('combobox').selectOption('1')
    await expect(page.getByRole('heading', { name: 'Deep cuts' })).toBeVisible()
    expect(errors).toEqual([])
  })
}
