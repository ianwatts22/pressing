'use node'
import { createHash } from 'node:crypto'
import { publicGrantKey, seal, unseal } from '../engine/privateGrant'
import { v } from 'convex/values'
import { z } from 'zod'
import { internalAction } from './_generated/server'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { signDeveloperToken } from './musicKit'
import { sharedTracks, enrichSharedTracks } from '../engine/readers'
import { suggestAlbum } from '../decisions/independent'
import { relatedCodes, recordingEvidence } from '../engine/catalogEvidence'
import type { ReleaseAdvice } from '../engine/reviewMatch'
import { checkAdditions, spotifySnapshot, linkedRecording } from '../engine/spotifySync'
import { governSearch, SearchPaused } from '../engine/searchGate'
import { matchNewTracks } from '../engine/sync'
import { retryDelay } from '../engine/operations'
import { beginRequest, monitorSync, quotaExceeded } from '../engine/syncDiagnostics'
import { reconcile } from './dialData'
import { coveredRepeats } from '../engine/pairSync'
import { coveredPositions } from '../engine/coverage'
import { code, identity, words } from '../engine/matcher'
import type { Track } from '../engine/types'

// Bump only when new matching evidence can resolve previously held songs.
const matcherRevision = 2
const digest = (input: string) => createHash('sha256').update(input).digest('hex')
const ids = (rows: Track[]) => rows.map((t) => digest(t.id))
const credentials = z.object({
  client: z.string().min(1).max(128),
  refresh: z.string().min(1).max(8192),
})
const stage = z.object({
  binding: z.string(),
  review: z
    .object({
      scope: z.string(),
      searches: z.array(
        z.tuple([
          z.string(),
          z.array(z.custom<Track>((value) => !!value && typeof value === 'object' && 'id' in value)),
        ]),
      ),
    })
    .optional(),
  picks: z.array(z.object({ id: z.string(), isrc: z.string(), available: z.literal(true) })).max(100),
})
export const publicKey = internalAction({
  args: {},
  returns: v.string(),
  handler: async () => publicGrantKey(),
})

class Reconnect extends Error {}
class Limited extends Error {}
async function spotifyPost(
  signal: AbortSignal,
  endpoint: 'token' | 'append',
  url: string,
  init: RequestInit,
) {
  const incident = beginRequest(signal, 'Spotify', endpoint)
  const res = await fetch(url, init).catch((error) => {
    incident?.(null, 'network')
    throw error
  })
  if (res.status === 429) {
    const delay = retryDelay(res, endpoint === 'token' ? 60000 : 30000)
    incident?.(res, (await quotaExceeded(res)) ? 'quota' : 'rate_limit', delay)
    if (endpoint === 'token') throw new Limited()
  } else if (!res.ok) {
    incident?.(res, res.status >= 500 ? 'server' : [401, 403].includes(res.status) ? 'denied' : 'invalid')
  }
  return res
}

async function refresh(box: string, signal: AbortSignal) {
  const grant = credentials.parse(unseal(box))
  const res = await spotifyPost(signal, 'token', 'https://accounts.spotify.com/api/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: grant.refresh,
      client_id: grant.client,
    }),
  })
  if (res.status >= 500) throw Error('Spotify unavailable')
  if (!res.ok) throw new Reconnect()
  const data = await res.json()
  if (
    typeof data.access_token !== 'string' ||
    !data.access_token ||
    (data.scope && !data.scope.split(' ').includes('playlist-modify-public'))
  )
    throw new Reconnect()
  return {
    token: data.access_token as string,
    grant: data.refresh_token ? seal(credentials.parse({ ...grant, refresh: data.refresh_token })) : box,
  }
}

