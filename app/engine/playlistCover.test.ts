import { expect, it } from 'vitest'
import { artworkURL, coverIdentity } from './playlistCover'
it('keeps signed Apple cover URLs in memory and compares stable paths only for blobstore', () => {
  const cover = 'https://store-035.blobstore.apple.com/path/img'
  expect(artworkURL(cover + '?v=1')).toBe(cover + '?v=1')
  expect(coverIdentity(cover + '?v=2')).toBe(coverIdentity(cover + '?v=1'))
  expect(coverIdentity(cover + '2')).not.toBe(coverIdentity(cover))
  expect(artworkURL('https://is1-ssl.mzstatic.com/thumb/{w}x{h}bb.jpg')).toBe(
    'https://is1-ssl.mzstatic.com/thumb/640x640bb.jpg',
  )
})
it.each([
  'http://store-035.blobstore.apple.com/a',
  'https://store-035.blobstore.apple.com.example.org/a',
  'https://example.com',
  'https://name@store-035.blobstore.apple.com/a',
  'https://example.apple.com/a',
])('rejects invalid image host %s', (url) => expect(artworkURL(url)).toBeUndefined())
