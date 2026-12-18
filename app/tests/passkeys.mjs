import { chromium } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'

assert.match(readFileSync('.env.local', 'utf8'), /^VITE_CONVEX_URL=http:\/\/127\.0\.0\.1:\d+$/m)
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(9000)
  await page.route('**/*', (route) => {
    const host = new URL(route.request().url()).hostname
    return ['localhost', '127.0.0.1'].includes(host) ? route.continue() : route.abort()
  })
  // Chromium's virtual device would instantly accept autofill after sign-out.
  await page.addInitScript(() => {
    PublicKeyCredential.isConditionalMediationAvailable = async () => false
  })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const device = () =>
    cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    })
  const primary = await device()
  const username = page.getByLabel('Username')
  const login = async (name, count = 1) => {
    await username.fill(name)
    await page.getByRole('button', { name: 'Continue with passkey' }).click()
    await page.getByText(name, { exact: true }).waitFor()
    await page.getByText(count === 1 ? '1 passkey registered' : '2 passkeys registered').waitFor()
  }
  const logout = async () => {
    await page.getByRole('button', { name: 'Sign out' }).click()
    await username.waitFor()
  }
  try {
    await page.goto('http://localhost:4349/account')
    await username.waitFor()
    assert.equal(await page.evaluate(() => document.body.scrollWidth), 390)
    const user = 'tester' + randomUUID().slice(0, 8)
    await login(user)
    await page.reload()
    await page.getByText(user, { exact: true }).waitFor()
    await logout()
    await login('other' + randomUUID().slice(0, 8))
    assert.equal(await page.getByText(user, { exact: true }).count(), 0)
    await logout()
    await login(user)
    // Approve with the original key, then enroll a different device.
    cdp.once('WebAuthn.credentialAsserted', async () => {
      await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: primary.authenticatorId })
      await device()
    })
    await page.getByRole('button', { name: 'Add a passkey' }).click()
    await page.getByText('2 passkeys registered').waitFor()
    await logout()
    await login(user, 2)
    console.log('Backup enrollment and login passed')
    await logout()
    console.log('Passkey registration, reload, account isolation, sign-out and returning sign-in passed.')
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(0, 250))
    throw error
  }
} finally {
  await browser.close()
}
