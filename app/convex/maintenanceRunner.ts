'use node'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { grantSchema } from './pairRunner'
import { unseal } from '../engine/privateGrant'
import { libraryGroups, compilationReview } from '../engine/appleCleanup'
import { AppleReadLimited, appleTracks, createReadSession } from '../engine/readers'
import { scanSummary } from './maintenanceSummary'
import { signDeveloperToken } from './musicKit'

export const check = internalAction({
  args: { user: v.id('users') },
  returns: v.null(),
  handler: async (ctx, { user }): Promise<null> => {
    const lease = await ctx.runMutation(internal.maintenance.claim, { user })
    if (!lease) return null
    const { pair, until, grant } = lease
    let summary: ReturnType<typeof scanSummary> | undefined
    let retryAt: number | undefined
    try {
      const auth = grantSchema.parse(unseal(grant))
      if (auth.binding.apple !== lease.apple || auth.binding.spotify !== lease.spotify)
        throw Error('Connection changed')
      const session = createReadSession(AbortSignal.timeout(510000))
      // The weekly pass needs library membership only. Playlist safety and release searches stay on demand.
      const library = await appleTracks(signDeveloperToken(false), auth.user, null, () => {}, session)
      const { choices, recordingCheck } = libraryGroups(library.tracks)
      const duplicates = choices.filter((_, i) => recordingCheck && !recordingCheck.held.has(i))
      const entries = compilationReview(library.tracks, [], '')
      summary = scanSummary(pair, {
        recordingGroups: duplicates.length,
        compilationEntries: entries.length,
        skipped: library.skipped,
        degraded: library.degradedCatalog ?? 0,
        duplicateExamples: duplicates.map(({ group, keepId }) => ({
          keepId,
          other: group.filter((t) => t.id !== keepId),
        })),
        details: entries.map((t) => ({ fromId: t.source.id })),
      })
    } catch (e) {
      if (e instanceof AppleReadLimited) retryAt = Date.now() + e.retryAfterMs
    }
    await ctx.runMutation(internal.maintenance.finish, { user, pair, until, grant, summary, retryAt })
    return null
  },
})
