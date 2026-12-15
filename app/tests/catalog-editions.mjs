import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pairs, baseline } from './album-pairs.mjs'
import { build } from 'vite'
import { chromium } from '@playwright/test'
const modules = await build({
  configFile: false,
  logLevel: 'silent',
  build: {
    write: false,
    lib: {
      entry: 'live-verify',
      formats: ['iife'],
      name: 'ReleaseVerification',
    },
  },
  plugins: [
    {
      name: 'entry',
      resolveId(id) {
        if (id.endsWith('live-verify')) return '/live-verify.ts'
      },
      load(id) {
        if (id === '/live-verify.ts')
          return `
export {appleCandidates,createReadSession} from '${process.cwd()}/engine/readers.ts'
export {rankForReview,recordingEvidence,relatedCodes} from '${process.cwd()}/engine/catalogEvidence.ts'
export {selectCorrected} from '${process.cwd()}/engine/corrected.ts'
export {rankReleases} from '${process.cwd()}/engine/releases.ts'
export {parseTracks} from '${process.cwd()}/engine/import.ts'`
      },
    },
  ],
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage()
  const recovery = process.argv.includes('--recovery')
  const compare = recovery || process.argv.includes('--catalog')
  if (compare)
    await p.exposeFunction('readEvidence', async (isrc) => {
      if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) return null
      const { stdout } = await promisify(execFile)(
        'pnpm',
        ['exec', 'convex', 'run', '--prod', 'catalog:lookup', JSON.stringify({ isrc })],
        { timeout: 45000 },
      )
      return JSON.parse(stdout.trim() || 'null')
    })
  await p.goto('http://127.0.0.1:4357/', { waitUntil: 'domcontentloaded' })
  await p.addScriptTag({ content: modules[0].output[0].code })
  console.log(
    await p.evaluate(
      async ({ pairs, compare, recovery, baselineSize }) => {
        const { developer } = await (
          await fetch('/config', {
            method: 'POST',
            headers: { 'X-Audit': 'local' },
          })
        ).json()
        const { parseTracks, selectCorrected, rankReleases, rankForReview, recordingEvidence, relatedCodes } =
          ReleaseVerification
        const get = async (path) => {
          const r = await fetch('https://api.music.apple.com/v1/catalog/us/' + path, {
            headers: { Authorization: 'Bearer ' + developer },
          })
          if (!r.ok) throw Error(String(r.status))
          return r.json()
        }

        if (recovery) {
          const { createReadSession, appleCandidates } = ReleaseVerification
          const song = (await get('songs/1684998760')).data[0]
          const [source] = parseTracks(JSON.stringify([song]))
          let entry
          let aliases = []
          const session = createReadSession()
          session.storefront = Promise.resolve('us')
          const original = await appleCandidates(source, developer, undefined, session, true)
          const expanded = await appleCandidates(source, developer, undefined, session, true, async () => {
            entry = recordingEvidence(source, await window.readEvidence(source.isrc))
            aliases = relatedCodes(source, entry)
            return aliases
          })
          const collection = { library: new Set(), playlist: new Set() }
          const before = rankReleases(source, original.tracks, collection, true)
          const after = rankForReview(source, expanded.tracks, collection, entry)
          const expected = '1772974762'
          const target = after.find((r) => r.track.id === expected)
          const report = {
            beforeRank: before.findIndex((r) => r.track.id === expected) + 1,
            afterRank: after.findIndex((r) => r.track.id === expected) + 1,
            codeCount: aliases.length,
            label: target?.label,
            eligible: target?.canChoose,
            baselineIncomplete: original.incomplete,
            expandedIncomplete: expanded.incomplete,
          }
          if (
            original.incomplete ||
            expanded.incomplete ||
            !aliases.length ||
            !target ||
            target.canChoose ||
            !target.label.includes('MusicBrainz links')
          )
            throw Error(JSON.stringify(report))
          return report
        }
        const result = {
          tested: 0,
          top: 0,
          eligible: 0,
          incorrect: 0,
          unrated: 0,
          unpaired: 0,
          saved: { verified: 0, reused: 0, held: 0, replaced: 0 },
          unrelatedDeluxe: { tested: 0, rejected: 0 },
          byAlbum: [],
        }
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
        const summary = {
          checked: 0,
          fresh: 0,
          missing: 0,
          truncated: 0,
          multiple: 0,
          usable: 0,
          linkedCodes: 0,
          before: 0,
          after: 0,
          changed: 0,
          newWrong: 0,
        }
        if (compare) result.evidence = summary
        for (const [index, [std, dx]] of pairs.entries()) {
          const [s, d] = await Promise.all([album(std), album(dx)])
          const evidence = new Map()
          if (compare)
            await Promise.all(
              s
                .filter((t) => t.isrc)
                .slice(0, index < baselineSize ? 3 : 1)
                .map(async (t) => evidence.set(t.id, await window.readEvidence(t.isrc))),
            )
          const norm = (t) => t.title.toLowerCase().replace(/[^a-z0-9]/g, '')
          let same = 0,
            n = 0,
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
            const candidates = [...s, ...d]
            if (selectCorrected(base, [base], false).track) {
              result.saved.verified++
              const saved = selectCorrected(base, candidates, false, {
                library: new Set([base.id]),
                playlist: new Set(),
              })
              if (saved.track?.id === base.id) result.saved.reused++
              else if (saved.track) result.saved.replaced++
              else result.saved.held++
              // Synthetic distractor on a real catalog row, reported separately.
              const wrong = {
                ...base,
                id: '999999999999',
                album: 'Unrelated Summer Selection (Deluxe Edition)',
              }
              result.unrelatedDeluxe.tested++
              if (selectCorrected(base, [wrong, base], false).track?.id === base.id)
                result.unrelatedDeluxe.rejected++
            }
            if (evidence.has(base.id)) {
              summary.checked++
              const snapshot = evidence.get(base.id)
              if (snapshot?.fresh) summary.fresh++
              if (!snapshot?.entries.length) summary.missing++
              if (snapshot?.entries.length > 1) summary.multiple++
              if (snapshot?.entries.some((e) => e.recording.possiblyTruncated)) summary.truncated++
              const entry = recordingEvidence(base, snapshot)
              if (entry) summary.usable++
              if (relatedCodes(base, entry).length) summary.linkedCodes++
              const revised = rankForReview(
                base,
                [...s, ...d],
                { library: new Set(), playlist: new Set() },
                entry,
              )[0]
              if (chosen.track.id === expected.id) summary.before++
              if (revised.track.id === expected.id) summary.after++
              if (chosen.track.id !== revised.track.id) {
                summary.changed++
                if (revised.track.id !== expected.id) summary.newWrong++
              }
            }
            result.tested++
            n++
            if (chosen.track.id === expected.id) {
              result.top++
              ok++
            }
            if (chosen.canChoose) {
              result.eligible++
              auto++
              if (chosen.track.id !== expected.id) {
                if (chosen.track.id === base.id) same++
                else result.incorrect++
              }
            }
            if (base.explicit === null || expected.explicit === null) result.unrated++
          }
          result.retained = (result.retained ?? 0) + same
          result.byAlbum.push([s[0]?.album, d[0]?.album, n, ok, auto, same])
        }
        return result
      },
      { pairs, compare, recovery, baselineSize: baseline.length },
    ),
  )
} finally {
  await browser.close()
}
