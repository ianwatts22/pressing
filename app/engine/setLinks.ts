import { z } from 'zod'
import { previewDjSet } from './djTracklist'

// Only send canonical public media URLs. Never forward query parameters or secret links.
export function setLink(input: string) {
  const url = URL.parse(input.trim())
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return
  const host = url.hostname.replace(/^www\./, '')
  const path = url.pathname
  if (
    host === 'soundcloud.com' &&
    /^\/[\w-]+\/[\w-]+\/?$/.test(path) &&
    !url.searchParams.has('secret_token')
  )
    return 'https://soundcloud.com' + path.replace(/\/$/, '')
  const id =
    host === 'youtu.be'
      ? path.slice(1)
      : ['youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(host)
        ? path === '/watch'
          ? url.searchParams.get('v')
          : path.match(/^\/live\/([\w-]+)$/)?.[1]
        : undefined
  if (id && /^[\w-]{11}$/.test(id)) return 'https://www.youtube.com/watch?v=' + id
}
export function cueTime(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
export function cueUrl(input: string, seconds: number) {
  const link = setLink(input)
  if (!link || !Number.isSafeInteger(seconds) || seconds < 0) return
  return link.includes('youtube.com/') ? link + '&t=' + seconds + 's' : link + '#t=' + cueTime(seconds)
}

const credit = z.string().max(500).nullish()
const response = z.object({
  found: z.literal(true),
  run_id: z.uuid(),
  title: z.string().max(500),
  tracks: z
    .array(z.object({ start: z.number().nonnegative().max(59999), artist: credit, title: credit }))
    .max(500),
})
export function readSet(data: unknown) {
  const result = response.parse(data)
  const clean = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim() || 'ID'
  return {
    byline: 'https://ryser.id/s/' + result.run_id,
    title: result.title,
    ...previewDjSet(
      result.tracks
        .map((t) => cueTime(Math.floor(t.start)) + ' ' + clean(t.artist) + ' – ' + clean(t.title))
        .join('\n'),
    ),
  }
}
export async function lookupSet(input: string, signal: AbortSignal) {
  const link = setLink(input)
  if (!link) throw Error('Use a public YouTube video or SoundCloud track link.')
  const res = await fetch('https://ryser.id/api/public/tracklist?url=' + encodeURIComponent(link), {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  })
  if (!res.ok) throw Error('Set lookup unavailable.')
  const data = await res.json()
  if (data?.found === false) return null
  return readSet(data)
}
