import { parseTracks } from '../../../engine/import'
import { readSoundCloud } from '../../../engine/soundcloudReader'
import { cloudTracks, planCloudSync } from '../../../engine/soundcloudSync'
import type { Track } from '../../../engine/types'

export type Partner = 'Spotify' | 'Apple Music'
const songs = [
  ['Afterglow', 'Pia Vale', 'Low Tide', 317],
  ['Overland', 'Lake Static', 'Switchyard', 361],
  ['Sunblind (Club Mix)', 'Arlo Coast', 'Sunblind', 425],
  ['New Shapes', 'Mara Phase', 'Signals', 273],
  ['Kites', 'East Spiral', 'Circles', 248],
  ['Last Train (Dub)', 'Rin June', 'Platforms', 389],
  ['Window Seat', 'Mono Kite', 'Window Seat', 265],
  ['In the Pines', 'Sola Grey', 'Field Notes', 342],
  ['Night Bus', 'Echo Arcade', 'Transit', 324],
  ['First Light', 'Nico Field', 'Turning Point', 309],
  ['Eastbound', 'Ina Grey', 'Distance', 344],
  ['High Beam', 'Blue Divide', 'Tunnels', 277],
] as const
const recording = (i: number) => 'ZZPTS26' + String(i).padStart(5, '0')
const cloud = songs.map(([title, artist, , seconds], i) => ({
  urn: 'soundcloud:tracks:' + (800 + i),
  title: i === 2 ? artist + ' – ' + title : i === 8 ? 'Untitled ID' : title,
  user: { username: i % 2 ? 'Orbit Records' : 'Channel 07' },
  metadata_artist: [2, 8].includes(i) ? null : artist,
  isrc: [3, 8].includes(i) ? null : recording(i),
  duration: seconds * 1000,
  access: i === 7 ? 'preview' : 'playable',
}))
function catalog(service: Partner) {
  const records = songs.map(([name, artist, album, seconds], i) => {
    const title = i === 5 ? 'Last Train' : name
    const release = i === 4 ? 'Club Collection' : album
    const id = service + '-' + i
    if (service === 'Spotify')
      return {
        item: {
          id,
          type: 'track',
          name: title,
          artists: [{ name: artist }],
          album: { name: release, album_type: i === 4 ? 'compilation' : 'album' },
          external_ids: { isrc: recording(i) },
          explicit: false,
          duration_ms: seconds * 1000,
        },
      }
    return {
      id,
      type: 'songs',
      attributes: {
        name: title,
        artistName: artist,
        albumName: release,
        playParams: { id },
        isrc: recording(i),
        durationInMillis: seconds * 1000,
      },
    }
  })
  return parseTracks(JSON.stringify(records), 'catalog').map((t, i) => ({
    ...t,
    library: i === 1,
    compilation: t.compilation || i === 4,
  }))
}

export const lists = [
  { title: 'Night drive', cloud: [0, 1, 2, 3, 4, 5, 6, 1], partner: [0, 7, 9] },
  { title: 'Deep cuts', cloud: [5, 7, 8, 3, 2], partner: [5, 7, 8, 3, 1] },
  { title: 'Morning radio', cloud: [1, 2, 6, 9], partner: [2, 0, 3, 4] },
]
const urn = (i: number) => 'soundcloud:playlists:' + (600 + i)
export async function readFixtures() {
  const read = async (url: URL) => {
    if (url.pathname === '/me/playlists')
      return Response.json({
        collection: lists.map((list, i) => ({
          urn: urn(i),
          title: list.title,
          track_count: list.cloud.length,
        })),
      })
    const index = lists.findIndex((_, i) => url.pathname === '/playlists/' + urn(i) + '/tracks')
    if (index < 0 && url.pathname !== '/playlists/soundcloud:playlists:999/tracks')
      return new Response(null, { status: 404 })
    const tracks = index < 0 ? cloud : lists[index]!.cloud.map((i) => cloud[i])
    const offset = Number(url.searchParams.get('offset'))
    const next = new URL(url)
    next.searchParams.set('offset', String(offset + 4))
    return Response.json({
      collection: tracks.slice(offset, offset + 4),
      next_href: offset + 4 < tracks.length ? next.href : null,
    })
  }
  const directory = await readSoundCloud(read)
  if (!directory.rows || directory.partial) throw Error('Incomplete playlist directory.')
  const tracks = await Promise.all(
    directory.rows.map(async (list) => cloudTracks(await readSoundCloud(read, list.urn), list.count)),
  )
  const uploads = cloudTracks(await readSoundCloud(read, 'soundcloud:playlists:999'), cloud.length)
  return { tracks, uploads, Spotify: catalog('Spotify'), 'Apple Music': catalog('Apple Music') }
}
export type Fixtures = Awaited<ReturnType<typeof readFixtures>>
export type Service = Partner | 'SoundCloud'
export function initialLists(data: Fixtures, index: number): Record<Service, Track[]> {
  const ids = lists[index]!.partner
  return {
    SoundCloud: data.tracks[index]!,
    Spotify: ids.map((i) => data.Spotify[i]!),
    'Apple Music': ids.map((i) => data['Apple Music'][i]!),
  }
}
export function preview(
  data: Fixtures,
  playlists: Record<Service, Track[]>,
  from: Service,
  to: Service,
  choices: Record<string, string>,
) {
  const existing = new Set(playlists[to].map((t) => t.id))
  const catalog = to === 'SoundCloud' ? data.uploads : data[to]
  const destination = catalog.map((t) => ({ ...t, inPlaylist: existing.has(t.id) }))
  return planCloudSync(
    { name: 'Sample', scope: ['demo', from, to, 'US'], source: playlists[from], destination },
    choices,
  )
}

// Append the selected destination entries, never the source objects.
export function simulate(
  data: Fixtures,
  playlists: Record<Service, Track[]>,
  from: Service,
  to: Service,
  choices: Record<string, string>,
) {
  const rows = preview(data, playlists, from, to, choices)
  const picks = rows.flatMap((row) => (row.state === 'add' && row.pick ? [row.pick] : []))
  const updated = { ...playlists, [to]: [...playlists[to], ...picks] }
  return { updated, added: picks.length }
}
