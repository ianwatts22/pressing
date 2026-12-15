import { timestampedCredits } from './youtubeCredits'

type Hit = { url: string; title: string; text: string }

function sourceFor(videoId: string, raw: string, excerpt: string) {
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return
  const host = url.hostname.replace(/^www\./, '')
  const path = url.pathname.replace(/\/$/, '')
  if (host === '1001tracklists.com' && /^\/tracklist\/[\w-]+\/[\w-]+\.html$/i.test(path)) {
    // Event slugs aren't recording IDs. Surface a review link only for a single matching video.
    const videos = Array.from(
      excerpt.matchAll(
        /https:\/\/(?:www\.)?(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/))([\w-]+)(?=[\s?&#)]|$)/g,
      ),
      (m) => m[1],
    )
    if (videos.length && videos.every((id) => id === videoId))
      return { host, url: 'https://www.' + host + path }
    return
  }
  const youtube = '/tracklist/youtube/' + videoId
  if (
    (host === 'setlist.id' && path === youtube) ||
    (host === 'dancefloor.fm' && path === '/en/set/' + videoId) ||
    (host === 'traklista.com' && path === '/video/' + videoId) ||
    (host === 'trackid.ninja' &&
      (path === youtube ||
        (path.startsWith(youtube + '/') && /^[\w-]+$/.test(path.slice(youtube.length + 1)))))
  )
    return { host, url: 'https://' + host + path }
}

const link = /https?:|www\.|\/\/|\w+:\/|\]\(|<[^>]*>|@|\b[\w.-]+\.[a-z]{2,}\//i
const time = /^\d{1,3}:\d\d(?::\d\d)?$/

function completeLines(text: string, limit: number) {
  if (text.length <= limit) return text
  return text.slice(0, Math.max(0, text.lastIndexOf('\n', limit)))
}

function credits(host: string, text: string) {
  const rows = completeLines(text, 36000)
    .split(/[\r\n]+/)
    .map((row) => row.trim())
    .filter(Boolean)
  const lines = rows.map(() => '')
  for (let i = 0; i < rows.length; i++) {
    let row = rows[i]!
    if (row.length > 1500) continue
    // Pair split artist/title lines only inside one explicitly bounded cue.
    if (host === 'dancefloor.fm' && time.test(row)) {
      const footer = 'Track options at ' + row
      if (rows[i + 2] === footer) row += ' ' + rows[i + 1]
      else if (rows[i + 3] === footer) {
        const artist = rows[i + 1]!
        const title = rows[i + 2]!
        if (link.test(artist) || link.test(title) || /\s[-–—]\s/.test(artist)) continue
        row += ' ' + artist + ' – ' + title
      } else continue
    } else if (host === 'trackid.ninja') {
      // The remainder repeats the credit, votes and end time. Suggestions stay unverified.
      const play = row.match(/^Play from (\d{1,3}:\d\d(?::\d\d)?):\s+(.+?)\s+·\s+/i)
      if (!play) continue
      row = play[1] + ' ' + play[2]
    }
    row = row.replace(/\s+(?:[-–—|]\s+)?https?:\/\/\S+$/i, '').trim()
    if (link.test(row) || /(?:\.{3}|…)$|\b(?:Jump to|Track options at|Play from)\b/i.test(row)) continue
    if (row.match(/\d{1,3}:\d\d(?::\d\d)?/g)?.length !== 1 && !/^w\/\s+/i.test(row)) continue
    lines[i] = row
  }
  return timestampedCredits(completeLines(lines.join('\n'), 18000))?.text ?? ''
}

// Matching a video URL establishes provenance only. Never stitch separate excerpts together.
export function parseExa(videoId: string, hits: Hit[]): Hit[] {
  if (!/^[\w-]{11}$/.test(videoId)) return []
  const results = new Map<string, Hit>()
  for (const hit of hits) {
    const source = sourceFor(videoId, hit.url, hit.text)
    if (!source) continue
    const { host, url } = source
    const previous = results.get(host)
    if (previous?.text) continue
    const text = host === '1001tracklists.com' ? '' : credits(host, hit.text)
    if (previous && !text) continue
    const label = hit.title.replace(/\s+/g, ' ').trim().slice(0, 180)
    const title = !label || link.test(label) ? host : label
    results.set(host, { url, title, text })
  }
  return [...results.values()]
}
