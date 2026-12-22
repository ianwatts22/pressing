import { useState, useEffect, useMemo } from 'react'
import { Modal } from './parts'
import { siApplemusic } from 'simple-icons'
import { History, ArrowUpRight, ChevronDown, Disc3, Search, ListMusic, ChevronRight } from 'lucide-react'
import { ConvexError } from 'convex/values'
import type { FunctionReturnType } from 'convex/server'
import { useQuery } from 'convex/react'
import { AppleMaintenance } from './AppleMaintenance'
import { AppleBatch } from './AppleBatch'
import { api } from '../convex/_generated/api'
import { choice, choices, type Choice } from './duplicateChoice'
import type { Advice } from '../engine/duplicateReview'
import './appleReview.css'

type Audit = FunctionReturnType<typeof api.pairRunner.scan>
type Copy = Audit['duplicateExamples'][number]['other'][number]
type Match = Omit<Audit['duplicateExamples'][number], 'recordingCode'> & {
  advice?: Advice
  reason?: string
  transfer?: boolean
  savedPick?: { album: string; id: string; advice?: Advice }
  catalog?: boolean
}

function alternatives(audit: Audit): Match[] {
  const saved = new Map<string, Match['savedPick']>()
  for (const group of audit.reviewExamples) {
    if (group.advice?.choice !== 'prefer') continue
    for (const copy of group.other)
      saved.set(copy.id, { album: group.keep, id: group.keepId, advice: group.advice })
  }
  return audit.details.flatMap((item) => {
    const lead = item.alternate
    const keep = item.to ?? item.reviewTo ?? lead?.album
    const keepId = item.toId ?? item.reviewToId ?? lead?.id
    if (!keep || !keepId) return []
    const catalog = lead ? !lead.saved : (item.to ? item.status : item.reviewOrigin) === 'catalog'
    return [
      {
        title: item.title,
        artist: item.artist,
        keep,
        keepId,
        other: [{ album: item.from, id: item.fromId, playlists: item.playlists }],
        transfer: item.transfer,
        advice: item.advice,
        catalog,
        savedPick: catalog && item.advice?.choice === 'prefer' ? saved.get(item.fromId) : undefined,
        reason: item.to
          ? undefined
          : lead
            ? {
                timing: 'The recording code matches, but the other details don’t confirm the same version.',
                linked:
                  'MusicBrainz links the recording codes, but Apple lists different codes. Keep the original.',
                code: 'The title and timing agree, but the recording codes differ. Keep the original.',
              }[lead.basis]
            : item.reviewReason || 'Keep the original.',
      },
    ]
  })
}

function Album({ id, album }: { id: string; album: string }) {
  const title = album || 'Unknown album'
  return /^\d+$/.test(id) ? (
    <a href={'https://music.apple.com/song/' + id} target="_blank" rel="noreferrer">
      {title} <ArrowUpRight size={14} aria-hidden="true" />
    </a>
  ) : (
    <span>{title}</span>
  )
}

function Positions({ playlists }: Pick<Copy, 'playlists'>) {
  if (!playlists.length) return <p>No playlist positions verified.</p>
  return (
    <ul>
      {playlists.map(({ name, positions }, index) => (
        <li key={index}>
          {name} · {positions.map((n) => '#' + n).join(', ')}
        </li>
      ))}
    </ul>
  )
}

function Result({ row, compilation }: { row: Match; compilation: boolean }) {
  const tier = choice(!row.reason, row.advice)
  return (
    <details className="appleMatch">
      <summary>
        <span>
          <strong>{row.title}</strong>
          <span>{row.artist}</span>
          {row.savedPick && <span className="applePick">Pick · {row.savedPick.album}</span>}
          {tier !== 'Keep all' && !row.savedPick && (
            <span className="applePick">
              {row.catalog ? 'Catalog' : 'Pick'} · {row.keep}
            </span>
          )}
        </span>
        <ChevronDown aria-hidden="true" size={18} />
      </summary>
      <div className="appleEvidence">
        <p>
          {row.savedPick?.advice?.reason ||
            row.advice?.reason ||
            row.reason ||
            (compilation
              ? 'Recording code and rating match. Durations agree within one second.'
              : 'Recording code, credits, duration and rating match.')}
        </p>
        {row.savedPick && (
          <div>
            <small>Preferred · In your library</small>
            <Album {...row.savedPick} />
          </div>
        )}
        <div>
          <small>
            {row.savedPick
              ? 'Optional alternative'
              : tier === 'Keep all'
                ? 'Alternative'
                : tier === 'Likely'
                  ? 'Suggested'
                  : 'Preferred'}{' '}
            · {row.catalog ? 'Apple Music catalog' : 'In your library'}
          </small>
          <Album id={row.keepId} album={row.keep} />
        </div>
        {row.other.map((copy, i) => (
          <div key={i}>
            <small>{compilation ? 'Compilation' : 'Other copy'} · In your library</small>
            <Album {...copy} />
            <Positions playlists={copy.playlists} />
          </div>
        ))}
      </div>
    </details>
  )
}

