import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAction, useConvexConnectionState } from 'convex/react'
import { ConvexError } from 'convex/values'
import { ArrowRight, CheckCircle2, Disc3 } from 'lucide-react'
import { api } from '../convex/_generated/api'
import type { BatchView } from '../engine/cleanupBatch'

type Step = 'prepare' | 'recheck' | 'verify' | 'dismiss'

function count(n: number, word: string, plural = word + 's') {
  return n.toLocaleString() + ' ' + (n === 1 ? word : plural)
}

type Copy = BatchView['items'][number]

const limit = 25
const defaults = (items: Copy[]) =>
  items.flatMap((item, i) => (item.overlaps?.length ? [] : [i])).slice(0, limit)
function Sleeve({ src }: { src?: string }) {
  const [broken, setBroken] = useState(false)
  return src && !broken && /^https:\/\/[\w.-]+\.mzstatic\.com\//i.test(src) ? (
    <img
      width={48}
      height={48}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      src={src}
      onError={() => setBroken(true)}
    />
  ) : (
    <span className="missingArt">
      <Disc3 size={24} aria-hidden />
    </span>
  )
}

function Comparison({ item }: { item: Copy }) {
  return (
    <>
      <span className="batchTitle">
        <strong>{item.title}</strong> · {item.artist}
      </span>
      <span className="batchPair">
        <span>
          <Sleeve src={item.fromArt} />
          <span>
            <small>Old copy</small>
            {item.from}
          </span>
        </span>
        <ArrowRight size={16} aria-hidden />
        <span>
          <Sleeve src={item.toArt} />
          <span>
            <small>{item.saved ? 'Keep' : 'Save'}</small>
            {item.to}
          </span>
        </span>
      </span>
      <span className="batchWhy">
        {item.reason || 'Same recording and rating'} ·{' '}
        {item.positions
          ? count(item.positions, 'playlist addition')
          : item.overlaps?.length
            ? 'Both copies saved'
            : 'Library only'}
      </span>
      {!!item.overlaps?.length && (
        <span className="batchWhy appleHold">One fewer entry in each · {item.overlaps.join(' · ')}</span>
      )}
    </>
  )
}

function Copies({ items }: { items: Copy[] }) {
  return (
    <details className="batchCopies">
      <summary>Compare {count(items.length, 'copy', 'copies')}</summary>
      <ul>
        {items.map((item, i) => (
          <li key={i}>
            <Comparison item={item} />
          </li>
        ))}
      </ul>
    </details>
  )
}

