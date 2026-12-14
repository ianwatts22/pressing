import { build } from 'vite'
import { chromium } from '@playwright/test'
const modules = await build({
  configFile: false,
  logLevel: 'silent',
  build: { write: false, lib: { entry: 'live-verify', formats: ['iife'], name: 'ReleaseVerification' } },
  plugins: [
    {
      name: 'entry',
      resolveId(id) {
        if (id.endsWith('live-verify')) return '/live-verify.ts'
      },
      load(id) {
        if (id === '/live-verify.ts')
          return `
export {rankReleases} from '${process.cwd()}/engine/releases.ts'
export {parseTracks} from '${process.cwd()}/engine/import.ts'`
      },
    },
  ],
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage()
  await p.goto('http://127.0.0.1:4357/', { waitUntil: 'domcontentloaded' })
  await p.addScriptTag({ content: modules[0].output[0].code })
  console.log(
    await p.evaluate(async () => {
      const { developer } = await (
        await fetch('/config', { method: 'POST', headers: { 'X-Audit': 'local' } })
      ).json()
      const { parseTracks, rankReleases } = ReleaseVerification
      const get = async (path) => {
        const r = await fetch('https://api.music.apple.com/v1/catalog/us/' + path, {
          headers: { Authorization: 'Bearer ' + developer },
        })
        if (!r.ok) throw Error(String(r.status))
        return r.json()
      }

      const pairs = [
        [1239976329, 1628387909],
        [1499378108, 1505683705],
        [1537476578, 1553944254],
        [1498988850, 1534816297],
        [1494022962, 1501337739],
        [1571168930, 1574004234],
        [1440890146, 1440887225],
        [1274150514, 1313364174],
        [1471263898, 1471264092],
        [1750307020, 1795512297],
      ]
      const result = { tested: 0, top: 0, eligible: 0, incorrect: 0, unrated: 0, unpaired: 0, byAlbum: [] }
      async function album(id) {
        const [a] = (await get('albums/' + id)).data
        return a.relationships.tracks.data
          .filter((t) => t.type === 'songs')
          .map((t) => {
            const [track] = parseTracks(JSON.stringify([t]))
            return {
              ...track,
              albumArtist: a.attributes.artistName,
              isSingle: a.attributes.isSingle,
              compilation: a.attributes.isCompilation || false,
            }
          })
      }
      for (const [std, dx] of pairs) {
        const [s, d] = await Promise.all([album(std), album(dx)])
        const norm = (t) => t.title.toLowerCase().replace(/[^a-z0-9]/g, '')
        let n = 0,
          ok = 0,
          auto = 0
        for (const base of s) {
          const matches = d.filter((t) => norm(t) === norm(base) && Math.abs(t.seconds - base.seconds) < 3)
          if (matches.length !== 1) {
            result.unpaired++
            continue
          }
          const expected = matches[0]
          const rank = rankReleases(base, [...s, ...d], { library: new Set(), playlist: new Set() }, true)
          const chosen = rank[0]
          result.tested++
          n++
          if (chosen.track.id === expected.id) {
            result.top++
            ok++
          }
          if (chosen.canChoose) {
            result.eligible++
            auto++
            if (chosen.track.id !== expected.id) result.incorrect++
          }
          if (base.explicit === null || expected.explicit === null) result.unrated++
        }
        result.byAlbum.push([s[0]?.album, n, ok, auto])
      }
      return result
    }),
  )
} finally {
  await browser.close()
}
