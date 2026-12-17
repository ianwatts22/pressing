import { expect, it } from 'vitest'
import { artistRemix, barcodeCheck, gtin } from './barcode'
import { parseTracks } from './import'
const [source] = parseTracks(
  JSON.stringify([
    {
      id: '1',
      title: 'Same',
      artist: 'Lead',
      album: 'Record',
      albumArtist: 'Lead',
      seconds: 200,
      isrc: 'USAAA2400012',
      explicit: true,
    },
  ]),
)
const a = { ...source!, seconds: 200, barcode: '036000291452', releaseSlot: '2024-01-01/1/2' }
it('validates check digits and normalizes padding', () => {
  expect(gtin(a.barcode)).toBe('00036000291452')
  for (const v of ['036000291451', '000000000000', '1234', null]) expect(gtin(v)).toBeUndefined()
})
it('resolves an album credit difference using an exact UPC, recording and slot', () => {
  expect(barcodeCheck(a, { ...a, barcode: '0036000291452', albumArtist: 'Lead;Guest' })).toBe('verified')
})
it.each([
  { isrc: 'USAAA2400099' },
  { barcode: '4006381333931' },
  { releaseSlot: '2024-01-01/1/3' },
  { album: 'Different' },
  { available: false },
  { compilation: true },
  { explicit: false },
  { seconds: 211 },
  { artist: 'Other' },
  { title: 'Same (Radio edit)' },
])('keeps mismatches on hold %j', (delta) => {
  expect(barcodeCheck(a, { ...a, ...delta })).not.toBe('verified')
})

it.each([
  ['Cut (feat. Rose)', 'Lead', 'Cut', 'Lead;Rose'],
  ['Cut (Rose Remix)', 'Lead', 'Cut - Rose Remix', 'Rose;Lead'],
  ['Cut', 'Lead & Rose', 'Cut', 'Rose;Lead'],
  ['Cut', 'Lead', 'Cut (Original Mix)', 'Lead'],
])('recognizes matching credits for %s and %s only on the verified slot', (title, artist, other, credit) => {
  const src = { ...a, title, artist },
    dst = { ...a, title: other, artist: credit }
  expect(barcodeCheck(src, dst)).toBe('verified')
  expect(barcodeCheck(src, { ...dst, barcode: '4006381333931' })).not.toBe('verified')
  expect(barcodeCheck(src, { ...dst, explicit: false })).not.toBe('verified')
})

it.each([
  ['Cut (feat. Rose)', 'Lead', 'Cut', 'Lead;Ruby'],
  ['Cut (feat. Mira & Echo)', 'Lead', 'Cut', 'Lead;Echo & Mira'],
  ['Cut (feat. Echo) [Extended Mix]', 'Lead & Echo', 'Cut (feat. Echo) [Extended Mix]', 'Echo;Lead'],
  ['Cut (Rose Remix)', 'Lead', 'Cut - Ruby Remix', 'Rose;Lead'],
  ['Cut', 'Lead & Rose', 'Cut', 'Rose;Other'],
  ['Cut', 'Lead', 'Cut (Extended Mix)', 'Lead'],
  ['Cut (Original Mix)', 'Lead', 'Cut', 'Other'],
])('holds mismatched credits and versions on the same release %s', (title, artist, other, credit) => {
  expect(barcodeCheck({ ...a, title, artist }, { ...a, title: other, artist: credit })).not.toBe('verified')
})

it('requires specific remixer, artist owners and one compatible release across barcodes', () => {
  const src = {
    ...a,
    artist: 'Lead & Rose',
    title: 'Cut (Sky Remix)',
    album: 'Cut - EP',
    albumArtist: 'Lead, Rose & Guest',
  }
  const dst = {
    ...a,
    artist: 'Lead;Rose;Sky',
    title: 'Cut - Sky Remix',
    album: 'Cut (Remixes)',
    albumArtist: 'Lead;Rose',
  }
  expect(artistRemix(src, [dst])).toBe(dst)
  expect(
    artistRemix({ ...src, title: 'Cut (Club Remix)' }, [{ ...dst, title: 'Cut - Club Remix', artist: 'Lead;Rose' }]),
  ).toBeUndefined()
  expect(artistRemix(src, [dst, { ...dst, explicit: false }])).toBeUndefined()
  expect(artistRemix(src, [dst, { ...dst, id: '2' }])).toBeUndefined()
  for (const diff of [
    { title: 'Cut (Other Remix)' },
    { album: 'Other' },
    { albumArtist: 'Other' },
    { artist: 'Lead;Sky' },
    { seconds: 203 },
    { isrc: 'USAAA2400099' },
    { compilation: true },
  ])
    expect(artistRemix(src, [{ ...dst, ...diff }])).toBeUndefined()
})