export const enroll = internalAction({
  args: {
    source: v.string(),
    market: v.string(),
    target: v.string(),
    fingerprint: v.string(),
    grant: v.string(),
  },
  returns: v.string(),
  handler: async (ctx, { source, market, target, fingerprint, grant }): Promise<string> => {
    if (!/^[a-zA-Z0-9]{22}$/.test(target) || grant.length > 20000) return 'invalid'
    const signal = AbortSignal.timeout(90000)
    try {
      const tracks = await sharedTracks(signDeveloperToken(false), market, source, signal)
      if (!tracks.length || digest(JSON.stringify(tracks.map((t) => t.id))) !== fingerprint)
        return 'different'
      const spotify = await refresh(grant, signal)
      const destination = await spotifySnapshot(spotify.token, signal, 'dial', target)
      if (!destination.ownerId || destination.id !== target || destination.skipped) return 'invalid'
      const saved = await ctx.runMutation(internal.daily.connect, {
        source,
        market,
        target,
        owner: destination.ownerId,
        grant: spotify.grant,
        seen: ids(tracks),
      })
      return saved ? 'connected' : 'conflict'
    } catch (e) {
      return e instanceof Reconnect ? 'reconnect' : e instanceof Limited ? 'cooldown' : 'unavailable'
    }
  },
})

