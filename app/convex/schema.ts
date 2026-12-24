import { pairDetails, receipt, snapshot } from './pairData'
import { maintenanceFields } from './maintenanceData'
import { storedCleanup } from './cleanupData'
import { coverage, plan, syncRun } from './dialData'
import { defineSchema, defineTable } from 'convex/server'
import { recording, release } from './catalogData'
import { v } from 'convex/values'

export const mode = v.union(v.literal('snapshot'), v.literal('sync'))

export default defineSchema({
  users: defineTable({
    ...maintenanceFields,
    tokenIdentifier: v.string(),
    cleanup: v.optional(storedCleanup),
    connectedTools: v.optional(v.boolean()),
    invitation: v.optional(
      v.object({
        client: v.string(),
        nonce: v.string(),
        expires: v.number(),
        until: v.number(),
        retryAt: v.number(),
        session: v.optional(
          v.object({ expires: v.number(), spotify: v.string(), apple: v.optional(v.string()) }),
        ),
        preview: v.optional(
          v.object({
            expires: v.number(),
            ticket: v.string(),
            sharedId: v.optional(v.string()),
            grant: v.string(),
            apple: v.string(),
            spotify: v.string(),
            label: v.string(),
            anchor: v.object({ apple: v.number(), spotify: v.number(), digest: v.string() }),
          }),
        ),
      }),
    ),
    scanAfter: v.optional(v.number()),
    appleRetryAt: v.optional(v.number()),
    nextRead: v.optional(v.number()),
    proposal: v.optional(
      v.object({
        ticket: v.string(),
        expires: v.number(),
        parent: v.id('playlistPairs'),
        sharedId: v.optional(v.string()),
        apple: v.string(),
        spotify: v.string(),
        label: v.string(),
        grant: v.string(),
        anchor: v.object({ apple: v.number(), spotify: v.number(), digest: v.string() }),
      }),
    ),
    syncs: v.optional(
      v.object({
        selfService: v.optional(v.boolean()),
        daily: v.optional(v.id('dailySync')),
        pair: v.id('playlistPairs'),
        pairName: v.string(),
      }),
    ),
  })
    .index('by_nextAudit', ['nextAudit'])
    .index('by_token', ['tokenIdentifier'])
    .index('by_cleanup', ['cleanup.purgeAt']),
  djSets: defineTable({
    videoId: v.string(),
    expires: v.number(),
    revision: v.string(),
    requests: v.number(),
    sheet: v.string(),
  }).index('by_video', ['videoId']),
  searchBudget: defineTable({ hits: v.array(v.number()), providerUntil: v.number() }),
  browserWrite: defineTable({ until: v.number() }),
  playlistPairs: defineTable({
    ...pairDetails,
    reviewedOrder: v.optional(v.string()),
    receipt: v.optional(receipt),
    snapshot: v.optional(snapshot),
    matcherRevision: v.optional(v.number()),
    lastManual: v.optional(v.number()),
    lastReport: v.optional(v.number()),
    manager: v.optional(v.id('users')),
    parent: v.optional(v.id('playlistPairs')),
    label: v.optional(v.string()),
    reservedUntil: v.optional(v.number()),
    waiting: v.optional(v.array(v.id('playlistPairs'))),
    apple: v.string(),
    spotify: v.string(),
    grant: v.string(),
    cadence: v.union(v.literal('daily'), v.literal('weekly'), v.literal('manual')),
    anchor: v.object({ apple: v.number(), spotify: v.number(), digest: v.string() }),
    phase: v.string(),
    due: v.number(),
    generation: v.number(),
    until: v.number(),
    checked: v.number(),
    addedApple: v.number(),
    addedSpotify: v.number(),
    held: v.number(),
    deferred: v.number(),
    cursor: v.optional(v.number()),
  })
    .index('by_parent', ['parent'])
    .index('by_due', ['due'])
    .index('by_apple', ['apple'])
    .index('by_spotify', ['spotify']),
  dailySync: defineTable({
    name: v.string(),
    source: v.string(),
    market: v.string(),
    target: v.string(),
    owner: v.string(),
    grant: v.string(),
    seen: v.array(v.string()),
    coverage: v.optional(coverage),
    preview: v.optional(plan),
    recentRuns: v.optional(v.array(syncRun)),
    enabled: v.boolean(),
    generation: v.number(),
    runningUntil: v.number(),
    retryAt: v.number(),
    budgetResetAt: v.optional(v.number()),
    staged: v.optional(v.object({ expires: v.number(), box: v.string() })),
    recoveryAt: v.optional(v.number()),
    recoveryJob: v.optional(v.id('_scheduled_functions')),
    pending: v.boolean(),
    checkedAt: v.number(),
    outcome: v.string(),
    added: v.number(),
    held: v.number(),
  }).index('by_target', ['target']),
  mbRecordings: defineTable({ ...recording.fields, fetchedAt: v.number() }).index('by_mbid', ['mbid']),
  mbReleases: defineTable({ ...release.fields, fetchedAt: v.number() }).index('by_mbid', ['mbid']),
  mbLookups: defineTable({
    isrc: v.string(),
    ids: v.array(v.string()),
    fetchedAt: v.number(),
    ambiguousAt: v.optional(v.number()),
  }).index('by_isrc', ['isrc']),
  mbThrottle: defineTable({ nextAt: v.number() }),
  releasePreferences: defineTable({ key: v.string(), choice: v.string(), expiresAt: v.number() }).index(
    'by_key',
    ['key'],
  ),
  shares: defineTable({
    mode,
    editDigest: v.string(),
    ciphertext: v.bytes(),
    revision: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
  }),
  publishLimit: defineTable({ bucket: v.number(), count: v.number() }).index('by_bucket', ['bucket']),
})
