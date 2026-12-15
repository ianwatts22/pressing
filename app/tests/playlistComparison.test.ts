import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { audit } from '../engine/audit'
import { demo } from '../engine/sample'
import { PlaylistComparison } from '../src/personal/PlaylistComparison'
import { EditionSettings } from '../src/personal/EditionSettings'
import type { Summary } from '../src/personal/main'

const liked = demo().source.slice(0, 2)
const saved = demo().destination.slice(0, 3)
const selected = [saved[0]!, saved[2]!]
const data: Summary = {
  playlist: { id: 'a', name: 'Evening', tracks: selected, skipped: 0 },
  savedSongs: saved,
  source: 'Likes',
  target: 'Evening',
  skips: [0, 0, 0],
  sizes: [2, 3, 2],
  degraded: 0,
  libraryDegraded: 0,
  report: audit(liked, saved, selected),
  collection: { library: new Set(saved.map((t) => t.id)), playlist: new Set(selected.map((t) => t.id)) },
}
const preview = (data: Summary) => renderToStaticMarkup(createElement(PlaylistComparison, { data }))

it('compares the selected playlist independently of saved songs in both directions', () => {
  const page = preview(data)
  expect(page).toContain('1 matched · 1 unmatched on Spotify · 1 unmatched on Apple Music')
  expect(page).toContain('Spotify · Likes')
  expect(page).toContain('Apple Music · Evening')
  expect(page).toContain('#2 · Frank Ocean')
  expect(page).toContain('#2 · KAYTRANADA')
  expect(preview({ ...data, playlist: undefined })).toBe('')
})

it('suppresses uncertain position numbers and absence claims after skipped reads', () => {
  const page = preview({ ...data, skips: [1, 0, 0] })
  expect(page).toMatch(/<summary>[^<]*Partial read[^<]*in tracks checked<\/summary>/)
  expect(page).toContain('All differences need review')
  expect(page).not.toContain('No counterpart found')
  expect(page).not.toContain('#2')
})

it('suggests deluxe releases by default and keeps explicit alternatives in review', () => {
  const page = renderToStaticMarkup(createElement(EditionSettings))
  expect(page).toContain('Deluxe album first')
  expect(page).toContain('Fewest playlist changes')
  expect(page).toContain('Show explicit alternatives for review')
})
