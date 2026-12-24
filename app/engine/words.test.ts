import { afterEach, expect, it, vi } from 'vitest'
import { audit } from './audit'
import { libraryGroups } from './appleCleanup'
import { duplicateReview } from './duplicateReview'
import { parseTracks } from './import'
import { shareWords, words } from './matcher'

afterEach(() => {
  vi.restoreAllMocks()
})

const titles = [
  '',
  '  ',
  'Café – Été',
  'Don’t Stop',
  "Don't Stop",
  'ﬁn',
  'Ⅷ',
  '東京 (Live)',
  '__proto__',
  '!!!',
]

it('reads the same words inside and outside a scan', () => {
  const plain = titles.map(words)
  expect(plain).toEqual([
    '',
    '',
    'cafe ete',
    'dont stop',
    'dont stop',
    'fin',
    'viii',
    '東京 live',
    'proto',
    '',
  ])
  expect(shareWords(() => [...titles, ...titles].map(words))()).toEqual([...plain, ...plain])
})

it('keeps words for one scan only, including a scan inside another or one that fails', () => {
  const read = vi.spyOn(String.prototype, 'normalize')
  const scan = shareWords(() => titles.map(words))
  shareWords(() => [scan(), scan()])()
  expect(read).toHaveBeenCalledTimes(titles.length)
  scan()
  expect(read).toHaveBeenCalledTimes(titles.length * 2)
  const failing = shareWords(() => {
    words('Café')
    throw Error('Stopped')
  })
  expect(failing).toThrow('Stopped')
  read.mockClear()
  words('Café')
  words('Café')
  expect(read).toHaveBeenCalledTimes(2)
})

it('sees a title corrected between two scans', () => {
  const song = {
    title: 'Cinders',
    artist: 'Ginkgo',
    album: 'Ash',
    isrc: 'USXYZ2500001',
    seconds: 200,
    explicit: false,
  }
  const tracks = parseTracks(
    JSON.stringify([
      { ...song, id: '1' },
      { ...song, id: '2', album: 'Ash (Deluxe)' },
    ]),
    'library',
  )
  const source = parseTracks(JSON.stringify([{ ...song, id: 's' }]))
  expect(audit(source, tracks).counts.matched).toBe(1)
  expect(duplicateReview(tracks)).toHaveLength(1)
  expect(libraryGroups(tracks).groups).toHaveLength(1)
  tracks[1]!.title = 'Embers'
  expect(duplicateReview(tracks)).toHaveLength(0)
  expect(libraryGroups(tracks).groups).toHaveLength(0)
  tracks[0]!.title = 'Embers'
  expect(audit(source, tracks).counts.matched).toBe(0)
})