export const run = internalAction({
  args: {
    id: v.id('dailySync'),
    generation: v.number(),
    manual: v.optional(v.boolean()),
    attempt: v.optional(v.number()),
    repair: v.optional(reconcile),
  },
  returns: v.null(),
  handler: async (ctx, { manual, repair, attempt, ...ticket }): Promise<null> => {
    const loaded: Doc<'dailySync'> | null = await ctx.runQuery(internal.daily.load, ticket)
    if (!loaded) return null
    const row = loaded
    const signal = AbortSignal.timeout(240000)
    let outcome = 'failed',
      retryAt = 0,
      added = 0,
      held = 0,
      seen: string[] | undefined
    let coverage: Doc<'dailySync'>['coverage']
    let preview: Doc<'dailySync'>['preview']
    const stats = monitorSync(signal)
    let budgetResetAt: number | undefined
    let staged: Doc<'dailySync'>['staged']
    const barcodes = !!(manual && repair?.review && repair.barcodes)
    governSearch(signal, {
      claim: () =>
        ctx.runMutation(internal.searchBudget.claim, {
          worker: true,
          barcodes: barcodes && !repair?.apply,
        }),
      block: (delayMs) => ctx.runMutation(internal.searchBudget.block, { delayMs }),
    })
    const mode = attempt
      ? 'recovery'
      : repair
        ? repair.apply
          ? 'apply'
          : 'preview'
        : manual
          ? 'manual'
          : 'daily'
    const checkpoint = async (change: { grant?: string; pending?: boolean }) => {
      if (
        !(await ctx.runMutation(internal.daily.checkpoint, {
          ...ticket,
          ...change,
        }))
      )
        throw Error('Inactive')
    }
    async function execute() {
      const dev = signDeveloperToken(false)
      const source = () => sharedTracks(dev, row.market, row.source, signal)
      const tracks = await source()
      if (!tracks.length) return 'changed'
      const previous = new Set(row.seen)
      const next = ids(tracks)
      const fresh = tracks.filter((_, i) => !previous.has(next[i]!))
      // Never transfer a hold to a different song after an Apple reorder.
      const prior =
        row.coverage?.apple === row.seen.length && row.seen.every((id, i) => next[i] === id)
          ? row.coverage
          : undefined
      const checked = new Set(prior?.recheck?.revision === matcherRevision ? prior.recheck.checked : [])
      const links = repair?.links === true
      if (repair?.barcodes && (!barcodes || links)) return 'stale'
      const scoped = links || barcodes
      const holds = new Set(
        repair?.apply
          ? row.preview?.positions
          : prior?.reasons
              .filter((g) => g.label !== 'Apple library and shared IDs differ')
              .flatMap((g) => g.positions),
      )
      if (scoped && (!repair?.review || !prior || !holds.size || holds.size > 20)) return 'stale'
      const assessments = new Map(prior?.assessments?.map((a) => [a.position, a]))
      const protectedPositions = new Set([...(prior?.excluded ?? []), ...(repair?.exclude ?? [])])
      if (scoped)
        for (const group of prior!.reasons) {
          if (group.label === 'Apple library and shared IDs differ')
            for (const n of group.positions) protectedPositions.add(n)
        }
      const waiting =
        !repair && !fresh.length && !row.preview && prior && !prior.planned
          ? prior.reasons
              .filter((g) => g.label !== 'Apple library and shared IDs differ')
              .sort(
                (a, b) =>
                  Number(b.label === 'Multiple matching editions') -
                  Number(a.label === 'Multiple matching editions'),
              )
              .flatMap((g) => g.positions)
              .filter((n) => !checked.has(n) && !protectedPositions.has(n))
          : []
      const quota = waiting.length ? await ctx.runQuery(internal.searchBudget.status, {}) : undefined
      const retry = new Set(waiting.slice(0, Math.min(15, quota?.remaining ?? 0)))
      if (!manual && !fresh.length && !retry.size) {
        seen = next
        held = prior?.reasons.reduce((n, g) => n + g.positions.length, 0) ?? 0
        return 'unchanged'
      }
      if (repair && row.seen.some((id, i) => next[i] !== id)) return 'stale'
      if (!repair && fresh.length > 25) return 'batch'
      if (fresh.length && row.seen.some((key) => !next.includes(key))) return 'changed'
      const fingerprint = (list: Track[]) =>
        JSON.stringify(
          list.map((t) => [identity(t), t.available, t.isSingle, t.releaseSlot, t.barcode, t.barcodeSlot]),
        )
      const before = fingerprint(tracks)
      const excluded = new Set(repair ? protectedPositions : [])
      const approved = repair?.apply ? row.preview : undefined
      if (attempt && !approved) return 'stale'
      if (
        repair?.review &&
        (next.length !== row.seen.length ||
          (repair.apply && (!approved?.checks || approved.snapshot !== repair.reviewedSnapshot)))
      )
        return 'stale'
      if (approved?.checks && !repair?.review) return 'stale'
      if (approved && row.coverage) {
        for (const group of row.coverage.reasons)
          for (const position of group.positions)
            if (!approved.positions.includes(position)) excluded.add(position)
      }
      if (repair?.positions) {
        const selected = new Set(repair.positions)
        if (
          !barcodes ||
          !selected.size ||
          selected.size !== repair.positions.length ||
          (!approved && repair.positions.some((n) => !holds.has(n) || protectedPositions.has(n))) ||
          approved?.positions.some((n) => !selected.has(n))
        )
          return 'stale'
        for (const n of holds) if (!selected.has(n)) excluded.add(n)
      }
      // A reviewed listing gets a fresh recording lookup. Its ID can veto the
      // result but never supply a candidate or select among multiple editions.
      const reviewedTrack = repair?.reviewedTrack
      if (reviewedTrack !== undefined) {
        const position = repair?.positions?.[0]
        const priorGrade = position && assessments.get(position)
        if (
          !barcodes ||
          !/^[a-zA-Z0-9]{22}$/.test(reviewedTrack) ||
          repair?.positions?.length !== 1 ||
          !position ||
          excluded.has(position) ||
          (!approved && (!priorGrade || priorGrade.recording < 95 || priorGrade.release >= 75))
        )
          return 'stale'
      }
      const batch = repair
        ? tracks.filter(
            (_, i) =>
              i < row.seen.length &&
              (!scoped || holds.has(i + 1)) &&
              !excluded.has(i + 1) &&
              (!approved || approved.positions.includes(i + 1)),
          )
        : retry.size
          ? tracks.filter((_, i) => retry.has(i + 1))
          : fresh
      const needed = new Set(batch)
      for (const t of tracks) if (!code(t) || !t.seconds) needed.add(t)
      await enrichSharedTracks([...needed], dev, row.market, signal)
      const spotify = await refresh(row.grant, signal)
      if (spotify.grant !== row.grant) await checkpoint({ grant: spotify.grant })
      const destination = async () => {
        const snapshot = await spotifySnapshot(spotify.token, signal, 'dial', row.target)
        if (snapshot.ownerId !== row.owner || snapshot.id !== row.target || snapshot.skipped)
          throw Error('Changed')
        return snapshot
      }
      const original = await destination()
      if (attempt && row.coverage && original.tracks.length !== row.coverage.spotify) return 'stale'
      const count = (list: Track[]) => list.reduce((sum, t) => sum + (t.seconds || 0), 0)
      const reasons = new Map<string, number[]>()
      function hold(position: number, label: string) {
        const positions = reasons.get(label) ?? []
        positions.push(position)
        reasons.set(label, positions)
      }
      const summarize = (destination: Track[], planned = 0) => {
        const present = coveredPositions(tracks, destination)
        const matched = present.length
        const repeats = coveredRepeats(tracks, present)
        return {
          at: Date.now(),
          apple: tracks.length,
          spotify: destination.length,
          matched,
          repeats,
          appleSeconds: count(tracks),
          spotifySeconds: count(destination),
          planned,
          ...(assessments.size ? { assessments: [...assessments.values()] } : {}),
          ...(protectedPositions.size ? { excluded: [...protectedPositions] } : {}),
          recheck: {
            revision: matcherRevision,
            checked: [...checked].filter((n) => !present.includes(n)),
          },
          reasons: [...reasons]
            .map(([label, positions]) => ({
              label,
              positions: positions.filter((n) => !present.includes(n) && !repeats.includes(n)),
            }))
            .filter((g) => g.positions.length),
        }
      }
      if (!repair && prior)
        for (const group of prior.reasons)
          for (const position of group.positions) if (!retry.has(position)) hold(position, group.label)
      if (repair)
        for (const position of excluded)
          hold(
            position,
            row.coverage?.reasons.find((r) => r.positions.includes(position))?.label ??
              'Apple library and shared IDs differ',
          )
      const present = coveredPositions(tracks, original.tracks)
      if (
        approved &&
        (JSON.stringify(present) !== JSON.stringify(approved.present) ||
          !row.coverage ||
          row.coverage.at !== approved.at ||
          Math.abs(count(original.tracks) - row.coverage.spotifySeconds) > 0.001)
      )
        return 'stale'
      // Bind the ten-minute handoff to the exact selected sources and destination.
      const binding = (selected: Track[]) =>
        digest(JSON.stringify([row.owner, row.target, row.market, row.source, selected, original.tracks]))
      const stagedPlan =
        (approved?.snapshot || repair?.review) && row.staged && row.staged.expires > Date.now()
          ? stage.parse(unseal(row.staged.box))
          : undefined
      const cached = approved && stagedPlan?.binding === binding(batch) ? stagedPlan.picks : undefined
      const scope = repair?.review ? digest(JSON.stringify([binding([]), before])) : undefined
      const reuse =
        (!reviewedTrack || approved) && scope && stagedPlan?.review?.scope === scope
          ? stagedPlan.review
          : undefined
      const reviewSearches = !repair || scope ? new Map(reuse?.searches) : undefined
      if (repair?.review && repair.apply && (!reuse || !cached)) return 'stale'
      let remaining = links ? 20 : 5
      const deadline = Date.now() + (links ? 150000 : 45000)
      async function fallback(t: Track): Promise<ReleaseAdvice> {
        if (remaining-- <= 0 || Date.now() > deadline) return { status: 'deferred' }
        const isrc = code(t)
        try {
          const refreshed = await ctx.runAction(internal.catalog.refresh, { isrc })
          if (refreshed.status !== 'updated' && refreshed.status !== 'cached')
            return { status: refreshed.status }
          const hit = await ctx.runQuery(internal.catalog.lookup, { isrc })
          const entry = recordingEvidence(t, hit)
          if (!entry) return { status: 'uncorroborated' }
          const advice = await suggestAlbum(entry, process.env.GEMINI_API_KEY ?? '')
          if (!links) return advice
          const title = words(t.album.replace(/\s+[-–—]\s+(single|ep)$/i, ''))
          const eligible = entry.releases
            .filter(
              (a) =>
                a.status === 'Official' &&
                !a.secondaryTypes.length &&
                (words(a.title) === title || words(a.title) === words(advice.album ?? '')),
            )
            .sort((a, b) => Number(words(b.title) === title) - Number(words(a.title) === title))
          for (const album of eligible.slice(0, 2)) {
            const slots = entry.recording.tracks.filter((x) => x.releaseId === album.mbid)
            if (slots.length !== 1) continue
            const id = await ctx.runAction(internal.catalog.spotifyAlbum, { releaseId: album.mbid })
            if (!id) continue
            const slot = slots[0]!
            const linked = await linkedRecording(spotify.token, signal, id, slot.disc, slot.position)
            if (linked && code(linked) === isrc)
              return { ...advice, linked, status: advice.status + ' · linked' }
          }
          return { ...advice, status: advice.status + ' · no link' }
        } catch (error) {
          signal.throwIfAborted()
          if (stats.retryAt || stats.denied || error instanceof SearchPaused) throw error
          return { status: 'unavailable' }
        }
      }
      const changes = cached
        ? []
        : await matchNewTracks(batch, original, spotify.token, signal, undefined, undefined, {
            reviewSearches,
            linksOnly: links,
            allowOtherRelease: barcodes && !!repair?.positions,
            alternateCodes:
              barcodes && !reviewedTrack
                ? async (source) => {
                    const isrc = code(source)
                    const hit = await ctx.runQuery(internal.catalog.lookup, {
                      isrc,
                    })
                    return relatedCodes(source, recordingEvidence(source, hit))
                  }
                : undefined,
            fallback: reviewSearches ? fallback : undefined,
            assess: (source, { recording, release }, evidence) => {
              const position = tracks.indexOf(source) + 1
              assessments.set(position, { position, recording, release, evidence })
            },
            conserve: !!approved && !approved.snapshot,
            pausePreview:
              (repair && !repair.apply) || retry.size
                ? (until) => {
                    budgetResetAt = until
                  }
                : undefined,
          })
      for (const c of changes) {
        const position = tracks.indexOf(c.source) + 1
        if (!scoped && c.status === 'review' && !c.deferred && (!repair || repair.review))
          checked.add(position)
        if (c.status === 'review' || (scoped && c.pick)) {
          const originalReason = scoped && prior?.reasons.find((g) => g.positions.includes(position))?.label
          hold(position, originalReason || c.reason || 'Existing recording needs review')
        }
      }
      const picks = cached ?? changes.flatMap((c) => (c.pick ? [c.pick] : []))
      if (reviewedTrack && (picks.length !== 1 || picks[0]?.id !== reviewedTrack)) return 'stale'
      held = excluded.size + changes.filter((c) => c.status === 'review').length
      coverage = summarize(original.tracks, picks.length)
      if (repair) {
        if (repair.apply && !approved && picks.length) return 'stale'
        const positions = cached
          ? batch.map((t) => tracks.indexOf(t) + 1)
          : changes.flatMap((c) => (c.pick ? [tracks.indexOf(c.source) + 1] : []))
        const snapshot = digest(
          JSON.stringify([
            next.slice(0, row.seen.length),
            original.tracks.map((t) => t.id),
            picks.map((t) => t.id),
          ]),
        )
        if (
          approved &&
          ((approved.snapshot && approved.snapshot !== snapshot) ||
            JSON.stringify(approved.positions) !== JSON.stringify(positions))
        )
          return 'stale'
        preview = { at: coverage.at, positions, present, snapshot }
        if (!repair.apply) {
          if (repair.review)
            preview.checks = changes.flatMap((c) =>
              c.pick
                ? [
                    {
                      position: tracks.indexOf(c.source) + 1,
                      reason: c.reason ?? 'Verified by existing matcher',
                    },
                  ]
                : [],
            )
          if ((picks.length || reviewSearches?.size) && picks.length <= 100) {
            const handoff = stage.parse({
              ...(reviewSearches && scope ? { review: { scope, searches: [...reviewSearches] } } : {}),
              binding: binding(positions.map((n) => tracks[n - 1]!)),
              picks: picks.map(({ id, isrc, available }) => ({ id, isrc, available })),
            })
            let box = seal(handoff)
            if (box.length >= 250000 && handoff.review) {
              handoff.review.searches = []
              box = seal(handoff)
            }
            if (box.length < 250000)
              staged = { box, expires: reuse ? row.staged!.expires : Date.now() + 10 * 60 * 1000 }
          }
          if (scoped && !picks.length) preview = undefined
          return 'preview'
        }
      }
      if (
        attempt &&
        row.coverage &&
        (coverage.matched !== row.coverage.matched || picks.length > row.coverage.planned)
      )
        return 'changed'
      if (picks.length > 100) return 'batch'
      if (picks.length) {
        checkAdditions(original.tracks, picks)
        const [apple, current] = await Promise.all([source(), destination()])
        if (
          fingerprint(apple) !== before ||
          JSON.stringify(original.tracks.map(identity)) !== JSON.stringify(current.tracks.map(identity))
        )
          return 'changed'
        // Playlist responses can omit the album details used to resolve a tie.
        const selected = cached ? batch : changes.filter((c) => c.pick).map((c) => c.source)
        const detailed = selected.filter((t) => t.releaseSlot || t.barcodeSlot)
        if (detailed.length) {
          const updated = detailed.map((t) => apple[tracks.indexOf(t)]!)
          await enrichSharedTracks(updated, dev, row.market, signal)
          if (fingerprint(updated) !== fingerprint(detailed)) return 'changed'
        }
        await checkpoint({ pending: true })
        const response = await spotifyPost(
          signal,
          'append',
          'https://api.spotify.com/v1/playlists/' + row.target + '/items',
          {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
            headers: {
              Authorization: 'Bearer ' + spotify.token,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              uris: picks.map((t) => 'spotify:track:' + t.id),
            }),
          },
        ).catch((error) => {
          signal.throwIfAborted()
          if (!stats.incidents.some((i) => i.endpoint === 'append' && i.reason === 'network')) throw error
          return null
        })
        if (response && !response.ok && response.status < 500) {
          if ([401, 403, 429].includes(response.status)) await checkpoint({ pending: false })
          throw Error('Append declined')
        }
        // A lost response or a 5xx may still mean the append landed. Never POST again.
        const expected = [...original.tracks, ...picks].map((t) => t.id)
        const verify = async () => {
          const confirmed = await destination()
          coverage = summarize(confirmed.tracks)
          return JSON.stringify(confirmed.tracks.map((t) => t.id)) === JSON.stringify(expected)
        }
        if (!(await verify())) {
          await new Promise((resolve) => setTimeout(resolve, 1500))
          if (!(await verify())) throw Error('Unconfirmed')
        }
        added = picks.length
      }
      held = coverage.reasons.reduce((n, g) => n + g.positions.length, 0)
      if (!repair) seen = next
      return batch.length || repair ? 'verified' : 'unchanged'
    }
    try {
      outcome = await execute()
    } catch (error) {
      if (error instanceof SearchPaused && error.reason === 'budget') budgetResetAt = error.until
      retryAt = error instanceof SearchPaused && error.reason === 'provider' ? error.until : stats.retryAt
      outcome = budgetResetAt
        ? 'budget'
        : retryAt > Date.now()
          ? 'cooldown'
          : stats.denied || error instanceof Reconnect
            ? 'reconnect'
            : 'failed'
    }
    // A pre-write failure must not retire a hold or replace the last verified comparison.
    if (!repair && coverage?.planned) {
      coverage = undefined
      held = row.held
    }
    await ctx.runMutation(internal.daily.finish, {
      ...ticket,
      run: { requests: stats.requests, incidents: stats.incidents, at: Date.now(), mode, outcome },
      ...(seen ? { seen } : {}),
      ...(coverage && (outcome !== 'cooldown' || preview) ? { coverage } : {}),
      ...(preview && (outcome === 'preview' || outcome === 'cooldown') ? { preview } : {}),
      ...(repair?.apply && !repair.review && (outcome === 'cooldown' || outcome === 'budget')
        ? { retryRepair: repair, attempt }
        : {}),
      staged,
      budgetResetAt,
      added,
      held,
      retryAt,
      outcome,
    })
    return null
  },
})
