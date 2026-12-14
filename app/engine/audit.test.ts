import { describe, expect, it } from 'vitest'
import { audit } from './audit'
import { demo } from './sample'

const song = demo().source[0]!
const original = { ...song, id: 'album' }
const party = { ...original, id: 'party', album: 'Dance Party', albumArtist: 'Various Artists' }
const remix = { ...original, id: 'remix', title: song.title + ' (Remix)', isrc: 'USABC2100001' }

describe('library audit', () => {
  it('flags the playlist compilation even when the original is in the library', () => {
    const result = audit([song], [party, original], [party])
    expect(result.rows[0]).toMatchObject({ status: 'compilation', target: party, alternative: original })
    expect(result.duplicates).toEqual([
      { scope: 'library', kind: 'sameRecording', tracks: [party, original] },
    ])
  })

  it('honors a source compilation and prefers the requested edition when both are present', () => {
    expect(audit([party], [party]).counts.matched).toBe(1)
    expect(audit([song], [], [party, original]).rows[0]).toMatchObject({
      status: 'matched',
      target: original,
    })
    expect(audit([song], [original], [{ ...original, album: 'Single' }]).counts.uncertain).toBe(1)
  })

  it('checks an empty playlist independently of library membership and preserves source occurrences', () => {
    const source = [song, song, demo().source[1]!]
    const library = [{ ...original, inPlaylist: true }]
    const result = audit(source, library, [])
    expect(result.counts).toEqual({
      matched: 0,
      libraryOnly: 2,
      missing: 1,
      compilation: 0,
      version: 0,
      uncertain: 0,
    })
    expect(result.rows.map((r) => r.source)).toEqual(source)
    expect(audit(source, library).counts.matched).toBe(2)
    expect(library[0]?.inPlaylist).toBe(true)
  })

  it('separates repeated playlist entries from distinct releases without counting across collections', () => {
    const result = audit([], [original], [original, original, party])
    expect(result.duplicates).toEqual([
      { scope: 'playlist', kind: 'sameId', tracks: [original, original] },
      { scope: 'playlist', kind: 'sameRecording', tracks: [original, party] },
    ])
    expect(audit([song], [original], [original]).duplicates).toEqual([])
  })

  it('distinguishes version conflicts from missing ratings and conflicting identities', () => {
    const namedRemix = { ...remix, title: song.title + ' - Jax Remix' }
    for (const target of [remix, namedRemix, { ...original, explicit: false }]) {
      expect(audit([song], [original], [target]).rows[0]).toMatchObject({
        status: 'version',
        target,
        alternative: original,
      })
    }
    expect(audit([song], [{ ...namedRemix, artist: 'Other' }]).counts.missing).toBe(1)
    for (const change of [
      { explicit: null },
      { isrc: '' },
      { seconds: 200 },
      { artist: 'Another artist' },
      { available: false },
    ]) {
      const target = { ...original, ...change, id: 'another' }
      expect(audit([song], [target]).counts.uncertain).toBe(1)
      expect(audit([], [target, original]).duplicates).toEqual([])
    }
  })
})
