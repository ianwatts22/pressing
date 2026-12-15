'use node'
import { v } from 'convex/values'
import { z } from 'zod'
import { internalAction } from './_generated/server'
import { timestampedCredits, type VideoCredits } from '../engine/youtubeCredits'

const video = z.object({
  items: z.array(
    z.object({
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
    title: v.optional(v.string()),
    text: v.optional(v.string()),
    commentId: v.optional(v.string()),
  }),
  handler: async (_, { videoId }): Promise<VideoCredits> => {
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
    try {
      const entry = video.parse(
        await read('videos', {
          id: videoId,
          part: 'snippet,status',
          fields: 'items(status/privacyStatus,snippet(title,description))',
        }),
      ).items[0]
      if (!entry || entry.status.privacyStatus !== 'public') return { status: 'notPublic' }
      title = entry.snippet.title
      const description = timestampedCredits(entry.snippet.description)
      if (description) return { status: 'description', title, text: description.text }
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
        ? { status: 'comment', title, text: best.text, commentId: best.id }
        : { status: 'empty', title }
    } catch {
      return title ? { status: 'commentsUnavailable', title } : { status: 'unavailable' }
    }
  },
})
