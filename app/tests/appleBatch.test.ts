import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { BatchView } from '../engine/cleanupBatch'
import { AppleBatch, tick } from '../src/AppleBatch'

vi.mock('convex/react', () => ({
  useAction: () => vi.fn(),
  useMutation: () => vi.fn(),
  useConvexConnectionState: () => ({ isWebSocketConnected: true }),
}))

const copy = {
  artist: 'Artist',
  title: 'Track',
  from: 'Old collection',
  to: 'Studio album',
  fromArt: 'https://is1-ssl.mzstatic.com/old',
  toArt: 'https://is1-ssl.mzstatic.com/preferred',
  positions: 1,
  saved: false,
}
function screen(
  phase: BatchView['phase'],
  expired = false,
  items: BatchView['items'] = [copy],
  kept?: number[],
) {
  const batch: BatchView = {
    phase,
    items,
    kept,
    ticket: 'test',
    name: 'Old copies',
    expires: expired ? 1 : Date.now() + 60000,
    playlistCount: 1,
    additions: items.length,
    remaining: items.length,
    reason: '',
  }
  return renderToStaticMarkup(createElement(AppleBatch, { batch, onDismiss: vi.fn(), rescan: vi.fn() }))
}

it('identifies the original by album and artwork before manual removal', () => {
  const ready = screen('ready')
  expect(ready).toContain('Option + Delete')
  const row = ready.match(/<summary>(.*?)<\/summary>/s)?.[1]
  expect(row).toContain(copy.from)
  expect(row).toContain(copy.fromArt)
  expect(row).not.toContain(copy.toArt)
  expect(ready).not.toContain('Append the preferred copy')
})

it('withholds manual removal instructions until verified and while stale', () => {
  for (const phase of ['preview', 'preparing', 'paused', 'partial', 'checking', 'blocked', 'done'] as const) {
    expect(screen(phase)).not.toContain('Option + Delete')
  }
  expect(screen('ready', true)).not.toContain('Option + Delete')
  expect(screen('ready', true)).toContain('Recheck replacements')
  expect(screen('preview', true)).not.toContain('type="checkbox"')
})

it('defaults to at most 25 recommendations, leaving playlist repeats unchecked', () => {
  const repeat = { ...copy, overlaps: ['Dinner'] }
  const html = screen('preview', false, [repeat, ...Array(30).fill(copy)])
  const inputs = html.match(/<input[^>]+type="checkbox"[^>]*>/g) ?? []
  expect(inputs).toHaveLength(31)
  expect(inputs[0]).not.toContain('checked')
  expect(inputs.filter((tag) => tag.includes('checked'))).toHaveLength(25)
})

it('avoids claiming the preferred version is saved after interrupted preparation', () => {
  const paused = screen('paused')
  expect(paused).toContain('<small>Preferred</small>')
  expect(paused).not.toContain('<small>Keep</small>')
})

it('keeps protected copies out of default selection and disables their checkboxes', () => {
  const html = screen('preview', false, [copy, { ...copy, title: 'Another' }], [0])
  expect(html).toContain('Keeping current copy')
  const inputs = html.match(/<input[^>]+type="checkbox"[^>]*>/g) ?? []
  expect(inputs[0]).toContain('disabled')
  expect(inputs[0]).not.toContain('checked')
  expect(inputs[1]).toContain('checked')
})

it('never includes unlisted ratings in the default selection', () => {
  const html = screen('preview', false, [{ ...copy, unrated: true }, copy])
  const inputs = html.match(/<input[^>]+type="checkbox"[^>]*>/g) ?? []
  expect(inputs[0]).not.toContain('checked')
  expect(inputs[1]).toContain('checked')
  expect(html).toContain('Rating unlisted on both copies')
})

it('ticks one song at a time, in plan order and never past 25', () => {
  const full = Array.from({ length: 25 }, (_, i) => i * 2)
  expect(tick([4, 9], 6)).toEqual([4, 6, 9])
  expect(tick([4, 6, 9], 6)).toEqual([4, 9])
  expect(tick(full, 7)).toBe(full)
  expect(tick(full, 8)).toHaveLength(24)
  expect(tick(tick(full, 8), 7)).toEqual([0, 2, 4, 6, 7, ...full.slice(5)])
})

it('disables only the unticked songs once 25 are selected', () => {
  const html = screen('preview', false, Array(30).fill(copy))
  const inputs = html.match(/<input[^>]+type="checkbox"[^>]*>/g) ?? []
  expect(inputs.map((tag) => tag.includes('disabled'))).toEqual(inputs.map((_, i) => i >= 25))
  expect(inputs.map((tag) => tag.includes('checked'))).toEqual(inputs.map((_, i) => i < 25))
})

it('describes ratings, repeats and artwork on every row', () => {
  const html = screen('preview', false, [
    { ...copy, unrated: true, overlaps: ['Dinner', 'Lunch'], saved: true },
  ])
  expect(html).toContain('aria-label="Select Track by Artist, ratings unlisted, shortens playlists"')
  expect(html).toContain('aria-label="Compare Track by Artist, Old collection to Studio album"')
  expect(html).toContain('Shortens 2 playlists')
  expect(html).toContain('<small>Keep</small>')
  expect(html.match(/<img/g)).toHaveLength(2)
})
