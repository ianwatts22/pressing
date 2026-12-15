import { useEffect, useMemo, useRef, useState } from 'react'
import {
  cleanupImpact,
  editionDuplicates,
  planConsolidation,
  previewRatingChange,
  ratingEdits,
} from '../../engine/consolidate'
import { applePlaylists, appleTracks, createReadSession } from '../../engine/readers'
import { isCompilation } from '../../engine/matcher'
import { editionName } from '../../engine/editions'
import { playlistImpact, playlistUsage, suggestedKeeper } from '../../engine/consolidatePreferences'
import { useEditionSettings } from './EditionSettings'
import type { Track } from '../../engine/types'
import type { Summary } from './main'
import './cleanupImpact.css'

type Collection = NonNullable<Summary['playlist']>
function rating(track: Track) {
  return track.explicit === null ? 'Unrated' : track.explicit ? 'Explicit' : 'Non-explicit'
}

export function Cleanup({
  data,
  user,
  developer,
  editionPreview = false,
}: {
  data: Summary
  user: string
  developer: string
  editionPreview?: boolean
}) {
  const duplicates = useMemo(
    () =>
      editionPreview && data.savedSongs
        ? editionDuplicates(data.savedSongs)
        : data.report.duplicates
            .filter((g) => g.scope === 'library' && g.kind === 'sameRecording')
            .map((g) => g.tracks),
    [data.report.duplicates, data.savedSongs, editionPreview],
  )
  const settings = useEditionSettings()
  const comparisons = useMemo(
    () => (editionPreview && data.savedSongs ? ratingEdits(data.savedSongs) : []),
    [data.savedSongs, editionPreview],
  )
  const edits = settings.compareExplicit ? comparisons : []
  const [reviewEdits, setReviewEdits] = useState(!duplicates.length)
  const ratingReview = !!edits.length && (reviewEdits || !duplicates.length)
  const groups = ratingReview ? edits : duplicates
  const [selected, select] = useState(0)
  const [choices, choose] = useState(() => new Map<Track[], string>())
  const [all, setAll] = useState<Collection[]>()
  const [progress, status] = useState('')
  const [error, fail] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const lists = useMemo(() => all ?? (data.playlist ? [data.playlist] : []), [all, data.playlist])
  const counts = useMemo(() => playlistUsage(lists), [lists])
  const repeatedIds = useMemo(
    () =>
      new Set(
        data.report.duplicates
          .filter((g) => g.scope === 'library' && g.kind === 'sameId')
          .map((g) => g.tracks[0]!.id),
      ),
    [data.report.duplicates],
  )
  const libraryComplete = !data.skips[1] && !data.libraryDegraded
  const summary = useMemo(() => {
    if (!editionPreview || !all) return null
    return cleanupImpact(
      duplicates.map((group) => ({
        group,
        keepId: choices.get(group) ?? suggestedKeeper(group, settings.priority, counts).id,
        repeated: group.some((t) => repeatedIds.has(t.id)),
      })),
      all,
      libraryComplete,
    )
  }, [editionPreview, all, libraryComplete, duplicates, choices, settings.priority, counts, repeatedIds])
  const index = groups[selected] ? selected : 0
  const tracks = groups[index]
  if (!tracks) return null
  const options = ratingReview ? tracks.filter((t) => t.explicit) : tracks
  const suggested = editionPreview
    ? suggestedKeeper(options, settings.priority, counts)
    : (tracks.find((t) => !isCompilation(t)) ?? tracks[0]!)
  const keep = options.find((t) => t.id === choices.get(tracks)) ?? suggested
  const repeated = tracks.some((t) => repeatedIds.has(t.id))
  const canRecommend =
    editionPreview &&
    (ratingReview || planConsolidation(tracks, suggested.id, [], true, repeated, true).replaceIds.length > 0)
  const plan = ratingReview
    ? previewRatingChange(tracks, keep.id, lists, !!all, repeated)
    : planConsolidation(tracks, keep.id, lists, !!all, repeated, editionPreview)
  if (!libraryComplete) {
    plan.blockers.push('Some saved songs could not be verified.')
    plan.replaceIds = []
  }
  if (!ratingReview && summary?.held.has(index) && !plan.blockers.length) {
    plan.blockers.push('This release shares an ID with another duplicate group.')
    plan.replaceIds = []
  }
  const impact =
    editionPreview && !repeated
      ? playlistImpact(plan, keep.id, lists)
      : plan.changes.map((change) => ({ ...change, kept: 0 }))
  async function inspect() {
    const controller = new AbortController()
    active.current = controller
    const session = createReadSession(controller.signal)
    fail('')
    status('Finding Apple playlists…')
    try {
      const names = await applePlaylists(developer, user, session, true)
      if (!names.length) throw Error('No Apple playlists were returned.')
      const snapshots: Collection[] = []
      let index = 0
      async function load() {
        while (index < names.length) {
          const list = names[index++]!
          const result = await appleTracks(developer, user, list.id, () => {}, session)
          controller.signal.throwIfAborted()
          snapshots.push({ ...list, ...result })
          status('Checked ' + snapshots.length + ' of ' + names.length + ' playlists')
        }
      }
      await Promise.all([load(), load()])
      controller.signal.throwIfAborted()
      setAll(snapshots.sort((a, b) => a.name.localeCompare(b.name)))
    } catch {
      if (!controller.signal.aborted) fail('Couldn’t verify every playlist. No changes made.')
      controller.abort()
    } finally {
      active.current = null
      status('')
    }
  }
  return (
    <details className="cleanup">
      <summary>
        Preview cleanup · {duplicates.length.toLocaleString()} possible duplicate{' '}
        {duplicates.length === 1 ? 'group' : 'groups'}
        {edits.length > 0 && ' · ' + edits.length.toLocaleString() + ' rating comparisons'}
      </summary>
      {edits.length > 0 && duplicates.length > 0 && (
        <div className="actions">
          {[false, true].map((mode) => (
            <button
              key={String(mode)}
              aria-pressed={mode === ratingReview}
              onClick={() => {
                setReviewEdits(mode)
                select(0)
              }}
            >
              {mode ? 'Clean vs explicit' : 'Duplicate recordings'}
            </button>
          ))}
        </div>
      )}
      {ratingReview ? (
        <p>
          <b>Different edits · review only.</b> Switching to explicit can change lyrics.
        </p>
      ) : summary ? (
        <dl
          className="cleanupImpact"
          aria-label="Duplicate preview across checked playlists"
          aria-live="polite"
        >
          <div>
            <dt>Extra copies</dt>
            <dd>{summary.copies.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Playlists affected</dt>
            <dd>{summary.playlists.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Slots to update</dt>
            <dd>{summary.slots.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Groups held</dt>
            <dd>{summary.held.size.toLocaleString()}</dd>
          </div>
        </dl>
      ) : (
        <p>
          {editionPreview && all
            ? 'Incomplete scan. Cleanup totals are unavailable.'
            : 'Preview only. Your library stays unchanged.'}
        </p>
      )}
      <label>
        Recording
        <select value={index} onChange={(e) => select(Number(e.target.value))}>
          {groups.map((g, i) => (
            <option key={i} value={i}>
              {g[0]!.artist} · {g[0]!.title}
              {!ratingReview && summary?.held.has(i) && ' · Held'}
            </option>
          ))}
        </select>
      </label>
      {ratingReview &&
        tracks
          .filter((t) => !t.explicit)
          .map((t) => (
            <small key={t.id}>
              Non-explicit · {t.album} · {editionName(t)}
            </small>
          ))}
      {!ratingReview && canRecommend && !isCompilation(keep) && (
        <p className="cleanupReleases">
          {tracks
            .filter((t) => t.id !== keep.id)
            .map((t) => t.album || 'Unknown album')
            .join(' · ')}{' '}
          → <b>{keep.album || 'Unknown album'}</b>
        </p>
      )}
      <label>
        {ratingReview ? 'Explicit release to compare' : 'Release to keep'}
        <select value={keep.id} onChange={(e) => choose(new Map(choices).set(tracks, e.target.value))}>
          {options.map((t) => (
            <option key={t.id} value={t.id}>
              {t.album || 'Unknown album'} · {editionPreview && rating(t) + ' · ' + editionName(t) + ' · '}
              {t.id}
              {canRecommend && suggested.id === t.id && ' · Preferred'}
            </option>
          ))}
        </select>
      </label>
      <p>
        {all
          ? all.length + ' accessible playlists checked.'
          : data.playlist
            ? 'Only “' + data.playlist.name + '” checked.'
            : 'No playlist checked yet.'}{' '}
        Replacements keep the same positions, including repeats.
      </p>
      {editionPreview && (
        <p>Play counts and dates added may stay with the old copy. Nothing changes in this preview.</p>
      )}
      {impact.map((c) => (
        <p key={c.id}>
          <b>{c.name}</b> ·{' '}
          {c.positions.length > 0 && (
            <>
              {ratingReview ? 'Would become explicit at' : 'Would replace'}{' '}
              {c.positions.length === 1 ? 'entry' : 'entries'} {c.positions.join(', ')}.{' '}
            </>
          )}
          {c.kept > 0 && <>Already uses this release {c.kept === 1 ? 'once' : c.kept + ' times'}.</>}
        </p>
      ))}
      {plan.blockers.map((reason, i) => (
        <small key={i}>{reason}</small>
      ))}
      {!plan.blockers.length && !plan.changes.length && (
        <p>No replacements needed in the checked playlists.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {!all && (
        <div className="actions">
          {progress ? (
            <>
              <span role="status">{progress}</span>
              <button onClick={() => active.current?.abort()}>Stop check</button>
            </>
          ) : (
            <button onClick={inspect}>Check all Apple playlists</button>
          )}
        </div>
      )}
    </details>
  )
}
