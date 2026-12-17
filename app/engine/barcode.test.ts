import { expect, it } from 'vitest'
import { barcodeCheck, gtin } from './barcode'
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