function Breakdown({ result }: { result: Audit['coverageBreakdown'] }) {
  if (!result || !(result.groups || result.catalog || result.unrated || result.unratedLater)) return null
  const { groups, eligible, planned, excluded, catalog } = result
  return (
    <details className="appleCoverage appleImpact batchBreakdown">
      <summary>
        {eligible} of {groups} duplicate groups qualify
      </summary>
      <ul>
        <li>
          <span>Available to select</span> <strong>{planned}</strong>
        </li>
        {eligible > planned && (
          <li>
            <span>Eligible for a later batch</span> <strong>{eligible - planned}</strong>
          </li>
        )}
        {excluded.map(({ reason, count }) => (
          <li key={reason}>
            <span>{reason}</span>
            <strong>{count}</strong>
          </li>
        ))}
      </ul>
      {!!result.overlaps && (
        <p>
          {result.overlaps} {result.overlaps === 1 ? 'group includes' : 'groups include'} both copies in a
          playlist. These start unchecked because removing a copy shortens that playlist.
        </p>
      )}
      {!!result.unrated && (
        <p>
          {result.unrated} additional pairs have no content rating on either copy. Select these individually.
        </p>
      )}
      {!!result.unratedLater && (
        <p>
          {result.unratedLater} more unrated pairs didn’t fit this preview. Scan again after finishing a
          batch.
        </p>
      )}
      {catalog > 0 && (
        <p>
          The plan also includes {catalog} {catalog === 1 ? 'replacement' : 'replacements'} from the Apple
          Music catalog.
        </p>
      )}
    </details>
  )
}

function Coverage({ audit }: { audit: Audit }) {
  const missing = [
    [audit.skipped, 'unreadable library entries'],
    [audit.playlistSkips, 'unreadable playlist entries'],
    [audit.countMismatches, 'playlists with unexpected track counts'],
    [audit.degraded, 'incomplete catalog results'],
    [audit.uncheckedCodes, 'recording codes left to check'],
  ].filter(([n]) => n)
  if (!missing.length && !audit.search?.incomplete) return null
  return (
    <details className="appleCoverage">
      <summary>Some entries couldn’t be verified</summary>
      <ul>
        {audit.search?.incomplete && <li>Apple catalog search was partial.</li>}
        {missing.map(([n, text]) => (
          <li key={text}>
            {n} {text}
          </li>
        ))}
      </ul>
      <p>Some entries lack track details. Only independently verified replacements qualify for cleanup.</p>
    </details>
  )
}

function PlaylistImpact({ audit }: { audit: Audit }) {
  const plan = audit.recovery
  if (!plan?.slots)
    return plan?.blocked ? (
      <p className="appleHold">Couldn’t map every playlist position across all results.</p>
    ) : null
  return (
    <details className="appleCoverage appleImpact">
      <summary>
        Playlist impact · {plan.slots.toLocaleString()} {plan.slots === 1 ? 'position' : 'positions'} in{' '}
        {plan.playlists.length} {plan.playlists.length === 1 ? 'playlist' : 'playlists'}
      </summary>
      <p>
        This includes suggestions outside the cleanup plan. Each position counts once across both tabs.
        Replacements go to the end of playlists.
      </p>
      {plan.blocked && <p className="appleHold">Some positions couldn’t be confirmed.</p>}
      <ul>
        {[...plan.playlists]
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
          .map((list) => (
            <li key={list.id}>
              <span>{list.name || 'Untitled playlist'}</span> <strong>{list.count.toLocaleString()}</strong>
            </li>
          ))}
      </ul>
    </details>
  )
}

