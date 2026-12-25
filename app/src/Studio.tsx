import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  Download,
  Headphones,
  Link2,
  Plus,
  Search,
  Share2,
  Bookmark,
} from 'lucide-react'
import { demo, identity, planner, manifest, suggest, type Batch, type Row, type State } from '../engine'
import './workspace.css'
import { Brand, Cover, Listen, Modal, ServiceName, facts } from './parts'
import { GlassRecord, PassedRecord } from './art'
import { date, download, load, saveLinks, setDemo, storedChoices, storedLinks } from './library'
import { Links, Received, Share, type InitialRevision } from './Links'
import { Import } from './Import'
import { readHash, summarizeChange, type SavedLink } from './sharing'
import { MusicHome } from './MusicHome'
import { Duplicates } from './Duplicates'
import { capture } from './analytics'
import { accountUrl, hasAccounts } from './accountLinks'

const LibraryMatch = lazy(() => import('./LibraryMatch'))

function legacyRoute(params: URLSearchParams) {
  if (!hasAccounts || params.has('links') || params.has('tracklist')) return
  if (params.has('duplicates')) return accountUrl('scan')
  if (params.has('new')) return accountUrl('sync')
  if (params.has('share')) return accountUrl('share')
}

type Panel = 'share' | 'links' | 'import' | 'library' | null
const label: Record<State, string> = {
  add: 'New match',
  reuse: 'In library',
  present: 'In list',
  skip: 'Skipped',
  review: 'Review',
}

class LinkError extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    capture('share_open_failed', { result: 'unavailable' })
  }
  render() {
    return this.state.failed ? (
      <div className="empty">
        <h2>We couldn’t open this link</h2>
        <p>Check the link or try again later.</p>
        <a href={location.pathname}>Back to Pass the Set</a>
      </div>
    ) : (
      this.props.children
    )
  }
}

