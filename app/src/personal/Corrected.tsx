import { report } from '../../engine/operations'
import { useEffect, useRef, useState } from 'react'
import { createCorrected, previewCorrected, type CorrectedPlan } from '../../engine/corrected'
import type { Collection } from '../../engine/releases'
import type { Track } from '../../engine/types'

type Props = {
  collection: Collection
  sources: Track[]
  developer: string
  user: string
  onSaving: (value: boolean) => void
}

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}

export function Corrected({ collection, sources, developer, user, onSaving }: Props) {
  const [plan, setPlan] = useState<CorrectedPlan>()
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'preview' | 'save'>()
  const [saved, setSaved] = useState(false)
  const [skippedOnly, setSkippedOnly] = useState(false)
  const [page, setPage] = useState(0)
  const active = useRef<AbortController | null>(null)
  useEffect(() => {
    setPlan(undefined)
    setStatus('')
    setBusy(undefined)
    setError('')
    setSaved(false)
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [sources, developer, user])

  async function run(action: 'pilot' | 'all' | 'save') {
    if (active.current || (action === 'save' && saved)) return
    const controller = new AbortController()
    active.current = controller
    const signal = controller.signal
    let last = 0,
      current = ''
    async function access(): Promise<string> {
      if (current && Date.now() - last < 300000) return current
      const response = await fetch('/config', { method: 'POST', headers: { 'X-Audit': 'local' }, signal })
      if (!response.ok) throw Error('Could not refresh Apple Music. Please reconnect.')
      current = (await response.json()).developer
      if (!current) throw Error('Apple Music access unavailable.')
      last = Date.now()
      return current
    }
    setBusy(action === 'save' ? 'save' : 'preview')
    setError('')
    setStatus('')
    try {
      if (action === 'save') {
        if (!plan) return
        window.addEventListener('beforeunload', warnBeforeLeaving)
        onSaving(true)
        const count = await createCorrected(plan, access, user, signal, (text) => {
          if (!signal.aborted) setStatus(text)
        })
        signal.throwIfAborted()
        report('Apple Music', 'verify', 'complete')
        setSaved(true)
        setStatus('Verified all ' + count + ' tracks in order in your new private playlist.')
      } else {
        setPlan(undefined)
        setSaved(false)
        setSkippedOnly(false)
        setPage(0)
        setStatus('Looking up Apple Music editions…')
        const result = await previewCorrected(
          sources,
          action === 'pilot',
          access,
          user,
          signal,
          (n, total) => {
            setStatus('Checked ' + n + ' of ' + total + ' songs…')
          },
          collection,
        )
        signal.throwIfAborted()
        setPlan(result)
        setStatus('')
      }
    } catch (err) {
      if (!signal.aborted) {
        if (action !== 'save') report('Apple Music', 'preview', 'invalid')
        setStatus('')
        setError(
          action === 'save' && err instanceof Error
            ? err.message
            : 'Couldn’t finish the preview. Nothing was created.',
        )
        controller.abort()
      }
    } finally {
      if (action === 'save') {
        window.removeEventListener('beforeunload', warnBeforeLeaving)
        onSaving(false)
      }
      if (active.current === controller) {
        active.current = null
        setBusy(undefined)
      }
    }
  }
  if (!sources.length || !user || !developer) return null
  const rows = plan?.rows ?? []
  const skipped = rows.filter((r) => !r.track)
  const count = rows.length - skipped.length
  const shown = skippedOnly ? skipped : rows
  const start = page * 50

  return (
    <details className="cleanup" aria-label="Corrected Apple Music playlist">
      <summary>Create a new Apple Music playlist</summary>
      <p>
        Match Spotify Liked Songs from scratch, ignoring saved choices. Prefer deluxe albums and keep the same
        recording and rating. Skip duplicates and uncertain matches. Existing playlists stay untouched.
      </p>
      <div className="actions">
        {sources.length > 25 && (
          <button disabled={!!busy} onClick={() => run('pilot')}>
            Preview first 25
          </button>
        )}
        <button disabled={!!busy} onClick={() => run('all')}>
          Preview all {sources.length.toLocaleString()}
        </button>
        {busy === 'preview' && (
          <button
            onClick={() => {
              active.current?.abort()
              setStatus('Preview stopped. Nothing was created.')
            }}
          >
            Stop preview
          </button>
        )}
      </div>
      {plan && (
        <>
          <p>
            <b>{plan.name}</b>
            <br />
            {count} matched · {skipped.length} skipped
          </p>
          {skipped.length > 0 && (
            <button
              aria-pressed={skippedOnly}
              disabled={!!busy}
              onClick={() => {
                setSkippedOnly(!skippedOnly)
                setPage(0)
              }}
            >
              {skippedOnly ? 'Show all songs' : 'Show skipped only'}
            </button>
          )}
          <ol
            key={page + String(skippedOnly)}
            start={start + 1}
            style={{ maxHeight: '18rem', overflow: 'auto' }}
            tabIndex={0}
            aria-label="Playlist preview"
          >
            {shown.slice(start, start + 50).map(({ source, track, reason, explicitReview }, index) => (
              <li key={index} style={{ marginBottom: 10 }}>
                {source.title} · {source.artist}
                <small>
                  {track
                    ? track.album + ' · ' + (track.explicit ? 'Explicit' : 'Non-explicit')
                    : 'Skipped · ' + reason}
                </small>
                {explicitReview && (
                  <small>Explicit edit available for review. Keeping the non-explicit version.</small>
                )}
              </li>
            ))}
          </ol>
          {shown.length > 50 && (
            <div className="actions">
              <button disabled={!page} onClick={() => setPage(page - 1)}>
                Previous
              </button>
              <small>
                {start + 1}–{Math.min(start + 50, shown.length)} of {shown.length}
              </small>
              <button disabled={start + 50 >= shown.length} onClick={() => setPage(page + 1)}>
                Next
              </button>
            </div>
          )}
          {!!count && !saved && (
            <>
              <small>
                Only the {count} matched tracks will be added to a new private playlist. Keep this tab open
                until verification finishes.
              </small>
              <div className="actions">
                <button disabled={!!busy} onClick={() => run('save')}>
                  Create private playlist · {count} tracks
                </button>
              </div>
            </>
          )}
        </>
      )}
      <div role="status">{status}</div>
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