function Matches({ audit, compilation, picks }: { audit: Audit; compilation: boolean; picks: Match[] }) {
  const strong = compilation ? audit.alreadySaved + audit.catalogMatches : audit.recordingGroups
  const uncertain = compilation
    ? audit.reviewCatalog + audit.reviewSaved + (audit.search?.leads ?? 0)
    : audit.reviewGroups
  const likely = (compilation ? audit.suggestedReleases : audit.suggestedGroups) ?? 0
  const totals = { Matched: strong, Likely: likely, 'Keep all': uncertain - likely }
  const [tier, setTier] = useState<Choice>(choices.find((key) => totals[key]) ?? 'Matched')
  const [transfer, onlyTransfer] = useState(false)
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(20)
  const candidates: Match[] = compilation
    ? picks
    : tier === 'Matched'
      ? audit.duplicateExamples
      : audit.reviewExamples
  const rows = candidates.filter((row) => choice(!row.reason, row.advice) === tier)
  const query = search.trim().toLowerCase()
  const shown = rows.filter((row) => {
    if (transfer && !row.transfer) return false
    if (!query) return true
    return [
      row.title,
      row.artist,
      row.keep,
      row.savedPick?.album ?? '',
      ...row.other.flatMap((copy) => [copy.album, ...copy.playlists.map((p) => p.name)]),
    ].some((value) => value.toLowerCase().includes(query))
  })
  const total = totals[tier]
  return (
    <>
      <div className="appleTier" role="group" aria-label="Match strength">
        {choices.map((key) => (
          <button
            key={key}
            aria-pressed={tier === key}
            onClick={() => {
              setTier(key)
              setLimit(20)
            }}
          >
            {key} <span>{totals[key]}</span>
          </button>
        ))}
      </div>
      <p>
        {tier === 'Keep all'
          ? 'Leave these as they are. The versions may differ.'
          : tier === 'Likely'
            ? 'Suggested picks based on recording codes, credits and timing. Some ratings are missing.'
            : compilation
              ? 'Artist releases that match your compilation tracks. Some also appear in Duplicates.'
              : 'Preferred copies with matching recording codes, credits, timing and ratings.'}
      </p>
      <div className="appleSearch">
        <Search size={17} aria-hidden="true" />
        <input
          type="search"
          placeholder="Song, artist, album or playlist"
          aria-label="Filter tracks"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setLimit(20)
          }}
        />
      </div>
      {compilation && audit.transferEntries > 0 && (
        <label className="appleFilter">
          <input
            type="checkbox"
            checked={transfer}
            onChange={(e) => {
              onlyTransfer(e.target.checked)
              setLimit(20)
            }}
          />
          Only tracks in the transfer playlist
        </label>
      )}
      {rows.length < total && (
        <p>
          Details available for {rows.length} of {total} results.
        </p>
      )}
      {!shown.length && (
        <p role="status">
          {query || transfer
            ? 'No tracks match these filters.'
            : total
              ? 'Track details unavailable.'
              : 'No matches in this group.'}
        </p>
      )}
      {shown.slice(0, limit).map((row) => (
        <Result
          key={JSON.stringify([tier, row.keepId, row.other[0]?.id])}
          row={row}
          compilation={compilation}
        />
      ))}
      {shown.length > limit && (
        <button className="appleMore" onClick={() => setLimit(limit + 20)}>
          Show more · {shown.length - limit} left
        </button>
      )}
    </>
  )
}

function Report({ audit }: { audit: Audit }) {
  const picks = useMemo(() => alternatives(audit), [audit])
  const noAlternative =
    audit.compilationEntries -
    audit.alreadySaved -
    audit.catalogMatches -
    audit.reviewSaved -
    audit.reviewCatalog -
    (audit.search?.leads ?? 0)
  const [compilation, setCompilation] = useState(picks.length > 0)
  return (
    <>
      <p role="status">
        Scan results · {audit.library.toLocaleString()} songs · {audit.playlists.toLocaleString()} playlists
      </p>
      <PlaylistImpact audit={audit} />
      <Coverage audit={audit} />
      <div className="appleKinds" role="group" aria-label="Findings">
        <button aria-pressed={compilation} onClick={() => setCompilation(true)}>
          Compilations
        </button>
        <button aria-pressed={!compilation} onClick={() => setCompilation(false)}>
          Duplicates
        </button>
      </div>
      {compilation && noAlternative > 0 && (
        <p>
          No clear alternative for {noAlternative.toLocaleString()} other compilation{' '}
          {noAlternative === 1 ? 'track' : 'tracks'}.
        </p>
      )}
      <Matches key={String(compilation)} compilation={compilation} picks={picks} audit={audit} />
    </>
  )
}

