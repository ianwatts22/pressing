import { describe, expect, it } from 'vitest'
import { audit } from './audit'
import { demo } from './sample'

const song = demo().source[0]!
const original = { ...song, id: 'album' }
const party = {
  ...original,
  id: 'party',
  album: 'Dance Party',
  albumArtist: 'Various Artists',
}
const remix = {
  ...original,
  id: 'remix',
  title: song.title + ' (Remix)',
  isrc: 'USABC2100001',
}

describe('library audit', () => {
  const studio = { ...song, albumArtist: song.artist }
  const tagged = {
    ...studio,
    id: 'tagged',
    album: studio.album.toUpperCase(),
    compilation: true,
  }

  it('distinguishes a provider tag disagreement from a release swap', () => {
    for (const explicit of [true, false]) {
      const source = { ...studio, explicit }
      const candidate = { ...tagged, explicit }
      const result = audit([source], [candidate], [{ ...party, explicit }, candidate])
      expect(result.rows[0]).toMatchObject({
        status: 'matched',
        target: candidate,
      })
      expect(result.rows[0]?.reason).toContain('disagree')
      const swapped = audit([source], [candidate], [{ ...party, explicit }]).rows[0]
      expect(swapped).toMatchObject({
        status: 'compilation',
        alternative: candidate,
      })
      expect(swapped?.reason).toContain('Various Artists')
    }
  })

  it('requires corroboration to discount a compilation flag', () => {
    for (const change of [
      { albumArtist: '' },
      { albumArtist: 'Other' },
      { albumArtist: 'Various Artists' },
      { album: 'Another edition' },
      { seconds: null },
      { seconds: studio.seconds! + 2 },
      { explicit: false },
      { isrc: '' },
      { version: 'Live' },
      { available: false },
    ])
      expect(audit([studio], [{ ...tagged, ...change }]).counts.matched).toBe(0)
    expect(audit([{ ...studio, explicit: null }], [{ ...tagged, explicit: null }]).counts.matched).toBe(0)
  })

  it('prioritizes the unrated same release for review and surfaces other conflicts', () => {
    const source = { ...studio, explicit: false }
    const unrated = { ...studio, id: 'unrated', explicit: null }
    const other = {
      ...unrated,
      id: 'owned',
      album: 'Other album',
      library: true,
    }
    const row = audit([source], [other, unrated]).rows[0]!
    expect(row).toMatchObject({ status: 'uncertain', target: unrated })
    expect(row.reason).toContain('Verify the missing content rating')
    expect(audit([source], [other]).rows[0]?.reason).toContain('Check the album edition')
    expect(audit([source], [{ ...unrated, compilation: true }]).rows[0]?.reason).toBe(
      'Compilation release · Content rating unknown',
    )
    expect(audit([source], [{ ...unrated, isrc: 'USABC2100011' }]).rows[0]?.reason).toBe(
      'Recording codes differ · Content rating unknown',
    )
    expect(audit([studio], [unrated]).rows[0]?.reason).toBe('Content rating unknown')
  })

  it('keeps an incompatible library candidate separate from an empty playlist', () => {
    const clean = { ...original, explicit: false }
    const row = audit([song], [clean], []).rows[0]!
    expect(row.status).toBe('uncertain')
    expect(row.reason).toContain('No candidate in this playlist')
    expect(row.target).toEqual(clean)
  })

  it('checks release credits even when the album name matches', () => {
    const studio = { ...song, albumArtist: song.artist }
    const compilation = { ...party, album: studio.album, compilation: true }
    expect(audit([studio], [compilation]).counts.compilation).toBe(1)
    expect(audit([studio], [compilation], [party]).rows[0]?.alternative).toBeUndefined()
    expect(audit([studio], [{ ...original, albumArtist: 'Another artist' }]).counts.uncertain).toBe(1)
  })

  it('rejects inconsistent featured credits in any order within a duplicate group', () => {
    const a = { ...original, id: 'a', artist: song.artist + ';A' }
    const b = { ...original, id: 'b', artist: song.artist + ';B' }
    for (const tracks of [
      [original, a, b],
      [a, original, b],
      [b, a, original],
    ])
      expect(audit([], tracks).duplicates).toEqual([])
  })

  it('flags the playlist compilation even when the original is in the library', () => {
    const result = audit([song], [party, original], [party])
    expect(result.rows[0]).toMatchObject({
      status: 'compilation',
      target: party,
      alternative: original,
    })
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
