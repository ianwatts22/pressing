import type { VideoCredits } from './youtubeCredits'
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
  title: credit,
  tracks: z
    .array(z.object({ start: z.number().nonnegative().max(59999), artist: credit, title: credit }))
    .max(500),
})
export function readSet(data: unknown) {
  const result = response.parse(data)
  const clean = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim() || 'ID'
  return {
    byline: 'https://ryser.id/s/' + result.run_id,
    title: result.title?.trim(),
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
  if (!res.ok && res.status !== 404) throw Error('Set lookup unavailable.')
  const data = await res.json()
  if (data?.found === false) return null
  if (!res.ok) throw Error('Set lookup unavailable.')
  return readSet(data)
}

function tracklistSearch(title: string) {
  return (
    'https://www.google.com/search?q=' + encodeURIComponent('site:1001tracklists.com/tracklist/ ' + title)
  )
}

const evidenceSchema = z.object({
  videoId: z.string(),
  revision: z.string().min(1),
  expiresAt: z.number().int().nonnegative().max(8640000000000000).optional(),
  discovery: z.enum(['available', 'unavailable', 'disabled']),
  links: z.array(z.object({ url: z.string(), title: z.string() })),
  checks: z.array(
    z
      .object({
        start: z.number().nonnegative(),
        end: z.number(),
        reason: z.string(),
        exclude: z.array(z.number().nonnegative()).optional(),
      })
      .refine((check) => check.end > check.start),
  ),
  verdicts: z.array(
    z.object({
      start: z.number().nonnegative(),
      state: z.string(),
      suggestion: z.string().optional(),
      audioLead: z.string().optional(),
      audioCheck: z.enum(['miss', 'alternate', 'artistMismatch', 'partial']).optional(),
      url: z.string().optional(),
    }),
  ),
  cached: z.boolean(),
})

function readEvidence(raw: unknown, videoId: string) {
  const parsed = evidenceSchema.safeParse(raw)
  if (!parsed.success || parsed.data.videoId !== videoId) return
  const links = parsed.data.links.flatMap(({ url, title }, index) => {
    const source = URL.parse(url)
    if (!source || source.protocol !== 'https:' || source.port || source.username || source.password)
      return []
    return [{ url: source.href, title: title.trim() || source.hostname, host: source.hostname, index }]
  })
  const allowed = new Set(links.map((source) => source.url))
  const verdicts = parsed.data.verdicts.map(({ start, state, audioLead, audioCheck, suggestion, url }) => {
    const href = url && URL.parse(url)?.href
    return {
      start,
      state,
      audioLead: audioLead?.trim(),
      audioCheck,
      lead:
        suggestion?.trim() && href && allowed.has(href) ? { title: suggestion.trim(), url: href } : undefined,
    }
  })
  return { ...parsed.data, links, verdicts }
}

export type SetEvidence = NonNullable<ReturnType<typeof readEvidence>>

export async function findCredits(input: string, signal: AbortSignal) {
  const link = setLink(input)
  if (!link) throw Error('Not a supported public set')
  const videoId = new URL(link).searchParams.get('v')
  let reviewLinks: SetEvidence['links'] = []
  let label = link
  let notice = ''
  if (videoId) {
    const response = await fetch('/video-credits', {
      method: 'POST',
      headers: { 'X-Audit': 'local', 'Content-Type': 'text/plain' },
      body: videoId,
      signal: AbortSignal.any([signal, AbortSignal.timeout(46000)]),
    })
    if (!response.ok) throw Error('Video lookup unavailable')
    const video: VideoCredits = await response.json()
    if (video.status === 'notPublic')
      return { result: null, notice: 'Use a public video or paste a tracklist.' }
    if (video.status === 'unavailable' || !video.title)
      return { result: null, notice: 'Couldn’t verify a public video. Paste credits or try again later.' }
    label = video.title
    const evidence = readEvidence(video.evidence, videoId)
    if (
      video.text?.trim() &&
      (video.status === 'description' || video.status === 'comment' || video.status === 'discovery')
    ) {
      const byline =
        video.status === 'discovery'
          ? evidence?.links.find((source) => source.index === 0)?.url
          : video.commentId
            ? link + '&lc=' + encodeURIComponent(video.commentId)
            : link
      return {
        result: { ...previewDjSet(video.text), title: label, byline, source: video.status, evidence },
        notice: '',
        search: tracklistSearch(label),
      }
    }
    // The directory can return a different cue sheet. Only carry over reference links.
    reviewLinks = evidence?.links ?? []
    if (video.status === 'commentsUnavailable') notice = 'YouTube comments unavailable. '
  }
  signal.throwIfAborted()
  const match = await lookupSet(link, signal).catch(() => undefined)
  signal.throwIfAborted()
  const search = tracklistSearch(match?.title || label)
  if (!match?.cues.length)
    return {
      result: null,
      reviewLinks,
      search,
      notice: notice + (match === undefined ? 'Directory unavailable.' : 'No tracklist found.'),
    }
  return {
    result: { ...match, title: match.title || label, source: 'directory' as const, evidence: undefined },
    reviewLinks,
    notice,
    search,
  }
}

// The scanner needs timing and gaps only. Leave source credits in this tab.
export function scanHints(data: ReturnType<typeof previewDjSet>) {
  if (
    !data.counts.unknown ||
    data.cues.some(
      (c) =>
        c.startSeconds === null ||
        !c.layers.length ||
        c.layers.some((l) => !l.artist || !l.title) ||
        c.issues.some((i) => ['check_order', 'invalid_timestamp', 'orphan_layer', 'link'].includes(i)),
    )
  )
    return
  return data.cues
    .map((c) => {
      const t = c.startSeconds!
      const time =
        Math.floor(t / 3600) +
        ':' +
        String(Math.floor(t / 60) % 60).padStart(2, '0') +
        ':' +
        String(t % 60).padStart(2, '0')
      return time + (c.issues.includes('unknown') ? ' ID - ID' : ' Known - Track')
    })
    .join('\n')
}