function Scanning() {
  const [start] = useState(Date.now)
  const [seconds, elapsed] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => elapsed(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [start])
  return (
    <>
      <div className="appleProgress">
        <Disc3 aria-hidden="true" />
        <strong role="status">Checking your library…</strong>
        <span>
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </span>
      </div>
      <p>Keep this page open. A large library can take several minutes.</p>
    </>
  )
}

function failure(error: unknown) {
  if (error instanceof ConvexError) {
    switch (error.data?.code) {
      case 'busy':
        return 'A scan or sync is already running. Try again when it finishes.'
      case 'cooldown':
        return 'Scans are temporarily paused. Try again later.'
      case 'reconnect':
        return 'Apple Music access expired. Reconnect your account before scanning.'
      case 'denied':
        return 'This account doesn’t have access to the connected library.'
    }
  }
  return 'Couldn’t complete the scan. Try again later.'
}

export function AppleReview({ scan, playlist }: { scan: () => Promise<Audit>; playlist?: () => void }) {
  const [manage, showManage] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState<Audit>()
  const batch = useQuery(api.users.cleanupStatus, {})
  useEffect(() => {
    if (batch && batch.phase !== 'preview') setReport(undefined)
  }, [batch?.phase])
  async function start() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      setReport(await scan())
    } catch (e) {
      setError(failure(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="appleReview" aria-label={playlist ? 'Find duplicates' : 'Apple Music cleanup'}>
      <div className="cleanupHeading">
        <h1>
          {playlist && !report && !busy && !batch ? (
            'Find duplicates'
          ) : (
            <>
              <svg
                aria-label="Apple Music"
                role="img"
                width="28"
                height="28"
                viewBox="0 0 24 24"
                fill="#fb3359"
              >
                <path d={siApplemusic.path} />
              </svg>
              Library cleanup
            </>
          )}
        </h1>
        <button
          className="bare iconAction"
          aria-label="Scan history and settings"
          onClick={() => showManage(true)}
        >
          <History />
          <span>Scan history</span>
        </button>
      </div>
      {manage && (
        <Modal title="Library scans" close={() => showManage(false)}>
          <AppleMaintenance expanded />
          {playlist && !busy && batch && batch.phase !== 'preparing' && batch.phase !== 'checking' && (
            <button onClick={playlist}>
              <ListMusic />
              Check one playlist
            </button>
          )}
        </Modal>
      )}
      {busy ? (
        <Scanning />
      ) : batch === undefined ? (
        <p role="status">Checking for a cleanup plan…</p>
      ) : batch || report ? (
        <>
          {error && <p role="alert">{error}</p>}
          {batch ? (
            <AppleBatch
              key={batch.ticket}
              batch={batch}
              rescan={start}
              onDismiss={() => setReport(undefined)}
            >
              <Breakdown result={batch.coverageBreakdown ?? report?.coverageBreakdown} />
            </AppleBatch>
          ) : (
            <Breakdown result={report?.coverageBreakdown} />
          )}
          {report && (!batch || batch.phase === 'preview') && (
            <>
              {!batch && report.batchReason && <p className="appleHold">{report.batchReason}</p>}
              {batch ? (
                <details className="fullReport">
                  <summary>Full library report</summary>
                  <Report audit={report} />
                </details>
              ) : (
                <Report audit={report} />
              )}
            </>
          )}
        </>
      ) : (
        <>
          <p>Choose what to scan. Your music stays unchanged.</p>
          {error && <p role="alert">{error}</p>}
          <div className="scanChoices">
            <button onClick={start}>
              <svg viewBox="0 0 24 24" fill="#fb3359">
                <path d={siApplemusic.path} />
              </svg>
              <span>
                <strong>Scan Apple Music</strong>All saved songs and their playlists
              </span>
              <ChevronRight />
            </button>
            {playlist && (
              <button onClick={playlist}>
                <ListMusic />
                <span>
                  <strong>Check one playlist</strong>Search Spotify or Apple Music, or paste a link
                </span>
                <ChevronRight />
              </button>
            )}
          </div>
          <AppleMaintenance />
        </>
      )}
    </section>
  )
}
