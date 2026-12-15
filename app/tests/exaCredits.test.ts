import { expect, it } from 'vitest'
import { parseExa } from '../engine/exaCredits'

const id = 'Abc_9-XyZ02'
const traklista = 'https://traklista.com/video/' + id
const dancefloor = 'https://dancefloor.fm/en/set/' + id
const trackid = 'https://trackid.ninja/tracklist/youtube/' + id + '/warehouse-session'
const setlist = 'https://setlist.id/tracklist/youtube/' + id
const numbered = `1. 1:10 Night Cabinet – Lantern (Intro Edit)
2. 1:30 Mirror Tape – ID
3. 6:15 Half Beat – Spark
`
const hit = (url: string, text = numbered) => ({ url, title: 'Warehouse session', text })

it('accepts only exact YouTube IDs at supported HTTPS paths', () => {
  const urls = [
    'not a URL',
    traklista.toLowerCase(),
    traklista + '1',
    traklista + '/artist',
    traklista.replace('https:', 'http:'),
    traklista.replace('.com', '.com:8443'),
    traklista.replace('traklista', 'fake@traklista'),
    traklista.replace('.com', '.com.example.org'),
    traklista.replace('traklista', 'fake.traklista'),
    dancefloor.replace(id, 'otherID0123?watch=' + id),
    setlist.replace('youtube', 'soundcloud'),
    trackid.replace(id, id + '-other'),
    'https://example.org/?v=' + id,
  ]
  expect(
    parseExa(
      id,
      urls.map((url) => hit(url)),
    ),
  ).toEqual([])
  expect(parseExa('short', [hit('https://traklista.com/video/short')])).toEqual([])
})

it('cleans numbered Traklista excerpts, preserves ID slots and layers, and drops repeats and stray links', () => {
  const text =
    numbered +
    `w/ ID
3. 6:15 Half Beat – Spark
4. 7:45 Morning – Rise https://store.invalid/song
5. 8:05 https://junk.invalid – credit
6. 9:01 Ghost - See https://junk.invalid for more
7. 10:23 Noise – ...
8. 11:29 Anonymous - [Song](https://junk.invalid)
9. 12:50 Hit – Track 13:00 End - Outro`
  const url = traklista.replace('https://', 'https://www.') + '/?ref=x#1:10'
  expect(parseExa(id, [hit(url, text), hit(traklista)])).toEqual([
    hit(
      traklista,
      `1:10 Night Cabinet – Lantern (Intro Edit)
1:30 Mirror Tape – ID
6:15 Half Beat – Spark w/ ID - ID
7:45 Morning – Rise`,
    ),
  ])
})

it('pairs split dancefloor credits only when the closing time agrees', () => {
  const text = `1:00

Pulse Index

Gateway

Track options at 1:00

Jump to 3:15

3:15

ID

Track options at 3:15

Jump to 6:30

6:30

Echo Desk

Warehouse Sun

Track options at 6:30

7:00
Do not
Combine
Track options at 7:30
8:00
Incomplete
Footerless`
  expect(parseExa(id, [hit(dancefloor, text)])).toEqual([
    hit(dancefloor, '1:00 Pulse Index – Gateway\n3:15 ID - ID\n6:30 Echo Desk – Warehouse Sun'),
  ])
})

it('uses just the leading TrackID playback credit and drops UI duplicates, votes and end times', () => {
  const text = `Play from 0:00: Echo Desk – North · Suggested, not confirmed yet 1 Echo Desk– North 0:00 – ≈1:10

+5

Correct Echo Desk – North Track Echo Desk – North

Play from 1:10: ID · Suggested, not confirmed yet 2 ID 1:10 – ≈4:00

Play from 4:00: Bright Hall – Opening Edit · Suggested, not confirmed yet 3 Bright Hall – Opening Edit 4:00 – ≈6:15`
  expect(parseExa(id, [hit(trackid, text)])).toEqual([
    hit(trackid, '0:00 Echo Desk – North\n1:10 ID - ID\n4:00 Bright Hall – Opening Edit'),
  ])
})

it('keeps link-only hits and never assembles enough cues by mixing sources', () => {
  const first = '1:00 Artist One - North\n2:00 Artist Two - South'
  const second = '3:00 Artist Three - East\n4:00 Artist Four - West'
  expect(
    parseExa(id, [
      hit(setlist, first),
      hit(setlist, second),
      { ...hit(traklista, second), title: 'See https://junk.invalid' },
    ]),
  ).toEqual([hit(setlist, ''), { ...hit(traklista, ''), title: 'traklista.com' }])
  expect(parseExa(id, [hit(setlist, ''), hit(setlist)])).toEqual([
    hit(setlist, '1:10 Night Cabinet – Lantern (Intro Edit)\n1:30 Mirror Tape – ID\n6:15 Half Beat – Spark'),
  ])
})

it('never attaches trailing layers of a rejected link or truncated credit to another cue', () => {
  const text = `0:05 A – First
1:20 Hidden – sample.invalid/track
w/ Extra - Layer
2:30 ID
3:50 Missing – …
w/ ID
6:00 B – Last`
  expect(parseExa(id, [hit(traklista, text)])).toEqual([
    hit(traklista, '0:05 A – First\n2:30 ID - ID\n6:00 B – Last'),
  ])
})

it('only surfaces a 1001Tracklists event for manual review when one video is referenced', () => {
  const url = 'https://www.1001tracklists.com/tracklist/xyz/warehouse-festival.html'
  const snippet = numbered + 'https://youtu.be/' + id
  expect(parseExa(id, [hit(url, snippet)])).toEqual([hit(url, '')])
  expect(
    parseExa(id, [hit(url), hit(url, snippet + '1'), hit(url, snippet + ' https://youtu.be/22222222222')]),
  ).toEqual([])
})
