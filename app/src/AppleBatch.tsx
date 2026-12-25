import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { useAction, useConvexConnectionState, useMutation } from 'convex/react'
import { ConvexError } from 'convex/values'
import { Modal } from './parts'
import {
  ArrowRight,
  ListPlus,
  ListMusic,
  CheckCircle2,
  Disc3,
  Search,
  ChevronRight,
  ChevronDown,
  Check,
  Ellipsis,
  ListMinus,
  RefreshCw,
} from 'lucide-react'
import { api } from '../convex/_generated/api'
import type { BatchView } from '../engine/cleanupBatch'

type Step = 'prepare' | 'recheck' | 'verify' | 'dismiss'

function count(n: number, word: string, plural = word + 's') {
  return n.toLocaleString() + ' ' + (n === 1 ? word : plural)
}

type Copy = BatchView['items'][number]

const limit = 25
const defaults = (items: Copy[]) =>
  items.flatMap((item, i) => (item.unrated || item.overlaps?.length ? [] : [i])).slice(0, limit)
export function tick(selection: number[], i: number) {
  if (selection.includes(i)) return selection.filter((n) => n !== i)
  return selection.length < limit ? [...selection, i].sort((a, b) => a - b) : selection
}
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

function Comparison({ item, preview = false }: { item: Copy; preview?: boolean }) {
  return (
    <div className="editionDetail">
      <div className="editionPair">
        <div>
          <Sleeve src={item.fromArt} />
          <small>{preview ? 'Current' : 'Old copy'}</small>
          <strong>{item.from}</strong>
        </div>
        <ArrowRight size={20} aria-hidden />
        <div>
          <Sleeve src={item.toArt} />
          <small>{!preview ? 'Preferred' : item.saved ? 'Keep' : 'Save'}</small>
          <strong>{item.to}</strong>
        </div>
      </div>
      <p>{item.reason || 'Same recording and rating'}</p>
      {item.positions > 0 && <p>Playlist additions · {count(item.positions, 'playlist')}</p>}
      {!!item.overlaps?.length && (
        <p className="appleHold">
          Removing the old copy shortens {count(item.overlaps.length, 'playlist')} by one song each. The
          preferred version stays in place.
        </p>
      )}
      {item.overlaps?.length ? (
        <ul>
          {item.overlaps.map((name, i) => (
            <li key={i}>{name}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function Copies({ items, preview }: { items: Copy[]; preview: boolean }) {
  return (
    <div className="reviewCopies">
      {items.map((item, i) => (
        <details key={i}>
          <summary>
            <Sleeve src={item.fromArt} />
            <span>
              <strong>{item.title}</strong>
              <small>{item.artist}</small>
              <span className="oldAlbum">Old copy · {item.from}</span>
            </span>
            <ChevronDown aria-hidden />
          </summary>
          <Comparison item={item} preview={preview} />
        </details>
      ))}
    </div>
  )
}

// A plan can hold 250 rows, and a tick changes one of them.
const Choice = memo(function Choice({
  i,
  item,
  kept,
  checked,
  disabled,
  toggle,
  compare,
}: {
  i: number
  item: Copy
  kept: boolean
  checked: boolean
  disabled: boolean
  toggle?: (i: number) => void
  compare: (i: number) => void
}) {
  const repeat = !!item.overlaps?.length
  return (
    <li>
      {toggle && (
        <label className="choiceCheck">
          <input
            type="checkbox"
            aria-label={`Select ${item.title} by ${item.artist}${item.unrated ? ', ratings unlisted' : ''}${repeat ? ', shortens playlists' : ''}`}
            disabled={disabled}
            checked={checked}
            onChange={() => toggle(i)}
          />
          <span>
            <Check size={15} strokeWidth={3} />
          </span>
        </label>
      )}
      <Versions i={i} item={item} kept={kept} compare={compare} />
    </li>
  )
})

// Reaching the limit changes every checkbox, but not the versions beside it.
const Versions = memo(function Versions({
  i,
  item,
  kept,
  compare,
}: {
  i: number
  item: Copy
  kept: boolean
  compare: (i: number) => void
}) {
  return (
    <button
      className="trackCompare"
      onClick={() => compare(i)}
      aria-label={`Compare ${item.title} by ${item.artist}, ${item.from} to ${item.to}`}
    >
      <span className="rowTrack">
        <strong>{item.title}</strong>
        <span>{item.artist}</span>
        {item.unrated && !kept && <small>Rating unlisted on both copies</small>}
        {kept ? (
          <small>Keeping current copy</small>
        ) : (
          !!item.overlaps?.length && (
            <small>
              <ListMinus size={14} />
              Shortens {count(item.overlaps.length, 'playlist')}
            </small>
          )
        )}
      </span>
      <span className="rowRelease oldRelease">
        <Sleeve src={item.fromArt} />
        <span>
          <small>Current</small>
          <span>{item.from}</span>
        </span>
      </span>
      <ArrowRight className="releaseArrow" />
      <span className="rowRelease newRelease">
        <Sleeve src={item.toArt} />
        <span>
          <small>{item.saved ? 'Keep' : 'Save'}</small>
          <span>{item.to}</span>
        </span>
      </span>
      <ChevronRight className="rowChevron" aria-hidden />
    </button>
  )
})

type Filter = 'All' | 'Selected' | 'Repeats'
function ChooseCopies({
  kept,
  ticket,
  items,
  selection,
  change,
  expired,
  review,
  dismiss,
  rescan,
  children,
}: {
  kept?: number[]
  ticket: string
  items: Copy[]
  selection: number[]
  change: Dispatch<SetStateAction<number[]>>
  expired: boolean
  review: () => void
  dismiss: () => void
  rescan: () => void
  children: ReactNode
}) {
  const keep = useMutation(api.users.keepEdition)
  const [saving, setSaving] = useState(false)
  const [keepError, setKeepError] = useState('')
  async function remember(index: number) {
    if (saving || expired) return
    setSaving(true)
    setKeepError('')
    try {
      await keep({ ticket, index, keep: !kept?.includes(index) })
      change((current) => current.filter((i) => i !== index))
      show((current) => (current === index ? undefined : current))
    } catch (e) {
      setKeepError(
        e instanceof ConvexError && e.data?.code === 'size'
          ? 'You’ve saved 2,000 choices. Reset kept copies before adding more.'
          : 'Couldn’t save this choice. Check your connection and try again.',
      )
    } finally {
      setSaving(false)
    }
  }
  const [tab, filterBy] = useState<Filter>('All')
  const filter = expired && tab === 'Selected' ? 'All' : tab
  const [query, search] = useState('')
  const [searching, setSearching] = useState(false)
  const [detail, show] = useState<number>()
  const [options, settings] = useState(false)
  const current = detail === undefined ? undefined : items[detail]
  const term = query.trim().toLowerCase()
  const totals = {
    All: items.length,
    Selected: selection.length,
    Repeats: items.filter((t) => t.overlaps?.length).length,
  }
  const visible = items.flatMap((item, i) => {
    if (filter === 'Selected' && !selection.includes(i)) return []
    if (filter === 'Repeats' && !item.overlaps?.length) return []
    if (
      term &&
      ![item.title, item.artist, item.from, item.to, ...(item.overlaps ?? [])].some((text) =>
        text.toLowerCase().includes(term),
      )
    )
      return []
    return [i]
  })
  const remaining = limit - selection.length
  const selectMore = visible
    .filter(
      (i) =>
        !items[i]?.unrated &&
        !kept?.includes(i) &&
        !selection.includes(i) &&
        (filter === 'Repeats' || !items[i]?.overlaps?.length),
    )
    .slice(0, remaining)
  const toggle = useCallback(
    (i: number) => {
      if (!expired && !kept?.includes(i)) change((current) => tick(current, i))
    },
    [change, expired, kept],
  )
  const compare = useCallback((i: number) => {
    setKeepError('')
    show(i)
  }, [])
  function clearSearch() {
    search('')
    setSearching(false)
  }
  return (
    <>
      <div className="pickBar">
        {searching ? (
          <div className="appleSearch">
            <Search size={17} />
            <input
              type="search"
              autoFocus
              placeholder="Song, artist or album"
              aria-label="Search replacements"
              value={query}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') clearSearch()
              }}
            />
            <button className="bare" onClick={clearSearch}>
              Cancel
            </button>
          </div>
        ) : (
          <>
            <div role="group" className="pickTabs" aria-label="Filter replacements">
              {(['All', 'Selected', 'Repeats'] as const).map((key) =>
                (key === 'Selected' && expired) || (key === 'Repeats' && !totals.Repeats) ? null : (
                  <button
                    key={key}
                    aria-pressed={filter === key}
                    onClick={() => {
                      filterBy(key)
                      window.scrollTo(0, 0)
                    }}
                  >
                    {key}
                    <span>{totals[key]}</span>
                  </button>
                ),
              )}
            </div>
            <button
              className="bare iconAction"
              aria-label="Search replacements"
              onClick={() => {
                setSearching(true)
                window.scrollTo(0, 0)
              }}
            >
              <Search />
            </button>
          </>
        )}
      </div>
      {searching && (
        <small>
          Searching {filter.toLowerCase()} · {visible.length} {visible.length === 1 ? 'song' : 'songs'}
        </small>
      )}
      {filter === 'Repeats' && (
        <p className="overlapNote">
          Both versions are in the same playlist. Removing one shortens it by one song.
        </p>
      )}
      {expired && (
        <p className="overlapNote">Past scan · Refresh to check your library before making changes.</p>
      )}
      {visible.length > 0 ? (
        <ul className="trackChoices">
          {visible.map((i) => {
            const checked = selection.includes(i)
            const held = !!kept?.includes(i)
            return (
              <Choice
                key={i}
                i={i}
                item={items[i]!}
                kept={held}
                checked={checked}
                disabled={held || (!checked && !remaining)}
                toggle={expired ? undefined : toggle}
                compare={compare}
              />
            )
          })}
        </ul>
      ) : (
        <div className="noPicks">
          <strong>{term ? 'No matching songs' : 'No songs selected'}</strong>
          <button
            className="bare"
            onClick={() => {
              filterBy('All')
              clearSearch()
            }}
          >
            Show all songs
          </button>
        </div>
      )}
      <div className="selectionDock">
        <div className="dockInner">
          <button
            className="bare iconAction"
            aria-label="Plan details and options"
            onClick={() => settings(true)}
          >
            <Ellipsis />
          </button>
          {expired ? (
            <>
              <span>Preview expired</span>
              <button className="primary" onClick={rescan}>
                <RefreshCw /> Scan again
              </button>
            </>
          ) : (
            <>
              <div className="pickCount">
                <strong role="status">
                  {selection.length} of {limit} selected
                </strong>
                <button className="textControl" disabled={!selection.length} onClick={() => change([])}>
                  Clear all
                </button>
                {!!selectMore.length && (
                  <button
                    className="textControl"
                    onClick={() => change([...selection, ...selectMore].sort((a, b) => a - b))}
                  >
                    {filter === 'Repeats'
                      ? 'Add ' + selectMore.length + ' repeats'
                      : selection.length
                        ? 'Add ' + selectMore.length
                        : 'Select ' + selectMore.length}
                  </button>
                )}
              </div>
              <button className="primary" disabled={!selection.length} onClick={review}>
                Review <ArrowRight />
              </button>
            </>
          )}
        </div>
      </div>
      {options && (
        <Modal title="Cleanup plan" close={() => settings(false)}>
          <p>
            {count(items.length, 'recommendation')}. Review up to {limit} at a time. Your library stays
            unchanged until you confirm additions.
          </p>
          {children}
          <button
            className="discardBatch"
            onClick={() => {
              settings(false)
              dismiss()
            }}
          >
            Dismiss plan
          </button>
        </Modal>
      )}
      {current && detail !== undefined && (
        <Modal title="Compare versions" close={() => show(undefined)}>
          <div className="detailSong">
            <strong>{current.title}</strong>
            <small>{current.artist}</small>
          </div>
          <Comparison key={detail} item={current} preview />
          {!expired && !kept?.includes(detail) && (
            <button
              className="primary"
              disabled={saving || (!remaining && !selection.includes(detail))}
              onClick={() => {
                toggle(detail)
                show(undefined)
              }}
            >
              {selection.includes(detail)
                ? 'Deselect song'
                : !remaining
                  ? '25 songs selected'
                  : 'Select song'}
            </button>
          )}
          {!expired && kept && (
            <>
              <button className="rememberEdition" disabled={saving} onClick={() => remember(detail)}>
                {saving
                  ? 'Saving…'
                  : kept.includes(detail)
                    ? 'Allow this replacement again'
                    : 'Always keep the current copy'}
              </button>
              <p>Kept copies stay out of future cleanup plans. Reset them under Kept copies.</p>
              {keepError && <p role="alert">{keepError}</p>}
            </>
          )}
        </Modal>
      )}
    </>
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
  useEffect(() => {
    if (confirm || pending) window.scrollTo(0, 0)
  }, [confirm, pending])
  const lock = useRef(false)
  const [expiredAt, setExpiredAt] = useState<number>()
  const expired = expiredAt === batch.expires || Date.now() >= batch.expires
  const { phase, items, expires, name } = batch
  const [picks, select] = useState(() => defaults(items).filter((i) => !batch.kept?.includes(i)))
  const selection = picks.filter((i) => !batch.kept?.includes(i))
  useEffect(() => {
    if (batch.kept?.length)
      select((current) =>
        current.some((i) => batch.kept?.includes(i))
          ? current.filter((i) => !batch.kept?.includes(i))
          : current,
      )
  }, [batch.kept])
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
  const canRemove = ready && !expired && !error && confirm !== 'dismiss'
  const prepare = preview || phase === 'paused'
  const working = phase === 'preparing' || phase === 'checking' || !!pending
  const chosen = preview ? items.filter((_, i) => selection.includes(i)) : items
  const removed = chosen.reduce((n, item) => n + (item.overlaps?.length ?? 0), 0)
  const library = chosen.filter((item) => !item.saved).length
  const unrated = chosen.filter((i) => i.unrated).length
  const additions = chosen.reduce((sum, item) => sum + item.positions, 0)
  const playlistCount =
    chosen.length === items.length
      ? batch.playlistCount
      : chosen.every((item) => !item.positions || item.lists)
        ? new Set(chosen.flatMap((item) => item.lists ?? [])).size
        : undefined
  const selecting = preview && (!confirm || (confirm === 'prepare' && expired))
  const heading = {
    preview: expired
      ? 'Your preview expired'
      : confirm === 'prepare'
        ? 'Prepare ' + count(chosen.length, 'replacement') + '?'
        : count(
            items.length - (batch.kept?.length ?? 0),
            items.some((item) => item.unrated) ? 'replacement option' : 'recommended replacement',
          ),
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
      await cleanup({
        ticket: batch.ticket,
        step,
        ...(step === 'prepare' && preview ? { selection, ...(unrated ? { includeUnrated: true } : {}) } : {}),
      })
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
      {preview && online && !working && (
        <div hidden={!selecting}>
          {error && <p role="alert">{error}</p>}
          <ChooseCopies
            ticket={batch.ticket}
            kept={batch.kept}
            items={items}
            selection={selection}
            change={select}
            expired={expired}
            review={() => ask('prepare')}
            rescan={rescan}
            dismiss={() => ask('dismiss')}
          >
            {children}
          </ChooseCopies>
        </div>
      )}
      {(!selecting || !online || working) && (
        <div className="batchState">
          <h3 aria-live="polite">
            {phase === 'done' && <CheckCircle2 aria-hidden size={21} />}
            {working && <Disc3 aria-hidden size={21} />}
            {confirm === 'dismiss'
              ? 'Forget this plan?'
              : pending === 'dismiss'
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
              Checks can take several minutes. If interrupted, reopen this page in 10 minutes. Nothing is
              deleted automatically.
            </p>
          ) : (
            <>
              {!!unrated && prepare && confirm === 'prepare' && (
                <p className="appleHold">
                  Apple lists no content rating for either copy of {count(unrated, 'selected song')}. The
                  recording codes, credits and runtimes match.
                </p>
              )}
              {!!removed && !expired && (prepare || ready) && (
                <p className="appleHold">
                  Deleting the old copies removes {count(removed, 'playlist entry', 'playlist entries')} in
                  total. Preferred copies stay in place.
                </p>
              )}
              {prepare && confirm !== 'dismiss' && !(preview && expired) && (
                <>
                  <ul className="impactList">
                    <li>
                      <CheckCircle2 />
                      {library
                        ? 'Save ' + count(library, 'preferred version') + ' to your library'
                        : 'Preferred versions already saved'}
                    </li>
                    {additions > 0 && (
                      <li>
                        <ListPlus />
                        <span>
                          Append {count(additions, 'track')} to{' '}
                          {playlistCount
                            ? count(playlistCount, 'private playlist')
                            : 'your private playlists'}
                          {additions > 1 ? ' in their original relative order' : ''}
                        </span>
                      </li>
                    )}
                    <li>
                      <ListMusic />
                      <span>
                        Collect old copies in <strong>{name}</strong>, a private playlist
                      </span>
                    </li>
                  </ul>
                  <p>You remove the old copies on a Mac. Favorites and play history may not carry over.</p>
                </>
              )}
              {batch.reason && <p className="appleHold">{batch.reason}</p>}
              {canRemove && <Instructions batch={batch} />}
              {ready && expired && <p>Already removed the songs? Verify cleanup instead.</p>}
              {phase === 'partial' && (
                <p>Wait for Music to sync, then verify again. Don’t delete more tracks yet.</p>
              )}
              {phase === 'done' && (
                <p>
                  Old copies are gone. We confirmed the preferred versions in your library and checked
                  affected playlists.
                </p>
              )}
              {confirm !== 'dismiss' &&
                phase !== 'done' &&
                !(preview && expired) &&
                (canRemove ? (
                  <Copies items={chosen} preview={false} />
                ) : (
                  <details className="batchDetails">
                    <summary>
                      View {count(chosen.length, 'song')}
                      <ChevronDown size={16} />
                    </summary>
                    <Copies items={chosen} preview={preview} />
                  </details>
                ))}
              {error && <p role="alert">{error}</p>}
              {confirm === 'dismiss' ? (
                <>
                  <p>You’ll lose the verification progress. Everything in Apple Music stays as it is.</p>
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
                    <button
                      className="bare"
                      onClick={() => (phase === 'done' ? run('dismiss') : ask('dismiss'))}
                    >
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
        </div>
      )}
    </section>
  )
}