export function Studio() {
  const [hash, setHash] = useState(location.hash)
  const [comparison, compare] = useState<{
    id: string
    destinationRole: Batch['destinationRole']
    destination: Batch['destination']
    scope: Batch['scope']
  }>()
  const [params] = useState(() => new URLSearchParams(location.search))
  const [current, setCurrent] = useState<Batch | null>(() =>
    params.get('demo') === 'dj' ? setDemo() : params.get('demo') === 'playlist' ? demo() : null,
  )
  const [links, store] = useState(() => load<SavedLink[]>(storedLinks, []))
  const [panel, setPanel] = useState<Panel>(() =>
    location.hash
      ? null
      : params.has('links')
        ? 'links'
        : params.has('tracklist') || (!hasAccounts && (params.has('new') || params.has('share')))
          ? 'import'
          : null,
  )
  const [matching, setMatching] = useState(false)
  const [notice, setNotice] = useState('')
  const [session, setSession] = useState(0)
  const [choices, setChoices] = useState(() => load<Record<string, string>>(storedChoices, {}))
  const redirect = !current && !hash.startsWith('#listen') && legacyRoute(params)
  useEffect(() => {
    if (redirect && new URL(redirect, location.href).href !== location.href) location.replace(redirect)
  }, [redirect])
  useEffect(() => {
    const change = () => {
      setMatching(false)
      setHash(location.hash)
      setPanel(null)
    }
    const refresh = (e: StorageEvent) => {
      if (e.key === storedLinks) store(load(storedLinks, []))
    }
    window.addEventListener('storage', refresh)
    window.addEventListener('hashchange', change)
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('storage', refresh)
    }
  }, [])
  useEffect(() => {
    const timeout = setTimeout(() => setNotice(''), 4200)
    return () => clearTimeout(timeout)
  }, [notice])
  function update(link: SavedLink, remove = false) {
    const next = links.filter((l) => l.id !== link.id)
    if (!remove) next.unshift({ ...links.find((l) => l.id === link.id), ...link })
    store(next)
    try {
      saveLinks(next)
    } catch {
      setNotice('Browser storage unavailable. Keep this tab open to retain editing access.')
    }
  }
  function save(next: Record<string, string>) {
    setChoices(next)
    try {
      localStorage.setItem(storedChoices, JSON.stringify(next))
      setNotice('Choices saved in this browser')
    } catch {
      setNotice('Changes apply to this tab only. Storage unavailable.')
    }
  }
  function open(b: Batch) {
    setMatching(false)
    compare(undefined)
    history.replaceState(
      null,
      '',
      location.pathname +
        (b.scope[0] === 'demo-set' ? '?demo=dj' : b.scope[0] === 'sample' ? '?demo=playlist' : ''),
    )
    setHash('')
    setCurrent(b)
    setSession((s) => s + 1)
    setPanel(null)
    window.scrollTo(0, 0)
  }
  const link = readHash(hash)
  const invalidShare = hash.startsWith('#listen') && !link
  const invalidShareCaptured = useRef(false)
  useEffect(() => {
    if (!invalidShare) {
      invalidShareCaptured.current = false
      return
    }
    if (invalidShareCaptured.current) return
    invalidShareCaptured.current = true
    capture('share_open_failed', { result: 'validation' })
  }, [invalidShare])
  const close = () => {
    if (!current && !location.hash) history.replaceState(null, '', location.pathname)
    setPanel(null)
  }
  function render(batch: Batch, shared?: SavedLink, initial?: InitialRevision) {
    const saved = links.find((l) => l.id === shared?.id)
    const view: Batch =
      shared && comparison?.id === shared.id
        ? {
            ...batch,
            destination: comparison.destination,
            destinationRole: comparison.destinationRole,
            scope: [comparison.scope[0], batch.scope[1], comparison.scope[2], comparison.scope[3]],
          }
        : batch
    const rowsProps = {
      shared,
      initial,
      choices,
      save,
      open,
      setPanel,
      notify: setNotice,
      saved,
      follow: () => {
        if (shared) {
          update(shared)
          capture('share_followed', {
            mode: shared.mode,
            kind: batch.scope[1] === 'DJ set' ? 'set' : 'playlist',
            existing: !!saved,
          })
        }
      },
    }
    function match(b: Batch) {
      if (!shared) return open(b)
      compare({
        id: shared.id,
        scope: b.scope,
        destination: b.destination,
        destinationRole: b.destinationRole,
      })
      setPanel(null)
    }
    function workspace(data: Batch) {
      return (
        <Workspace
          key={shared?.id ?? session}
          {...rowsProps}
          batch={data}
          sharing={panel === 'share'}
          book={{ links, update, close }}
        />
      )
    }
    if (hasAccounts && (matching || panel === 'library')) {
      return (
        <Suspense fallback={<p role="status">Opening your library…</p>}>
          <LibraryMatch
            key={shared?.id ?? session}
            current={view}
            visible={panel === 'library'}
            close={() => {
              setMatching(true)
              close()
            }}
          >
            {workspace}
          </LibraryMatch>
        </Suspense>
      )
    }
    return (
      <>
        {workspace(view)}
        {!hasAccounts && panel === 'library' && (
          <Import current={view} close={close} open={match} reset={reset} />
        )}
      </>
    )
  }
  function reset() {
    if (confirm('Forget all saved match choices in this browser?')) save({})
  }
  if (!link && !invalidShare && !current) {
    if (redirect) return <a href={redirect}>Continue to your account</a>
    if (!hasAccounts && params.has('duplicates')) return <Duplicates />
    return (
      <>
        <MusicHome onLinks={() => setPanel('links')} />
        {panel === 'links' && <Links links={links} update={update} close={close} />}
        {panel === 'import' && (
          <Import
            intent={params.has('tracklist') || params.has('share') ? 'share' : 'compare'}
            close={close}
            open={open}
            reset={reset}
          />
        )}
      </>
    )
  }
  return (
    <>
      <header className="studioBar">
        <div className="wrap">
          <Brand />
          <button className="bare" onClick={() => setPanel('links')}>
            <Link2 />
            Links{links.length ? ' (' + links.length + ')' : ''}
          </button>
          {hasAccounts ? (
            <a className="syncLink" href={accountUrl('sync')}>
              Sync playlists
            </a>
          ) : (
            <button onClick={() => setPanel('import')}>
              <Plus />
              New playlist
            </button>
          )}
        </div>
      </header>
      <main className="wrap studioPage">
        {link ? (
          <LinkError key={hash}>
            <Received link={link}>{render}</Received>
          </LinkError>
        ) : invalidShare ? (
          <div className="empty">
            <h1>This link is incomplete</h1>
            <p>Ask the sender for the full address, including the part after #.</p>
            <a href="/studio?demo=playlist">Try the demo</a>
          </div>
        ) : (
          current && render(current)
        )}
        <footer>
          Preview only · No account changes
          {hasAccounts && (
            <a href={accountUrl()} target="_blank" rel="noreferrer">
              Account
            </a>
          )}
          <a href="https://github.com/ianwatts22/pressing" target="_blank" rel="noreferrer">
            GitHub
          </a>
        </footer>
      </main>
      {panel === 'links' && <Links links={links} update={update} close={close} />}
      {!hasAccounts && panel === 'import' && <Import close={close} open={open} reset={reset} />}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </>
  )
}

