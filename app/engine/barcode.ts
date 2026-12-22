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
  const album = (t: Track) => cleanAlbum(t.album)
  const credit = creditAgreement(a, b)
  if (!album(a) || !album(b)) return 'album differs'
  if (album(a) !== album(b)) {
    const title = words(a.title)
    const edition = (name: string) => name.replace(/ (?:ep|original mix|remixes|the remixes)$/, '')
    if (
      !credit ||
      isCompilation(a) ||
      isCompilation(b) ||
      !sameNames(split(a.albumArtist), structured(b.albumArtist)) ||
      edition(album(a)) !== title ||
      edition(album(b)) !== title
    )
      return 'album differs'
  }
  if (isCompilation(b) && !isCompilation(a)) return 'compilation'
  if (!words(a.albumArtist) || !words(b.albumArtist)) return 'missing owner'
  if (!credit && confidence(a, b).recording < 95) return 'title or credits differ'
  return 'verified'
}

const split = (s: string) => s.split(/;|,\s+|\s+&\s+/).map(words)
const sameNames = (a: string[], b: string[]) =>
  a.length > 0 && a.every(Boolean) && b.every(Boolean) && [...a].sort().join(';') === [...b].sort().join(';')
const cleanAlbum = (s: string) => words(s.replace(/\s+[-–—]\s+(single|ep)$/i, ''))

const structured = (s: string) => s.split(';').map(words)
function creditParts(t: Track, spotify = false) {
  const artists = spotify ? structured(t.artist) : split(t.artist)
  const guest = t.title.match(/(?:\s*[(\[]|\s+[-–—]\s+|\s+)(?:feat(?:uring)?|ft)\.?\s+([^()[\]]+)[)\]]?$/i)
  const title = guest ? t.title.slice(0, guest.index).trim() : t.title
  const remix = title.match(/(?:\s*[(\[]|\s+[-–—]\s+)([^()[\]]+?)\s+remix[)\]]?$/i)
  const remixers = remix ? split(remix[1]!) : []
  const guests = guest ? split(guest[1]!) : []
  return {
    title: words(title).replace(/œ/g, 'oe'),
    guests,
    artists,
    remixers,
    base: words(remix ? title.slice(0, remix.index) : title),
    main: artists.filter((n) => !remixers.includes(n)),
  }
}

// Credit evidence only. The caller must establish recording and version independently.
export function creditAgreement(a: Track, b: Track) {
  const x = creditParts(a),
    y = creditParts(b, true)
  if (!x.title || !y.title || words(a.version) !== words(b.version)) return
  if (/\b(?:feat|featuring|ft)\b/.test(x.title + ' ' + y.title)) return
  if (x.title === y.title) {
    if (x.guests.length || y.guests.length) {
      if (
        !x.guests.length &&
        x.artists.length === 1 &&
        y.guests.length &&
        x.artists[0] === y.artists[0] &&
        !!x.artists[0] &&
        !y.guests.includes(x.artists[0]) &&
        !/\b(remix|mix|version|live|edit|extended|instrumental|dub|remaster|radio|clean|explicit)\b/.test(
          y.guests.join(' '),
        ) &&
        !!a.releaseSlot &&
        a.releaseSlot === b.releaseSlot &&
        a.seconds === b.seconds &&
        words(a.albumArtist) === x.artists[0] &&
        sameNames(structured(b.albumArtist), x.artists) &&
        !isCompilation(a) &&
        !isCompilation(b) &&
        sameNames(y.guests, y.artists.slice(1))
      )
        return 'additional credited guests'
      const cast = (side: typeof x) => [...new Set([...side.artists, ...side.guests])]
      if (
        x.artists[0] === y.artists[0] &&
        sameNames(cast(x), cast(y)) &&
        (!x.guests.length || !y.guests.length || sameNames(x.guests, y.guests))
      )
        return 'guest credit'
      return
    }
    if (x.remixers.length && sameNames(x.remixers, y.remixers) && sameNames(x.main, y.main))
      return 'named remixer'
    if (sameNames(x.artists, y.artists)) return 'joint credit'
  }
  const original = (s: string) => s.replace(/ original mix$/, '')
  if (
    !x.guests.length &&
    !y.guests.length &&
    original(x.title) === original(y.title) &&
    original(x.title) &&
    sameNames(x.artists, y.artists) &&
    Math.abs(a.seconds! - b.seconds!) <= 0.25
  )
    return 'original mix'
}

