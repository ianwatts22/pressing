import { useState, useEffect, useMemo } from 'react'
import { ArrowLeft, ArrowUpRight, ChevronDown, Disc3, Search, ListMusic, ChevronRight } from 'lucide-react'
import { ConvexError } from 'convex/values'
import type { auditApple } from '../engine/appleCleanup'
import './appleReview.css'

type Audit = Awaited<ReturnType<typeof auditApple>>
type Copy = Audit['duplicateExamples'][number]['other'][number]
type Match = Audit['duplicateExamples'][number] & { reason?: string; transfer?: boolean; catalog?: boolean }

function alternatives(audit: Audit): Match[] {
  return audit.details.flatMap((item) => {
    const keep = item.to ?? item.reviewTo
    const keepId = item.toId ?? item.reviewToId
    if (!keep || !keepId) return []
    return [
      {
        title: item.title,
        artist: item.artist,
        keep,
        keepId,
        other: [{ album: item.from, id: item.fromId, playlists: item.playlists }],
        transfer: item.transfer,
        catalog: (item.to ? item.status : item.reviewOrigin) === 'catalog',
        reason: item.to ? undefined : item.reviewReason || 'Check this version before choosing.',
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
  return (
    <details className="appleMatch">
      <summary>
        <span>
          <strong>{row.title}</strong>
          <span>{row.artist}</span>
        </span>
        <ChevronDown aria-hidden="true" size={18} />
      </summary>
      <div className="appleEvidence">
        <p>
          {row.reason ||
            (compilation
              ? 'Recording code and rating match. Durations agree within one second.'
              : 'Recording code, credits, duration and rating match.')}
        </p>
        <div>
          <small>
            {row.reason ? 'Compare' : 'Preferred'} · {row.catalog ? 'Apple Music catalog' : 'In your library'}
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

function Coverage({ audit }: { audit: Audit }) {
  const missing = [
    [audit.skipped, 'unreadable library entries'],
    [audit.playlistSkips, 'unreadable playlist entries'],
    [audit.countMismatches, 'playlists with unexpected track counts'],
    [audit.degraded, 'incomplete catalog results'],
    [audit.uncheckedCodes, 'recording codes left to check'],
  ].filter(([n]) => n)
  if (!missing.length) return null
  return (
    <details className="appleCoverage">
      <summary>Some entries couldn’t be verified</summary>
      <ul>
        {missing.map(([n, text]) => (
          <li key={text}>
            {n} {text}
          </li>
        ))}
      </ul>
      <p>Check playlist positions before making any changes in Apple Music.</p>
    </details>
  )
}

function Matches({ audit, compilation, picks }: { audit: Audit; compilation: boolean; picks: Match[] }) {
  const strong = compilation ? audit.alreadySaved + audit.catalogMatches : audit.recordingGroups
  const uncertain = compilation ? audit.reviewCatalog + audit.reviewSaved : audit.reviewGroups
  const [review, setReview] = useState(!strong && !!uncertain)
  const [transfer, onlyTransfer] = useState(false)
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(20)
  const rows: Match[] = compilation
    ? picks.filter((row) => !!row.reason === review)
    : review
      ? audit.reviewExamples
      : audit.duplicateExamples
  const query = search.trim().toLowerCase()
  const shown = rows.filter((row) => {
    if (transfer && !row.transfer) return false
    if (!query) return true
    return [
      row.title,
      row.artist,
      row.keep,
      ...row.other.flatMap((copy) => [copy.album, ...copy.playlists.map((p) => p.name)]),
    ].some((value) => value.toLowerCase().includes(query))
  })
  const total = review ? uncertain : strong
  return (
    <>
      <div className="appleTier" role="group" aria-label="Match strength">
        <button
          aria-pressed={!review}
          onClick={() => {
            setReview(false)
            setLimit(20)
          }}
        >
          Matched · {strong}
        </button>
        <button
          aria-pressed={review}
          onClick={() => {
            setReview(true)
            setLimit(20)
          }}
        >
          Needs review · {uncertain}
        </button>
      </div>
      <p>
        {compilation
          ? 'Compare compilations with artist releases. Some also appear in Duplicates.'
          : 'Compare saved copies of the same song.'}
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
          key={JSON.stringify([review, row.keepId, row.other[0]?.id])}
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
  const [compilation, setCompilation] = useState(picks.length > 0)
  return (
    <>
      <p role="status">
        {audit.library.toLocaleString()} songs · {audit.playlists.toLocaleString()} playlists · Read only
      </p>
      <Coverage audit={audit} />
      <div className="appleKinds" role="group" aria-label="Findings">
        <button aria-pressed={compilation} onClick={() => setCompilation(true)}>
          Compilations
        </button>
        <button aria-pressed={!compilation} onClick={() => setCompilation(false)}>
          Duplicates
        </button>
      </div>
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

export function AppleReview({
  scan,
  close,
  playlist,
}: {
  scan: () => Promise<Audit>
  close: () => void
  playlist?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState<Audit>()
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
      <button className="bare" onClick={close}>
        <ArrowLeft /> Back
      </button>
      <h2>{playlist && !report && !busy ? 'Find duplicates' : 'Apple Music cleanup'}</h2>
      {report ? (
        <Report audit={report} />
      ) : busy ? (
        <Scanning />
      ) : (
        <>
          <p>Review repeat songs and compilation copies. Nothing gets added or removed.</p>
          {error && <p role="alert">{error}</p>}
          <div className="scanChoices">
            <button onClick={start}>
              <Disc3 />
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
        </>
      )}
    </section>
  )
}