function ChooseCopies({
  items,
  selection,
  change,
}: {
  items: Copy[]
  selection: number[]
  change: (next: number[]) => void
}) {
  const standard = defaults(items)
  const repeats = items
    .flatMap((item, i) => (item.overlaps?.length && !selection.includes(i) ? [i] : []))
    .slice(0, limit - selection.length)
  return (
    <div className="batchCopies">
      <div className="batchChoices">
        <strong role="status">
          {selection.length} of {items.length} selected
        </strong>
        {selection.length > 0 ? (
          <button className="bare" onClick={() => change([])}>
            Clear all
          </button>
        ) : (
          standard.length > 0 && (
            <button className="bare" onClick={() => change(standard)}>
              {standard.length === items.length
                ? 'Select all'
                : 'Select ' + standard.length + ' without repeats'}
            </button>
          )
        )}
      </div>
      {repeats.length > 0 && (
        <button
          className="batchRepeats"
          onClick={() => change([...selection, ...repeats].sort((a, b) => a - b))}
        >
          Include {count(repeats.length, 'playlist repeat')}
        </button>
      )}
      <ul>
        {items.map((item, i) => {
          const checked = selection.includes(i)
          return (
            <li key={i}>
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!checked && selection.length >= limit}
                  onChange={() =>
                    change(
                      checked ? selection.filter((n) => n !== i) : [...selection, i].sort((a, b) => a - b),
                    )
                  }
                />
                <Comparison item={item} />
              </label>
            </li>
          )
        })}
      </ul>
    </div>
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

export function AppleBatch({
  batch,
  onDismiss,
  rescan,
  children,
}: {
  batch: BatchView
  onDismiss: () => void
  rescan: () => void
  children?: ReactNode
}) {
  const cleanup = useAction(api.pairRunner.cleanup)
  const { isWebSocketConnected: online } = useConvexConnectionState()
  const [confirm, ask] = useState<'prepare' | 'dismiss'>()
  const [pending, setPending] = useState<Step>()
  const [error, setError] = useState('')
  const plan = useRef<HTMLElement>(null)
  useEffect(() => {
    if (confirm) plan.current?.scrollIntoView({ block: 'nearest' })
  }, [confirm])
  const lock = useRef(false)
  const [expiredAt, setExpiredAt] = useState<number>()
  const expired = expiredAt === batch.expires || Date.now() >= batch.expires
  const { phase, items, expires, name } = batch
  const [selection, select] = useState(() => defaults(items))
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
  const chosen = preview ? items.filter((_, i) => selection.includes(i)) : items
  const removed = chosen.reduce((n, item) => n + (item.overlaps?.length ?? 0), 0)
  const library = chosen.filter((item) => !item.saved).length
  const additions = chosen.reduce((sum, item) => sum + item.positions, 0)
  const playlistCount =
    chosen.length === items.length
      ? batch.playlistCount
      : chosen.every((item) => !item.positions || item.lists)
        ? new Set(chosen.flatMap((item) => item.lists ?? [])).size
        : undefined
  const selecting = preview && !expired && confirm !== 'prepare'
  const heading = {
    preview: expired
      ? 'Your preview expired'
      : confirm === 'prepare'
        ? 'Prepare ' + count(chosen.length, 'replacement') + '?'
        : count(items.length, 'recommended replacement'),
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
    if (step === 'prepare' && (!chosen.length || confirm !== 'prepare')) return
    lock.current = true
    setPending(step)
    setError('')
    ask(undefined)
    try {
      await cleanup({ ticket: batch.ticket, step, ...(step === 'prepare' && preview ? { selection } : {}) })
      if (step === 'dismiss') onDismiss()
    } catch (e) {
      setError(failed(e))
    } finally {
      setPending(undefined)
      lock.current = false
    }
  }

  return (
    <section ref={plan} className="appleBatch" aria-label="Cleanup plan" aria-busy={working}>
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
          {selecting && (
            <p>
              {items.length > limit ? 'Choose up to 25 at a time. ' : 'Choose which copies to replace. '}
              {items.some((t) => t.overlaps?.length)
                ? 'Repeats are off by default. Removing one leaves the preferred copy in place.'
                : 'Nothing changes until you confirm.'}
            </p>
          )}
          {!!removed && !expired && (prepare || ready) && (
            <p className="appleHold">
              Deleting the old copies removes {count(removed, 'playlist entry', 'playlist entries')} in total.
              Preferred copies stay in place.
            </p>
          )}
          {prepare && !selecting && !(preview && expired) && (
            <>
              <p>
                {library
                  ? 'Save ' + count(library, 'preferred version') + ' to your library.'
                  : 'Preferred versions are already saved.'}{' '}
                {additions > 0 && (
                  <>
                    Append {count(additions, 'track')} to{' '}
                    {playlistCount ? count(playlistCount, 'private playlist') : 'your private playlists'}
                    {additions > 1 ? ' in their original relative order' : ''}.{' '}
                  </>
                )}
                Collect the old copies in <strong>{name}</strong>, a private playlist.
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
          {!selecting && phase !== 'done' && !(preview && expired) && <Copies items={chosen} />}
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
              <div className="batchActions">
                <button className="primary" onClick={() => run('prepare')}>
                  Confirm additions
                </button>
                <button onClick={() => ask(undefined)}>Cancel</button>
              </div>
            </>
          ) : (
            <div className="batchActions">
              {preview && expired && (
                <button className="primary" onClick={rescan}>
                  Scan again
                </button>
              )}
              {prepare && !(preview && expired) && (
                <button className="primary" disabled={!chosen.length} onClick={() => ask('prepare')}>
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
          {selecting && <ChooseCopies items={items} selection={selection} change={select} />}
          {selecting && children}
        </>
      )}
    </section>
  )
}
