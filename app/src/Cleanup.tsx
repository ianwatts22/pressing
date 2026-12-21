import { useMemo, useState } from 'react'
import { ArrowLeft, LoaderCircle } from 'lucide-react'
import { useAction } from 'convex/react'
import { ConvexError } from 'convex/values'
import { api } from '../convex/_generated/api'
import { AppleReview } from './AppleReview'
import { DirectorySearch, findLists, useDirectory, services } from './SyncPicker'
import { DuplicateResults } from './Duplicates'
import type { Entry } from './connectedTypes'

export function Cleanup() {
  const scan = useAction(api.pairRunner.scan)
  const [single, choose] = useState(false)
  return single ? (
    <PlaylistCheck close={() => choose(false)} />
  ) : (
    <AppleReview scan={() => scan({})} playlist={() => choose(true)} />
  )
}

function PlaylistCheck({ close }: { close: () => void }) {
  const directory = useAction(api.pairRunner.directory)
  const check = useAction(api.pairRunner.playlistDuplicates)
  const { lists, status, load } = useDirectory(() => directory({ readOnly: true }))
  const index = useMemo(() => lists && findLists(lists, true), [lists])
  const [report, show] = useState<Awaited<ReturnType<typeof check>> & { title: string; service: string }>()
  const [busy, setBusy] = useState('')
  const [error, fail] = useState('')
  async function pick(side: 'apple' | 'spotify', { id, name }: Entry) {
    window.scrollTo(0, 0)
    setBusy('Checking ' + name + '…')
    fail('')
    try {
      show({ ...(await check({ side, id, name })), title: name, service: services[side] })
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
    <section className="syncPicker">
      <button className="pairBack" onClick={close}>
        <ArrowLeft /> Cleanup
      </button>
      <h1>{report?.title ?? 'Check one playlist'}</h1>
      {status}
      {busy ? (
        <p className="pairLoading" role="status">
          <LoaderCircle />
          {busy}
        </p>
      ) : report ? (
        <div className="dupPage">
          <p className="pairLead">{report.service} · Playlist unchanged</p>
          {(report.skipped > 0 || report.degraded > 0) && (
            <p className="pairNotice">
              {report.skipped > 0 && report.skipped.toLocaleString() + ' unreadable'}
              {report.skipped > 0 && report.degraded > 0 && ' · '}
              {report.degraded > 0 && report.degraded.toLocaleString() + ' with incomplete details'}
            </p>
          )}
          <DuplicateResults result={report} reset={() => show(undefined)} />
        </div>
      ) : (
        index && (
          <>
            <p className="pairLead">Find duplicate tracks without changing the playlist.</p>
            {error && (
              <>
                <p role="alert">{error}</p>
                <button
                  onClick={() => {
                    fail('')
                    void load()
                  }}
                >
                  Reload playlists
                </button>
              </>
            )}
            <DirectorySearch {...index} pick={pick} />
          </>
        )
      )}
    </section>
  )
}
