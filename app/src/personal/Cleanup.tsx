import { useEffect, useMemo, useRef, useState } from 'react'
import {
  editionDuplicates,
  planConsolidation,
  previewRatingChange,
  ratingEdits,
} from '../../engine/consolidate'
import { applePlaylists, appleTracks, createReadSession } from '../../engine/readers'
import { isCompilation } from '../../engine/matcher'
import { preferredCopy, editionName } from '../../engine/editions'
import type { Track } from '../../engine/types'
import type { Summary } from './main'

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
  const edits = useMemo(
    () => (editionPreview && data.savedSongs ? ratingEdits(data.savedSongs) : []),
    [data.savedSongs, editionPreview],
  )
  const [reviewEdits, setReviewEdits] = useState(!duplicates.length)
  const ratingReview = !!edits.length && (reviewEdits || !duplicates.length)
  const groups = ratingReview ? edits : duplicates
  const [selected, select] = useState(0)
  const [preferred, choose] = useState('')
  const [all, setAll] = useState<Collection[]>()
  const [progress, status] = useState('')
  const [error, fail] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const tracks = groups[selected]
  if (!tracks) return null
  const options = ratingReview ? tracks.filter((t) => t.explicit) : tracks
  const suggested = editionPreview
    ? preferredCopy(options)
    : (tracks.find((t) => !isCompilation(t)) ?? tracks[0]!)
  const keep = preferred || suggested.id
  const lists = all ?? (data.playlist ? [data.playlist] : [])
  const repeated = data.report.duplicates.some(
    (g) => g.scope === 'library' && g.kind === 'sameId' && tracks.some((t) => t.id === g.tracks[0]?.id),
  )
  const plan = ratingReview
    ? previewRatingChange(tracks, keep, lists, !!all, repeated)
    : planConsolidation(tracks, keep, lists, !!all, repeated, editionPreview)
  if (data.skips[1]) {
    plan.blockers.push('Some saved songs could not be verified.')
    plan.replaceIds = []
  }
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
        Preview cleanup · {duplicates.length.toLocaleString()} possible duplicate groups in saved songs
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
                choose('')
              }}
            >
              {mode ? 'Clean vs explicit' : 'Duplicate recordings'}
            </button>
          ))}
        </div>
      )}
      {ratingReview ? (
        <p>
          <b>Different edits · review only.</b> Titles and credits match, and durations are within a second.
          Switching to explicit can change lyrics. These edits stay out of automatic cleanup.
        </p>
      ) : (
        <p>
          Compare copies of one recording. Check every accessible Apple playlist before considering any
          removal. This preview never edits your library.
        </p>
      )}
      <label>
        Recording
        <select
          value={selected}
          onChange={(e) => {
            select(Number(e.target.value))
            choose('')
          }}
        >
          {groups.map((g, i) => (
            <option key={i} value={i}>
              {g[0]!.artist} · {g[0]!.title}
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
      <label>
        {ratingReview ? 'Explicit release to compare' : 'Release to keep'}
        <select value={keep} onChange={(e) => choose(e.target.value)}>
          {options.map((t) => (
            <option key={t.id} value={t.id}>
              {t.album || 'Unknown album'} · {editionPreview && rating(t) + ' · ' + editionName(t) + ' · '}
              {t.id}
              {editionPreview && suggested.id === t.id && ' · Preferred'}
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
      {plan.changes.map((c) => (
        <p key={c.id}>
          <b>{c.name}</b> · {ratingReview ? 'Would become explicit at' : 'Would replace'}{' '}
          {c.positions.length === 1 ? 'entry' : 'entries'} {c.positions.join(', ')}.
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