// Corroborate a changed lead credit against another listing of this exact
// remix. The corroborating listing is never itself the selected release.
export function corroboratedRemix(a: Track, b: Track, candidates: Track[]) {
  if (barcodeCheck(a, b) !== 'title or credits differ' || isCompilation(a) || isCompilation(b)) return
  const x = creditParts(a),
    y = creditParts(b, true)
  const [remixer] = x.remixers
  if (
    !remixer ||
    x.remixers.length !== 1 ||
    x.artists.length !== 1 ||
    y.artists.length !== 2 ||
    !y.artists.includes(remixer) ||
    y.main.length !== 1 ||
    x.main.length !== 1 ||
    x.guests.length ||
    y.guests.length ||
    x.title !== y.title ||
    !sameNames(x.remixers, y.remixers) ||
    !x.base ||
    cleanAlbum(a.album) !== x.base ||
    cleanAlbum(b.album) !== x.base ||
    words(a.albumArtist) !== x.main[0] ||
    !sameNames(structured(b.albumArtist), y.main) ||
    a.seconds !== b.seconds ||
    words(a.version) !== words(b.version)
  )
    return
  const corroborates = candidates.some(
    (t) =>
      !!t.id &&
      t.id !== b.id &&
      !!cleanAlbum(t.album) &&
      cleanAlbum(t.album) !== cleanAlbum(b.album) &&
      t.available &&
      code(t) === code(a) &&
      t.seconds === a.seconds &&
      t.explicit === b.explicit &&
      words(t.title) === words(a.title) &&
      words(t.version) === words(a.version) &&
      sameNames(structured(t.artist), [x.main[0]!, remixer]),
  )
  return corroborates ? b : undefined
}

// A label can distribute a remix on the artist EP and on a remix album.
// Both releases must name the same performers and the same specific remix.
export function artistRemix(a: Track, candidates: Track[]) {
  const x = creditParts(a)
  if (
    !x.base ||
    !x.remixers.length ||
    x.guests.length ||
    !x.main.length ||
    isCompilation(a) ||
    cleanAlbum(a.album) !== x.base ||
    !x.main.every((n) => split(a.albumArtist).includes(n)) ||
    !code(a) ||
    !a.available ||
    !a.seconds ||
    candidates.some((t) => code(t) === code(a) && t.explicit !== (a.explicit ?? false))
  )
    return
  const eligible = candidates.filter((b) => {
    const y = creditParts(b, true)
    const owners = structured(b.albumArtist)
    return (
      !isCompilation(b) &&
      code(a) === code(b) &&
      b.available &&
      b.seconds &&
      Math.abs(a.seconds! - b.seconds) <= 1 &&
      !y.guests.length &&
      x.title === y.title &&
      sameNames(x.main, y.main) &&
      sameNames(x.remixers, y.remixers) &&
      x.remixers.every((n) => x.artists.includes(n) || y.artists.includes(n)) &&
      words(a.version) === words(b.version) &&
      x.main.every((n) => owners.includes(n)) &&
      owners.every((n) => x.main.includes(n) || x.remixers.includes(n)) &&
      [x.base, x.title, x.base + ' remixes', x.base + ' the remixes'].includes(cleanAlbum(b.album))
    )
  })
  return eligible.length === 1 ? eligible[0] : undefined
}

function difference(left: string, right: string) {
  const extras = (s: string, t: string) => s.split(' ').filter((w) => !t.split(' ').includes(w))
  const classify = (w: string) =>
    /^(mix|original|remix|remixes|feat|ft|version|remaster|live|radio|extended|instrumental|edit|dub|club|mixed|unmixed)$/.test(
      w,
    )
      ? w
      : 'word'
  return [extras(left, right), extras(right, left)]
    .map((list) => list.slice(0, 5).map(classify).join(' ') || 'none')
    .join(' vs ')
}

export function creditSummary(a: Track, b: Track) {
  const x = creditParts(a),
    y = creditParts(b, true)
  return [
    x.title === y.title ? 'title equal' : x.base === y.base ? 'same base' : 'other title',
    x.artists[0] === y.artists[0]
      ? 'same lead'
      : sameNames(x.artists, y.artists)
        ? 'reordered'
        : 'different lead',
    x.guests.length + '-' + y.guests.length + ' guests',
    x.artists.length + '-' + y.artists.length + ' artists',
    !b.seconds || !a.seconds ? 'no timing' : Math.round(Math.abs(a.seconds - b.seconds) * 1000) + 'ms',
    isCompilation(b)
      ? 'compilation'
      : cleanAlbum(b.album) === x.base
        ? 'title release'
        : cleanAlbum(a.album) === cleanAlbum(b.album)
          ? 'same album'
          : 'other album',
    creditAgreement(a, b) ?? 'unresolved credits',
    'title ' + difference(x.title, y.title),
    'album ' + difference(cleanAlbum(a.album), cleanAlbum(b.album)),
    'owners ' + difference(words(a.albumArtist), words(b.albumArtist)),
    'artists ' + difference(words(a.artist), words(b.artist)),
    a.releaseSlot && a.releaseSlot === b.releaseSlot ? 'same date and slot' : 'no shared date and slot',
  ].join(' / ')
}
