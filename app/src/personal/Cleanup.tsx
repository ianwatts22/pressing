import { useEffect, useRef, useState } from 'react'
import { planConsolidation } from '../../engine/consolidate'
import { applePlaylists, appleTracks, createReadSession } from '../../engine/readers'
import { isCompilation } from '../../engine/matcher'
import type { Summary } from './main'

type Collection = NonNullable<Summary['playlist']>
export function Cleanup({ data, user, developer }: { data: Summary; user: string; developer: string }) {
  const groups = data.report.duplicates.filter((g) => g.scope === 'library' && g.kind === 'sameRecording')
  const [selected, select] = useState(0)
  const [preferred, choose] = useState('')
  const [all, setAll] = useState<Collection[]>()
  const [progress, status] = useState('')
  const [error, fail] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const group = groups[selected]
  if (!group) return null
  const tracks = group.tracks
  const keep = preferred || tracks.find((t) => !isCompilation(t))?.id || tracks[0]!.id
  const lists = all ?? (data.playlist ? [data.playlist] : [])
  const repeated = data.report.duplicates.some(
    (g) => g.scope === 'library' && g.kind === 'sameId' && tracks.some((t) => t.id === g.tracks[0]?.id),
  )
  const plan = planConsolidation(tracks, keep, lists, !!all, repeated)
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
        Preview cleanup · {groups.length.toLocaleString()} possible duplicate groups in saved songs
      </summary>
      <p>
        Compare copies of one recording. Check every accessible Apple playlist before considering any removal.
        This preview never edits your library.
      </p>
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
              {g.tracks[0]!.artist} · {g.tracks[0]!.title}
            </option>
          ))}
        </select>
      </label>
      <label>
        Release to keep
        <select value={keep} onChange={(e) => choose(e.target.value)}>
          {tracks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.album || 'Unknown album'} · {t.id}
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
          <b>{c.name}</b> · Would replace {c.positions.length === 1 ? 'entry' : 'entries'}{' '}
          {c.positions.join(', ')}.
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