type WorkspaceProps = {
  batch: Batch
  shared?: SavedLink
  initial?: InitialRevision
  choices: Record<string, string>
  save: (next: Record<string, string>) => void
  open: (b: Batch) => void
  setPanel: (p: Panel) => void
  notify: (s: string) => void
  saved?: SavedLink
  follow: () => void
  sharing: boolean
  book: Omit<Parameters<typeof Share>[0], 'batch' | 'omitted'>
}

function Workspace({
  batch,
  shared,
  initial,
  choices,
  save,
  open,
  setPanel,
  notify,
  saved,
  follow,
  sharing,
  book,
}: WorkspaceProps) {
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [selected, select] = useState(batch.scope[0] === 'demo-set' ? 1 : 0)
  const [limit, setLimit] = useState(100)
  const baseline = initial?.revision
  const original = initial?.source ?? batch.source
  const delta = useMemo(() => summarizeChange(original, batch.source), [original, batch.source])
  const [mobileTrack, setMobileTrack] = useState<string | null>(null)
  useEffect(() => {
    const small = matchMedia('(max-width: 800px)')
    const reset = () => setMobileTrack(null)
    small.addEventListener('change', reset)
    return () => small.removeEventListener('change', reset)
  }, [])
  // Matching reads the whole library, so only repeat it for new tracks. Compare the parts because a
  // received link rebuilds its batch on every render.
  const decisions = useMemo(() => planner(batch), [batch.source, batch.destination, ...batch.scope])
  const rows = useMemo(() => decisions(choices), [decisions, choices])
  const lastComparison = useRef<{ destination: Batch['destination']; revision?: number } | null>(null)
  const isSet = batch.scope[1] === 'DJ set'
  const sample = batch.scope[0] === 'sample' || batch.scope[0] === 'demo-set'
  const comparing = batch.destination.length > 0
  const omitted = new Set(rows.flatMap((r, i) => (r.state === 'skip' ? [i] : [])))
  const counts = { review: 0, reuse: 0, add: 0, present: 0, skip: 0 }
  for (const row of rows) counts[row.state]++
  useEffect(() => {
    if (!batch.destination.length) return
    if (
      lastComparison.current?.destination === batch.destination &&
      lastComparison.current.revision === shared?.revision
    )
      return
    lastComparison.current = { destination: batch.destination, revision: shared?.revision }
    capture('comparison_completed', {
      kind: isSet ? 'set' : 'playlist',
      origin: sample ? 'demo' : shared ? 'shared' : 'library',
      from: batch.scope[1],
      to: batch.scope[2],
      size: batch.source.length,
      add: counts.add,
      reuse: counts.reuse,
      present: counts.present,
      review: counts.review,
    })
  }, [
    batch.destination,
    batch.scope,
    batch.source.length,
    counts.add,
    counts.reuse,
    counts.present,
    counts.review,
    isSet,
    sample,
    shared,
  ])
  const tabs: [string, string, number][] = [['all', 'All', rows.length]]
  if (comparing)
    tabs.push(
      ['review', 'Review', counts.review],
      ['ready', 'Ready', counts.reuse + counts.add],
      ['present', 'In list', counts.present],
    )
  if (counts.skip || filter === 'skip') tabs.push(['skip', 'Skipped', counts.skip])
  const visible = rows.flatMap(({ song, state }, i) => {
    if (filter !== 'all' && filter !== state && !(filter === 'ready' && ['reuse', 'add'].includes(state)))
      return []
    if (![song.title, song.album, song.artist].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
      return []
    return [i]
  })
  const index = visible.slice(0, limit).includes(selected) ? selected : visible[0]
  const current = index !== undefined ? rows[index] : undefined
  const suggestion = isSet && index !== undefined ? suggest(rows, index) : null
  const inspecting = !!current && current.key === mobileTrack
  const title = comparing ? 'Review match' : 'Track details'
  function decide(choice: string | null) {
    setMobileTrack(null)
    if (!current) return
    const next = { ...choices }
    if (choice === null) delete next[current.key]
    else next[current.key] = choice
    save(next)
    capture('match_reviewed', {
      action: choice === null ? 'clear' : choice === 'skip' ? 'skip' : 'select',
      kind: isSet ? 'set' : 'playlist',
    })
  }
  function exportFile() {
    if (comparing) {
      const result = manifest(rows, batch.scope)
      download('pressing-plan', { ...result, name: batch.name })
      notify(result.append.length + ' proposed additions. Unresolved tracks excluded.')
      capture('plan_exported', {
        kind: isSet ? 'set' : 'playlist',
        size: result.append.length,
      })
    } else {
      download('pressing-tracklist', {
        name: batch.name,
        tracks: batch.source.filter((_, i) => !omitted.has(i)),
      })
      capture('tracklist_exported', {
        kind: isSet ? 'set' : 'playlist',
        size: rows.length - omitted.size,
      })
    }
  }
  function pick(i: number) {
    select(i)
    if (matchMedia('(max-width: 800px)').matches) setMobileTrack(rows[i]!.key)
  }
  const detail = (
    <aside hidden={!current} aria-label="Selected track">
      {current && (
        <>
          <div className="line">
            <h2>{title}</h2>
            {comparing ? (
              <span className={'status ' + current.state}>{label[current.state]}</span>
            ) : (
              current.song.time && <span>{current.song.time}</span>
            )}
          </div>
          <div className="source">
            <Cover track={current.song} size={60} />
            <div>
              <b>{current.song.title}</b>
              <small>{current.song.artist}</small>
              <small>{[current.song.album, facts(current.song)].filter(Boolean).join(' · ')}</small>
            </div>
          </div>
          {suggestion && (
            <p className="reason">
              Fits <strong>{suggestion.playlist}</strong> with{' '}
              {suggestion.neighbors.slice(0, 2).join(' and ')}.
            </p>
          )}
          {comparing ? (
            <Releases key={current.key} row={current} to={batch.scope[2]} decide={decide} />
          ) : (
            <Listen song={current.song} />
          )}
          {(!shared || comparing) && (
            <div className="controls">
              {current.remembered && (
                <button className="text" onClick={() => decide(null)}>
                  Reset choice
                </button>
              )}
              {current.state !== 'skip' && (
                <button className="text" onClick={() => decide('skip')}>
                  Skip track
                </button>
              )}
            </div>
          )}
          {!comparing && shared && (
            <p className="reason">
              {shared.mode === 'sync'
                ? 'Follow to save this link and see new versions.'
                : 'This snapshot stays the same.'}{' '}
            </p>
          )}
        </>
      )}
    </aside>
  )
  const latest = shared && (saved?.revision ?? baseline ?? 0) < shared.revision
  return (
    <div className="reviewDesk">
      {sample && (
        <div className="sampleNotice">
          <span>
            <strong>Demo</strong> · Sample tracks only
          </span>
          <button
            className="text"
            aria-label={isSet ? 'Try playlist demo' : 'Try DJ set demo'}
            onClick={() => {
              capture('demo_switched', { kind: isSet ? 'playlist' : 'set' })
              open(isSet ? demo() : setDemo())
            }}
          >
            <Headphones />
            {isSet ? 'Playlist demo' : 'DJ set demo'}
          </button>
        </div>
      )}
      <div className={shared ? 'hero passed' : 'hero'}>
        {shared ? <PassedRecord /> : <GlassRecord />}
        <div className="overview">
          <h1 className={batch.name.length > 28 ? 'longName' : undefined}>{batch.name}</h1>
          <div className="route">
            {shared ? 'Passed to you' : <ServiceName name={batch.scope[1]} />}
            {comparing && (
              <>
                <ArrowRight />
                <ServiceName name={batch.scope[2]} />
              </>
            )}
            {shared && <> · {shared.mode === 'sync' ? 'Sync v' + shared.revision : 'Snapshot'}</>}
          </div>
          <p>
            {rows.length} {rows.length === 1 ? 'track' : 'tracks'}
            {comparing && (
              <>
                {' · '}
                {counts.review ? counts.review + ' to review' : 'Review complete'}
                {batch.scope[3] && <span title="Storefront"> · {batch.scope[3]}</span>}
              </>
            )}
            {shared ? ' · Expires ' + date(shared.expiresAt) : ''}
          </p>
        </div>
        <div className="actions">
          <div className="buttonRow">
            {!shared ? (
              <button
                className="primary"
                disabled={omitted.size === rows.length}
                onClick={() => {
                  capture('share_started', {
                    kind: isSet ? 'set' : 'playlist',
                    size: rows.length - omitted.size,
                  })
                  setPanel('share')
                }}
              >
                <Share2 />
                Share
              </button>
            ) : (
              <button className="primary" onClick={() => setPanel('library')}>
                {comparing ? (hasAccounts ? 'Refresh library' : 'Change library') : 'Match my library'}
              </button>
            )}
            {shared ? (
              <button disabled={!!saved && !latest} onClick={follow}>
                {saved && !latest ? <Check /> : <Bookmark />}
                {saved && !latest
                  ? 'Saved'
                  : saved
                    ? 'Save revision'
                    : shared.mode === 'sync'
                      ? 'Follow'
                      : 'Save'}
              </button>
            ) : (
              <button className="export" onClick={exportFile}>
                <Download />
                {comparing ? 'Export plan' : 'Download list'}
              </button>
            )}
          </div>
          {!sample &&
            (shared ? (
              <button className="text" onClick={exportFile}>
                <Download />
                {comparing ? 'Export plan' : 'Download tracklist'}
              </button>
            ) : (
              <button className="text" onClick={() => setPanel('library')}>
                {comparing ? (hasAccounts ? 'Refresh library' : 'Change destination') : 'Match my library'}
              </button>
            ))}
        </div>
      </div>
      {latest && (
        <p className="update" role="status">
          New revision · Version {shared.revision}. {baseline !== shared.revision ? delta : ''}{' '}
          {comparing ? 'Your private matches have been recalculated.' : 'Your music accounts are unchanged.'}
        </p>
      )}
      <div className="workspace">
        <section className="queue" aria-label="Playlist">
          <div className="tools">
            <nav aria-label="Filter tracks">
              {tabs.map(([id, name, count]) => (
                <button
                  key={id}
                  aria-pressed={filter === id}
                  onClick={() => {
                    select(-1)
                    setFilter(id)
                    setLimit(100)
                  }}
                >
                  {name} <span>{count}</span>
                </button>
              ))}
            </nav>
            <label className="search">
              <Search />
              <input
                aria-label="Search tracks"
                type="search"
                placeholder="Search tracks"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  select(-1)
                  setLimit(100)
                }}
              />
            </label>
          </div>
          {visible.slice(0, limit).map((i) => {
            const { song, state } = rows[i]!
            return (
              <button key={i} className="track" aria-pressed={index === i} onClick={() => pick(i)}>
                <span className={'index' + (song.time ? ' stamp' : '')}>{song.time || i + 1}</span>
                <Cover track={song} />
                <span className="info">
                  <b>{song.title}</b>
                  <small>{song.artist}</small>
                </span>
                {(comparing || state === 'skip') && <span className={'status ' + state}>{label[state]}</span>}
                <ChevronRight />
              </button>
            )
          })}
          {!visible.length && (
            <div className="empty">
              <b>{filter === 'review' && !search ? 'All caught up' : 'No matching tracks'}</b>
              <button
                className="text"
                onClick={() => {
                  setFilter('all')
                  setSearch('')
                }}
              >
                Show all tracks
              </button>
            </div>
          )}
          {visible.length > limit && <button onClick={() => setLimit((n) => n + 100)}>Show more</button>}
        </section>
        {inspecting ? (
          <Modal title={title} close={() => setMobileTrack(null)}>
            {detail}
          </Modal>
        ) : (
          detail
        )}
      </div>
      {sharing && <Share {...book} batch={batch} omitted={omitted} />}
    </div>
  )
}

