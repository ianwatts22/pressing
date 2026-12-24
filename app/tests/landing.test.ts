import { execFile } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import vm from 'node:vm'
import * as icons from 'lucide-react'
import { Children, Fragment, isValidElement, type ReactNode } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The built home page ships without React. A component that needs it looks fine in development
// and does nothing in production, so call every component by hand: hooks throw outside a render.
const elements = (node: ReactNode): string[] =>
  Children.toArray(node).flatMap((child) => {
    if (!isValidElement<Record<string, unknown>>(child)) return []
    const { type, props } = child
    const name = typeof type === 'string' ? type : (type as { name?: string }).name || 'component'
    for (const [prop, value] of Object.entries(props))
      if (typeof value === 'function' || prop === 'ref') throw Error(`<${name}> needs React for ${prop}`)
    if (typeof type === 'string') return [type, ...elements(props.children as ReactNode)]
    if (type === Fragment) return elements(props.children as ReactNode)
    if (Object.values(icons).includes(type as never)) return ['svg']
    if (typeof type === 'function' && !type.prototype?.isReactComponent)
      return elements((type as (props: object) => ReactNode)(props))
    throw Error(`<${name}> can't be checked. Keep the home page to plain function components.`)
  })

describe('the home page component', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })
  for (const [name, key] of [
    ['with accounts', 'pk_test_example'],
    ['without accounts', ''],
  ])
    it(`has no hooks or event handlers ${name}`, async () => {
      vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', key)
      const { Route } = await import('../src/routes/index')
      const tags = elements((Route.options.component as () => ReactNode)())
      expect(tags.filter((tag) => tag === 'details').length).toBeGreaterThan(2)
      expect(tags.filter((tag) => tag === 'a').length).toBeGreaterThan(5)
      // Neither does anything without a handler.
      expect(tags).not.toContain('button')
      expect(tags).not.toContain('input')
    })
})

describe('the built home page', () => {
  const out = 'dist/landing-test'
  const read = (path: string) => readFile(join(out, 'client', path), 'utf8')
  beforeAll(async () => {
    await promisify(execFile)(
      process.execPath,
      ['node_modules/vite/bin/vite.js', 'build', '--config', 'tests/landing.vite.ts'],
      {
        env: {
          ...process.env,
          NODE_ENV: 'production',
          VITE_CLERK_PUBLISHABLE_KEY: '',
          VITE_CONVEX_URL: 'https://example.convex.cloud',
          VITE_POSTHOG_KEY: 'phc_test',
          VITE_POSTHOG_HOST: 'https://posthog.test',
        },
      },
    )
  }, 120_000)
  afterAll(() => rm(out, { recursive: true, force: true }))

  const scripts = (html: string) => [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((tag) => tag[1]!)

  it('loads one small script and no app bundle', async () => {
    const html = await read('index.html')
    expect(html).not.toContain('rel="modulepreload"')
    const [script, ...others] = scripts(html)
    expect(others).toEqual([])
    const code = await read(script!)
    expect(code.length).toBeLessThan(5000)
    expect(code).not.toMatch(/\bimport\b[^.]/)
  })

  it('carries its content, styles and search data in the HTML', async () => {
    const html = await read('index.html')
    expect(html).toContain('<h1>')
    expect(html).toContain('<details><summary>')
    expect(html).toContain('href="/studio?demo=playlist"')
    expect(html).toContain('application/ld+json')
    const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((tag) => tag[1]!)
    expect(styles.length).toBeGreaterThan(0)
    for (const style of styles) expect((await read(style)).length).toBeGreaterThan(0)
  })

  it('reports one anonymous landing view', async () => {
    const [script] = scripts(await read('index.html'))
    const fetch = vi.fn().mockResolvedValue({ ok: true })
    const page = { fetch, crypto, URL, AbortSignal, sessionStorage: { getItem: () => null, setItem() {} } }
    vm.runInNewContext(await read(script!), { ...page, window: page })
    expect(fetch).toHaveBeenCalledOnce()
    const [url, options] = fetch.mock.calls[0]!
    expect(url).toBe('https://posthog.test/i/v0/e/')
    expect(JSON.parse(options.body)).toMatchObject({ api_key: 'phc_test', event: 'landing_viewed' })
    expect(JSON.parse(options.body).properties).toEqual({
      $process_person_profile: false,
      $geoip_disable: true,
      app: 'pass-the-set',
    })
  })

  it('leaves the other pages with the app and the 404 page without any', async () => {
    expect(scripts(await read('studio/index.html')).length).toBeGreaterThan(0)
    const missing = await read('404.html')
    expect(scripts(missing)).toEqual([])
    expect(missing).not.toContain('rel="modulepreload"')
  })
})
