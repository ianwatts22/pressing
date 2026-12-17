import { z } from 'zod'
import { retryAfterMs } from './operations'
import type { SoundCloudResult, SoundCloudRow } from './soundcloud'

export const api = 'https://api.soundcloud.com'
const playlist = /^soundcloud:playlists:\d+$/

export function failure(response: Response): SoundCloudResult {
  if (response.status === 429)
    return { error: 'SoundCloud asked us to wait.', retryAt: Date.now() + (retryAfterMs(response) ?? 60000) }
  if ([400, 401].includes(response.status))
    return { error: 'Reconnect SoundCloud to continue.', reconnect: true }
  if (response.status === 403) return { error: 'SoundCloud declined access.' }
  return { error: 'SoundCloud didn’t respond as expected. Try again later.' }
}

const item = z.object({
  urn: z.string(),
  title: z.string().trim().min(1),
  track_count: z.number().int().nonnegative().nullish(),
  isrc: z.string().nullish(),
  duration: z.number().nonnegative().nullish(),
  access: z.string().nullish(),
  metadata_artist: z.string().nullish(),
  user: z.object({ username: z.string().nullish() }).nullish(),
})
const page = z.object({ collection: z.array(z.unknown()), next_href: z.string().nullish() })

export async function readSoundCloud(
  request: (url: URL, signal: AbortSignal) => Promise<Response>,
  urn?: string,
): Promise<SoundCloudResult> {
  if (urn !== undefined && !playlist.test(urn)) return { error: 'Choose a SoundCloud playlist.' }
  const path = urn ? '/playlists/' + urn + '/tracks' : '/me/playlists'
  let url = new URL(path, api)
  url.searchParams.set('linked_partitioning', 'true')
  if (!urn) {
    url.searchParams.set('show_tracks', 'false')
    url.searchParams.set('limit', '200')
  }
  const rows: SoundCloudRow[] = []
  const seen = new Set<string>()
  const signal = AbortSignal.timeout(25000)
  let partial = false
  while (seen.size < 5 && !seen.has(url.href)) {
    if (url.origin !== api || decodeURIComponent(url.pathname) !== path || url.username || url.password)
      return { error: 'SoundCloud sent an unexpected page.' }
    seen.add(url.href)
    const res = await request(url, signal)
    if (!res.ok) return failure(res)
    const data = page.parse(await res.json())
    for (const entry of data.collection) {
      const row = item.safeParse(entry).data
      if (!row || !(urn ? /^soundcloud:tracks:\d+$/ : playlist).test(row.urn)) {
        partial = true
        continue
      }
      const { title } = row
      const artist = row.metadata_artist?.trim()
      const uploader = row.user?.username?.trim()
      rows.push({
        urn: row.urn,
        title,
        ...(urn && artist ? { artist } : {}),
        ...(urn && uploader ? { uploader } : {}),
        ...(urn && row.duration ? { duration: row.duration } : {}),
        ...(urn && row.isrc ? { isrc: row.isrc } : {}),
        ...(urn && row.access ? { access: row.access } : {}),
        ...(!urn && row.track_count != null ? { count: row.track_count } : {}),
      })
    }
    if (!data.next_href) return { rows, partial }
    url = new URL(data.next_href, api)
  }
  return { rows, partial: true }
}
