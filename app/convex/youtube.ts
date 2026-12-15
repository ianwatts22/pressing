'use node'
import { v } from 'convex/values'
import { z } from 'zod'
import { internalAction } from './_generated/server'
import { timestampedCredits } from '../engine/youtubeCredits'

const video = z.object({
  items: z.array(
    z.object({
      contentDetails: z.object({ duration: z.string() }).optional(),
      status: z.object({ privacyStatus: z.string() }),
      snippet: z.object({ title: z.string(), description: z.string() }),
    }),
  ),
})
const comment = z.object({
  snippet: z.object({
    topLevelComment: z.object({
      id: z.string().regex(/^[\w-]{1,160}$/),
      snippet: z.object({ textDisplay: z.string() }),
    }),
  }),
})

export const credits = internalAction({
  args: { videoId: v.string() },
  returns: v.object({
    status: v.union(
      v.literal('description'),
      v.literal('comment'),
      v.literal('empty'),
      v.literal('unavailable'),
      v.literal('commentsUnavailable'),
      v.literal('notPublic'),
    ),
    duration: v.optional(v.number()),
    title: v.optional(v.string()),
    text: v.optional(v.string()),
    commentId: v.optional(v.string()),
  }),
  handler: async (
    _,
    { videoId },
  ): Promise<{
    status: 'comment' | 'description' | 'empty' | 'unavailable' | 'notPublic' | 'commentsUnavailable'
    title?: string
    text?: string
    commentId?: string
    duration?: number
  }> => {
    const key = process.env.YOUTUBE_API_KEY
    if (!key || !/^[\w-]{11}$/.test(videoId)) return { status: 'unavailable' }
    async function read(endpoint: string, params: Record<string, string>) {
      const response = await fetch(
        'https://www.googleapis.com/youtube/v3/' + endpoint + '?' + new URLSearchParams(params),
        {
          headers: { 'X-Goog-Api-Key': key! },
          redirect: 'error',
          signal: AbortSignal.timeout(8500),
        },
      )
      if (!response.ok) throw Error('YouTube unavailable')
      return response.json()
    }
    let title: string | undefined
    let duration = 0
    try {
      const entry = video.parse(
        await read('videos', {
          id: videoId,
          part: 'snippet,status,contentDetails',
          fields: 'items(status/privacyStatus,contentDetails/duration,snippet(title,description))',
        }),
      ).items[0]
      if (!entry || entry.status.privacyStatus !== 'public') return { status: 'notPublic' }
      title = entry.snippet.title
      const d = entry.contentDetails?.duration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/)
      if (d) duration = Number(d[1] || 0) * 3600 + Number(d[2] || 0) * 60 + Number(d[3] || 0)
      const description = timestampedCredits(entry.snippet.description)
      if (description) return { status: 'description', title, duration, text: description.text }
      const page = z.object({ items: z.array(z.unknown()) }).parse(
        await read('commentThreads', {
          videoId,
          part: 'snippet',
          textFormat: 'plainText',
          order: 'relevance',
          maxResults: '100',
          fields: 'items(snippet/topLevelComment(id,snippet/textDisplay))',
        }),
      )
      let best: { text: string; known: number; id: string } | undefined
      for (const item of page.items) {
        const row = comment.safeParse(item).data?.snippet.topLevelComment
        if (!row) continue
        const list = timestampedCredits(row.snippet.textDisplay)
        if (list && (!best || list.known > best.known)) best = { ...list, id: row.id }
      }
      return best
        ? { status: 'comment', title, duration, text: best.text, commentId: best.id }
        : { status: 'empty', title, duration }
    } catch {
      return title ? { status: 'commentsUnavailable', title, duration } : { status: 'unavailable' }
    }
  },
})
