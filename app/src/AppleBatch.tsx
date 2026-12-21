import { useEffect, useRef, useState } from 'react'
import { useAction, useConvexConnectionState } from 'convex/react'
import { ConvexError } from 'convex/values'
import { CheckCircle2, Disc3 } from 'lucide-react'
import { api } from '../convex/_generated/api'
import type { BatchView } from '../engine/cleanupBatch'

type Step = 'prepare' | 'recheck' | 'verify' | 'dismiss'

function count(n: number, word: string, plural = word + 's') {
  return n.toLocaleString() + ' ' + (n === 1 ? word : plural)
}

function Copies({ batch }: { batch: BatchView }) {
  return (
    <details className="batchCopies">
      <summary>Compare {count(batch.items.length, 'copy', 'copies')}</summary>
      <ul>
        {batch.items.map((item, i) => (
          <li key={i}>
            <strong>{item.title}</strong> · {item.artist}
            <span>
              Old · {item.from} · {count(item.positions, 'playlist')}
            </span>
            <span>Keep · {item.to}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

function Instructions({ batch }: { batch: BatchView }) {
  return (
    <>
      <ol>
        <li>
          Open <strong>{batch.name}</strong> in Music on your Mac.
        </li>
        <li>
          Click a song and press <kbd>⌘ A</kbd>. Check the titles and albums against the{' '}
          {count(batch.items.length, 'old copy', 'old copies')} below. Stop if anything differs.
        </li>
        <li>
          Press <kbd>Option + Delete</kbd> to remove the selected songs from your library and all playlists.
          Leave the playlist itself in place.
        </li>
      </ol>
      <p className="appleHold">Favorites and play history may not carry over. New tracks stay at the end.</p>
    </>
  )
}

function failed(e: unknown) {
  if (e instanceof ConvexError) {
    switch (e.data?.code) {
      case 'busy':
        return 'Another scan or sync is running. Wait for it to finish.'
      case 'cooldown':
        return 'Apple Music checks are paused briefly. Try again in a minute.'
      case 'reconnect':
        return 'Reconnect Apple Music before continuing.'
      case 'linked':
        return 'A playlist is now synced. Keep the originals, dismiss this plan and scan again.'
      case 'denied':
        return 'You no longer have access to this library.'
    }
  }
  return 'Couldn’t confirm the latest changes. Leave the originals in place and check again.'
}

export function AppleBatch({ batch, onDismiss }: { batch: BatchView; onDismiss: () => void }) {
  const cleanup = useAction(api.pairRunner.cleanup)
  const { isWebSocketConnected: online } = useConvexConnectionState()
  const [confirm, ask] = useState<'prepare' | 'dismiss'>()
  const [pending, setPending] = useState<Step>()
  const [error, setError] = useState('')
  const lock = useRef(false)
  const [expiredAt, setExpiredAt] = useState<number>()
  const expired = expiredAt === batch.expires || Date.now() >= batch.expires
  const { phase, items, additions, playlistCount, expires, name } = batch
  useEffect(() => {
    if (phase !== 'ready' && phase !== 'preview') return
    const tick = () => setExpiredAt(Date.now() >= expires ? expires : undefined)
    tick()
    const timer = window.setInterval(tick, 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [phase, expires])
  useEffect(() => ask(undefined), [phase])
  const preview = phase === 'preview'
  const ready = phase === 'ready'
  const prepare = preview || phase === 'paused'
  const working = phase === 'preparing' || phase === 'checking' || !!pending
  const library = items.filter((item) => !item.saved).length
  const heading = {
    preview: expired
      ? 'Plan expired. Dismiss and scan again.'
      : count(items.length, 'duplicate') + ' ready for cleanup',
    preparing: 'Preparing replacements…',
    paused: 'Preparation paused',
    ready: expired ? 'Recheck before deleting' : 'Finish in Music on Mac',
    checking: 'Checking your library…',
    partial: count(batch.remaining, 'old track') + ' left',
    done: 'Cleanup verified',
    blocked: 'Keep the originals',
  }[phase]

  async function run(step: Step) {
    if (lock.current || !online || working || (step === 'prepare' && preview && Date.now() >= expires)) return
    lock.current = true
    setPending(step)
    setError('')
    ask(undefined)
    try {
      await cleanup({ ticket: batch.ticket, step })
      if (step === 'dismiss') onDismiss()
    } catch (e) {
      setError(failed(e))
    } finally {
      setPending(undefined)
      lock.current = false
    }
  }

  return (
    <section className="appleBatch" aria-label="Cleanup plan" aria-busy={working}>
      <h3 aria-live="polite">
        {phase === 'done' && <CheckCircle2 aria-hidden size={21} />}
        {working && <Disc3 aria-hidden size={21} />}
        {pending === 'dismiss'
          ? 'Closing plan…'
          : pending === 'prepare'
            ? 'Preparing replacements…'
            : pending
              ? 'Checking your library…'
              : heading}
      </h3>
      {!online ? (
        <p className="appleHold">Reconnecting. Wait for a fresh check before deleting anything.</p>
      ) : working ? (
        <p>
          Checks can take several minutes. If interrupted, reopen this page in 10 minutes. Nothing is deleted
          automatically.
        </p>
      ) : (
        <>
          {prepare && !(preview && expired) && (
            <>
              <p>
                {library
                  ? 'Save ' + count(library, 'preferred version') + ' to your library.'
                  : 'Preferred versions are already saved.'}{' '}
                {additions > 0 && (
                  <>
                    Add {count(additions, 'track')} to the end of {count(playlistCount, 'private playlist')}{' '}
                    in their original relative order.{' '}
                  </>
                )}
                Collect the old copies in a private playlist called <strong>{name}</strong>.
              </p>
              <p>
                You’ll remove the old copies yourself on a Mac. Favorites and play history may not carry over.
              </p>
            </>
          )}
          {batch.reason && <p className="appleHold">{batch.reason}</p>}
          {ready && !expired && !error && confirm !== 'dismiss' && <Instructions batch={batch} />}
          {ready && expired && <p>Already removed the songs? Verify cleanup instead.</p>}
          {phase === 'partial' && (
            <p>Wait for Music to sync, then verify again. Don’t delete more tracks yet.</p>
          )}
          {phase === 'done' && (
            <p>
              Old copies are gone. We confirmed the preferred versions in your library and checked affected
              playlists.
            </p>
          )}
          {phase !== 'done' && <Copies batch={batch} />}
          {error && <p role="alert">{error}</p>}
          {confirm === 'dismiss' ? (
            <>
              <p>Forget this plan and its verification progress? Everything in Apple Music stays as it is.</p>
              <div className="batchActions">
                <button onClick={() => ask(undefined)}>Cancel</button>
                <button onClick={() => run('dismiss')}>Forget plan</button>
              </div>
            </>
          ) : confirm === 'prepare' && prepare && !(preview && expired) ? (
            <>
              <p>Allow these additions to Apple Music? Existing tracks stay in place.</p>
              <div className="batchActions">
                <button className="primary" onClick={() => run('prepare')}>
                  Confirm additions
                </button>
                <button onClick={() => ask(undefined)}>Cancel</button>
              </div>
            </>
          ) : (
            <div className="batchActions">
              {prepare && !(preview && expired) && (
                <button className="primary" onClick={() => ask('prepare')}>
                  {preview ? 'Prepare cleanup' : 'Resume preparation'}
                </button>
              )}
              {(phase === 'blocked' || (ready && (expired || error))) && (
                <button className="primary" onClick={() => run('recheck')}>
                  Recheck replacements
                </button>
              )}
              {(ready || phase === 'partial') && (
                <button
                  className={ready && (expired || error) ? '' : 'primary'}
                  onClick={() => run('verify')}
                >
                  Verify cleanup
                </button>
              )}
              {phase === 'done' || preview ? (
                <button className="bare" onClick={() => run('dismiss')}>
                  {phase === 'done' ? 'Done' : 'Dismiss plan'}
                </button>
              ) : (
                <button className="bare" onClick={() => ask('dismiss')}>
                  Dismiss plan
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
