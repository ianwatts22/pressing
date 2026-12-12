import type { Batch, Track } from './types'

export function demo(): Batch {
  const tracks: [string, string, string, number][] = [
    ['Buy U a Drank (Shawty Snappin’)', 'T-Pain', 'Epiphany', 227],
    ['Sweet Life', 'Frank Ocean', 'channel ORANGE', 262],
    ['Lite Spots', 'KAYTRANADA', '99.9%', 231],
    ['Doo Wop (That Thing)', 'Lauryn Hill', 'The Miseducation of Lauryn Hill', 320],
    ['Nights', 'Frank Ocean', 'Blonde', 307],
    ['All I Need', 'Air', 'Moon Safari', 268],
    ['On & On', 'Erykah Badu', 'Baduizm', 226],
    ['Time Moves Slow', 'BADBADNOTGOOD', 'IV', 273],
    ['Waves', 'Miguel', 'Wildheart', 202],
    ['Losing You', 'Solange', 'True', 260],
    ['One More Time', 'Daft Punk', 'Discovery', 320],
    ['Tadow', 'Masego', 'Lady Lady', 301],
  ]
  const source: Track[] = tracks.map(([title, artist, album, seconds], i) => ({
    id: 's' + i,
    title,
    albumArtist: '',
    version: '',
    compilation: false,
    available: true,
    inPlaylist: false,
    library: false,
    playlists: [],
    time: '',
    artist,
    album,
    seconds,
    isrc: 'ZZDEM26000' + String(i).padStart(2, '0'),
    explicit: i === 0 || i === 4,
  }))
  const destination = source.map((s, i) => ({
    ...s,
    id: 'a' + i,
    library: [0, 2, 3, 5, 6, 9, 10].includes(i),
    inPlaylist: i === 3,
  }))
  destination.push(
    {
      ...destination[0]!,
      id: 'party',
      album: 'Bar Mitzvah Party Hits',
      library: false,
      compilation: true,
    },
    { ...destination[0]!, id: 'clean', explicit: false, library: false },
    { ...destination[8]!, id: 'remix', title: 'Waves (Remix)', isrc: '' },
  )
  destination[4]!.explicit = false
  destination[8]!.isrc = ''
  return { source, destination, scope: ['sample', 'Spotify', 'Apple Music', 'US'], name: 'After hours' }
}