function Releases({ row, to, decide }: { row: Row; to: string; decide: (c: string) => void }) {
  return (
    <>
      {!(row.candidates.length === 1 && row.candidates[0]?.reasons.includes(row.reason)) && (
        <p className="reason">{row.reason}.</p>
      )}
      {row.candidates.length > 0 && <h3>Choose a release on {to}</h3>}
      {row.candidates.map(({ track: t, reasons }) => (
        <button
          key={t.id}
          className="option"
          aria-pressed={row.track?.id === t.id}
          disabled={!t.available}
          onClick={() => {
            if (
              reasons.length &&
              !confirm(reasons.join('. ') + '. Use “' + (t.album || t.title) + '” anyway?')
            )
              return
            decide(identity(t))
          }}
        >
          <span className="radio" />
          <span>
            <b>{t.album || 'Unknown album'}</b>
            {(t.title !== row.song.title || t.artist !== row.song.artist) && (
              <small>
                {t.artist} · {t.title}
              </small>
            )}
            <small>{facts(t)}</small>
            {reasons.length > 0 && <small className="warn">{reasons.join(' · ')}</small>}
          </span>
        </button>
      ))}
      {!row.candidates.length && <Listen song={row.song} />}
      <details>
        <summary>Track IDs and recording codes</summary>
        {[row.song, ...row.candidates.map((c) => c.track)].map((t, i) => (
          <p key={i}>
            <strong>
              {i === 0 ? 'Original' : to} · {t.album || t.title}
            </strong>
            <br />
            {t.id} · {t.isrc || 'No ISRC'}
          </p>
        ))}
      </details>
    </>
  )
}
