'use node'
import { createHash } from 'node:crypto'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { assess, type Source } from '../engine/setEvidence'
import { discover } from '../engine/exaSearch'
import type { Sheet } from './djData'
import type { VideoCredits } from '../engine/youtubeCredits'

// Only the private launcher can call this action. Keep third-party excerpts out of storage.
export const lookup = internalAction({
  args: { videoId: v.string() },
  returns: v.string(),
  handler: async (ctx, { videoId }): Promise<string> => {
    if (!/^[\w-]{11}$/.test(videoId)) throw Error('Invalid video ID')
    const slot = await ctx.runMutation(internal.djData.reserve, { videoId })
    if (slot.cached) {
      const cached: VideoCredits = JSON.parse(slot.cached)
      if (cached.text) return slot.cached
      // Empty results allow a third-party fallback. Recheck visibility before forwarding.
      const fresh = await ctx.runAction(internal.youtube.credits, { videoId })
      if (!fresh.title || fresh.status === 'notPublic' || fresh.status === 'unavailable' || fresh.text)
        return JSON.stringify(fresh)
      return slot.cached
    }
    if (!slot.id) return JSON.stringify({ status: 'unavailable' })
    const video: VideoCredits = await ctx.runAction(internal.youtube.credits, { videoId })
    if (!video.title || video.status === 'notPublic' || video.status === 'unavailable')
      return JSON.stringify(video)
    let sources: Source[] = []
    let discovery: 'disabled' | 'unavailable' | 'available' = 'disabled'
    if (process.env.DJ_EXA_DISABLED !== 'true') {
      try {
        sources = await discover(videoId)
        discovery = 'available'
      } catch {
        discovery = 'unavailable'
      }
    }
    const best = video.text
      ? undefined
      : sources.filter((s) => s.text).sort((a, b) => b.text.split('\n').length - a.text.split('\n').length)[0]
    const text = video.text || best?.text || ''
    const analysis = assess(
      text,
      sources.filter((s) => s !== best),
      video.duration ?? 0,
    )
    const revision = createHash('sha256')
      .update(JSON.stringify([slot.id, videoId, video.duration, text, analysis]))
      .digest('hex')
    const links = (best ? [best, ...sources.filter((s) => s !== best)] : sources).map(({ url, title }) => ({
      url,
      title,
    }))
    const sheet: Sheet = {
      base: {
        ...video,
        ...(best ? { status: 'discovery' as const, text } : {}),
        evidence: {
          videoId,
          revision,
          discovery,
          links,
          distinctLists: analysis.distinctLists,
          recovery: analysis.recovery,
          checks: [],
          verdicts: [],
          cached: false,
        },
      },
      analysis,
      reports: [],
      observations: [],
    }
    return ctx.runMutation(internal.djData.save, {
      id: slot.id,
      revision,
      sheet: JSON.stringify(sheet),
      partial: discovery === 'unavailable' || video.status === 'commentsUnavailable',
    })
  },
})
