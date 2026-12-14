import { execFileSync } from 'node:child_process'
import { chromium } from '@playwright/test'
import { baseline, holdout } from './album-pairs.mjs'
if (!process.argv.includes('--populate')) throw Error('Pass --populate to populate public examples in Convex')
const extra = process.argv.includes('--holdout')
const browser = await chromium.launch({ channel: 'chrome' })
let rows
try {
  const p = await browser.newPage()
  await p.goto('http://127.0.0.1:4357/', { waitUntil: 'domcontentloaded' })
  rows = await p.evaluate(
    async ({ pairs, count }) => {
      const { developer } = await (
        await fetch('/config', {
          method: 'POST',
          headers: { 'X-Audit': 'local' },
        })
      ).json()
      const codes = new Set()
      for (const [album] of pairs) {
        const res = await fetch('https://api.music.apple.com/v1/catalog/us/albums/' + album, {
          headers: { Authorization: 'Bearer ' + developer },
        })
        if (!res.ok) throw Error('Catalog HTTP ' + res.status)
        const tracks = (await res.json()).data[0].relationships.tracks.data
        for (const song of tracks.filter((t) => t.type === 'songs' && t.attributes?.isrc).slice(0, count))
          codes.add(song.attributes.isrc)
      }
      return [...codes]
    },
    { pairs: extra ? holdout : baseline, count: extra ? 1 : 3 },
  )
} finally {
  await browser.close()
}
const counts = {}
for (const code of rows) {
  if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code)) throw Error('Expected public ISRC')
  for (let attempt = 1; ; attempt++) {
    const state = JSON.parse(
      execFileSync(
        'pnpm',
        ['exec', 'convex', 'run', '--prod', 'catalog:refresh', JSON.stringify({ isrc: code })],
        { encoding: 'utf8', timeout: 90000 },
      ),
    )
    counts[state.status] = (counts[state.status] || 0) + 1
    console.log(JSON.stringify(counts))
    if (['cached', 'updated', 'not_found', 'ambiguous'].includes(state.status)) break
    const delay = state.retryAt - Date.now()
    if (state.status !== 'retry' || attempt >= 3 || !Number.isFinite(delay) || delay > 30000)
      throw Error(`Catalog population incomplete at ${code} (${state.status}). Rerun to resume.`)
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, delay) + 100))
  }
}
