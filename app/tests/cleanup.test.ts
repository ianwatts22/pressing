import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { audit } from '../engine/audit'
import { demo } from '../engine/sample'
import type { Track } from '../engine/types'
import { Cleanup } from '../src/personal/Cleanup'
import type { Summary } from '../src/personal/main'

const song = demo().destination[0]!
const album = { ...song, albumArtist: song.artist, id: 'original' }
const deluxe = { ...album, id: 'deluxe', album: album.album + ' (Deluxe Edition)' }
const clean = { ...album, id: 'clean', explicit: false, isrc: 'USABC2600001' }

function render(
  savedSongs: Track[],
  tracks: Track[],
  editionPreview?: boolean,
  failures = { degraded: 0, libraryDegraded: 0 },
) {
  const data: Summary = {
    savedSongs,
    playlist: { id: 'p', name: 'Evening', tracks, skipped: 0 },
    collection: { library: new Set(savedSongs.map((t) => t.id)), playlist: new Set(tracks.map((t) => t.id)) },
    source: 'Likes',
    target: 'Evening',
    sizes: [0, savedSongs.length, tracks.length],
    skips: [0, 0, 0],
    ...failures,
    report: audit([], savedSongs, tracks),
  }
  return renderToStaticMarkup(createElement(Cleanup, { data, user: '', developer: '', editionPreview }))
}

it('distinguishes saved-song lookup failures from a transient playlist failure', () => {
  const preview = (libraryDegraded: number) =>
    render([album, deluxe], [album, deluxe], true, { degraded: 1, libraryDegraded })
  expect(preview(0)).toContain('Would replace entry 1')
  expect(preview(0)).not.toContain('Some saved songs could not be verified')
  expect(preview(1)).toContain('Some saved songs could not be verified')
})

it('only suggests a deluxe keeper in the private edition preview', () => {
  const saved = [album, deluxe]
  const regular = render(saved, [album, deluxe])
  expect(regular).toContain('Would replace entry 2')
  expect(regular).not.toContain('Preferred')
  const preview = render(saved, [album, deluxe], true)
  expect(preview).toContain('Would replace entry 1')
  expect(preview).toContain('deluxe · Preferred')
})

it('shows separate clean edit positions even when no other duplicates exist', () => {
  const saved = [clean, deluxe]
  const tracks = [clean, deluxe, clean]
  expect(render(saved, tracks)).toBe('')
  const preview = render(saved, tracks, true)
  expect(preview).toContain('Different edits · review only')
  expect(preview).toContain('Would become explicit at entries 1, 3')
  expect(preview).not.toContain('Would replace')
})

it('prefers an album to a single and separates the clean edit from duplicate positions', () => {
  const single = { ...album, id: 'single', album: album.title + ' - Single' }
  const saved = [single, album, clean]
  const preview = render(saved, saved, true)
  expect(preview).toContain('Clean vs explicit')
  expect(preview).toContain('Duplicate recordings')
  expect(preview).toContain('original · Preferred')
  expect(preview).toContain('Would replace entry 1.')
  expect(preview).not.toContain('Would become explicit')
})

it('recognizes Deluxe Version without hiding the real album name or permitting remasters', () => {
  const version = { ...deluxe, album: album.album + ' (Deluxe Version)' }
  const saved = [album, version]
  expect(render(saved, saved)).toBe('')
  const preview = render(saved, saved, true)
  expect(preview).toContain(version.album)
  expect(preview).toContain('Would replace entry 1')
  expect(render([clean, version], [clean], true)).toContain('Would become explicit at entry 1')
  const remaster = { ...version, album: version.album + ' Remastered' }
  expect(render([album, remaster], [], true)).toBe('')
  expect(render([clean, remaster], [], true)).toBe('')
})

it('keeps unrelated deluxe albums out of preferred cleanup suggestions', () => {
  const wrong = { ...deluxe, album: 'Different Album (Deluxe)' }
  const preview = render([album, wrong], [album, wrong], true)
  expect(preview).toContain('These album titles differ')
  expect(preview).not.toContain(' · Preferred')
  expect(preview).not.toContain('Would replace')
})
