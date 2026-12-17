import { code, words, isCompilation } from './matcher'
import { confidence } from './reviewMatch'
import type { Track } from './types'

// UPC-A and EAN-13 can be the same GTIN with leading zeroes.
export function gtin(value: unknown) {
  if (typeof value !== 'string' || !/^(?:\d{8}|\d{12,14})$/.test(value) || /^0+$/.test(value)) return
  const digits = value.padStart(14, '0')
  const checksum = [...digits].reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 1 : 3), 0)
  if (checksum % 10 === 0) return digits
}

export function barcodeCheck(a: Track, b: Track) {
  const sameSlot = (t: Track) => t.barcodeSlot ?? t.releaseSlot?.split('/').slice(1).join('/')
  if (!gtin(a.barcode) || gtin(a.barcode) !== gtin(b.barcode) || !sameSlot(a) || sameSlot(a) !== sameSlot(b))
    return 'unverified slot'
  if (!code(a) || !code(b)) return 'missing code'
  if (code(a) !== code(b)) return 'alternate code'
  if (!a.available || !b.available || !a.seconds || !b.seconds || Math.abs(a.seconds - b.seconds) > 1)
    return 'duration or availability'
  if (b.explicit !== (a.explicit ?? false)) return 'rating conflict'
  const album = (t: Track) => words(t.album.replace(/\s+[-–—]\s+(single|ep)$/i, ''))
  if (!album(a) || album(a) !== album(b)) return 'album differs'
  if (isCompilation(b) && !isCompilation(a)) return 'compilation'
  if (!words(a.albumArtist) || !words(b.albumArtist)) return 'missing owner'
  if (confidence(a, b).recording < 95) return 'title or credits differ'
  return 'verified'
}
