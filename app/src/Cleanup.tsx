import { useEffect, useState, useRef } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useAction } from 'convex/react'
import { ConvexError } from 'convex/values'
import { api } from '../convex/_generated/api'
import { AppleReview } from './AppleReview'
import { DirectorySearch, findLists } from './SyncPicker'
import { DuplicateResults } from './Duplicates'
import type { Entry } from './connectedTypes'

export function Cleanup({ close }: { close: () => void }) {
  const scan = useAction(api.pairRunner.scan)
  const [single, choose] = useState(false)
  return single ? (
    <PlaylistCheck close={() => choose(false)} />
  ) : (
    <AppleReview scan={() => scan({})} close={close} playlist={() => choose(true)} />
  )
}

function PlaylistCheck({ close }: { close: () => void }) {
  const directory = useAction(api.pairRunner.directory)
  const check = useAction(api.pairRunner.playlistDuplicates)
  const [lists, setLists] = useState<ReturnType<typeof findLists>>()
  const [report, show] = useState<Awaited<ReturnType<typeof check>> & { title: string }>()
  const [busy, setBusy] = useState('')
  const [error, fail] = useState('')
  const started = useRef(false)
  useEffect(() => {
    if (!started.current) {
      started.current = true
      void load()
    }
  }, [])
  async function load() {
    fail('')
    setBusy('Loading playlists…')
    try {
      setLists(findLists(await directory({ readOnly: true }), true))
    } catch {
      fail('Couldn’t read the connected playlists. Try again shortly.')
    } finally {
      setBusy('')
    }
  }
  async function pick(side: 'apple' | 'spotify', { id, name }: Entry) {
    setBusy('Checking ' + name + '…')
    fail('')
    try {
      show({ ...(await check({ side, id, name })), title: name })
    } catch (e) {
      fail(
        e instanceof ConvexError && e.data?.code === 'changed'
          ? 'This playlist changed. Reload the list.'
          : 'Couldn’t check the playlist. Try again in a moment.',
      )
    } finally {
      setBusy('')
    }
  }

  return (
    <section className="syncPicker appleReview">
      <button
        onClick={() => {
          if (report) show(undefined)
          else close()
        }}
        className="bare"
      >
        <ArrowLeft /> Back
      </button>
      <h2>{report?.title ?? 'Check one playlist'}</h2>
      {busy ? (
        <p role="status">{busy}</p>
      ) : report ? (
        <div className="dupPage">
          {(report.skipped > 0 || report.degraded > 0) && (
            <p>
              {report.skipped} unreadable · {report.degraded} incomplete
            </p>
          )}
          <DuplicateResults result={report} reset={() => show(undefined)} />
        </div>
      ) : (
        <>
          <p>We’ll look for repeats without changing the playlist.</p>
          {error && (
            <>
              <p role="alert">{error}</p>
              <button onClick={load}>Reload playlists</button>
            </>
          )}
          {lists && <DirectorySearch {...lists} pick={pick} />}
        </>
      )}
    </section>
  )
}
