import { demo, type Batch, type Track } from '../engine'
import type { SavedLink } from './sharing'

export const services = ['Apple Music', 'Spotify', 'SoundCloud', 'YouTube Music']
export function searchUrl(service: string, track: Track) {
  const q = encodeURIComponent(track.artist + ' ' + track.title)
  switch (service) {
    case 'Spotify':
      return 'https://open.spotify.com/search/' + q
    case 'SoundCloud':
      return 'https://soundcloud.com/search/sounds?q=' + q
    case 'YouTube Music':
      return 'https://music.youtube.com/search?q=' + q
    default:
      return 'https://music.apple.com/us/search?term=' + q
  }
}

export function setDemo(): Batch {
  const data = demo()
  const source = [5, 9, 11, 2, 7, 8, 10].map((i, n) => ({
    ...data.source[i]!,
    time: ['00:00', '04:11', '08:20', '13:12', '16:36', '20:54', '24:33'][n]!,
  }))
  const destination = data.destination.map((t) => ({
    ...t,
    playlists: ['a5', 'a11', 'a2'].includes(t.id) ? ['Late night drive'] : [],
  }))
  return {
    ...data,
    source,
    destination,
    name: 'Sunset set',
    scope: ['demo-set', 'DJ set', 'Apple Music', 'US'],
  }
}

export function download(name: string, value: unknown) {
  const a = document.createElement('a')
  a.download = name + '.json'
  a.href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}

export const storedChoices = 'pressing.v2.choices'
export const storedLinks = 'pressing.v2.links'
export function load<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
export function saveLinks(links: SavedLink[]) {
  localStorage.setItem(storedLinks, JSON.stringify(links))
}
export const date = (time: number) =>
  new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
