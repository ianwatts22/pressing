import { Header } from './Header'
import { useState, useEffect, useMemo, useRef } from 'react'
import { ArrowUpRight, Copy, Download } from 'lucide-react'
import { cueTime, cueUrl, findCredits, scanHints, setLink, type SetEvidence } from '../../engine/setLinks'
import { previewDjSet } from '../../engine/djTracklist'
import './setPreview.css'

const verdictLabels = new Map([
  ['candidate', 'Possible match'],
  ['conflict', 'Sources disagree'],
  ['supported', 'Audio supports match'],
  ['reported', 'Mismatch reported'],
  ['unresolved', 'Unresolved'],
  ['corroborated', 'Tracklists agree'],
])

function Evidence({
  evidence,
  refresh,
  busy,
}: {
  evidence: SetEvidence
  refresh?: () => void
  busy: boolean
}) {
  const { videoId, revision, checks, discovery, links, cached } = evidence
  const plan = JSON.stringify({ videoId, revision, checks }, null, 2)
  return (
    <div className="setEvidence">
      <div>
        {links.length ? (
          <details>
            <summary>
              {links.length} source{links.length === 1 ? '' : 's'}
              {cached && ' · Cached'}
            </summary>
            {links.map(({ title, url, host, index }) => (
              <a key={index} href={url} target="_blank" rel="noreferrer">
                {title} <ArrowUpRight size={13} />
                <small>{host}</small>
              </a>
            ))}
          </details>
        ) : (
          <span>No linked sources{cached && ' · Cached'}</span>
        )}
        {discovery !== 'available' && (
          <small>{discovery === 'disabled' ? 'Source search off' : 'Source search unavailable'}</small>
        )}
      </div>
      {refresh ? (
        <button className="light" onClick={refresh} disabled={busy}>
          Refresh checks
        </button>
      ) : (
        checks.length > 0 && (
          <a
            className="scanPlan"
            aria-label="Download local scan plan (JSON)"
            download={'scan-' + videoId + '.json'}
            href={'data:application/json;charset=utf-8,' + encodeURIComponent(plan)}
          >
            <Download size={15} /> {checks.length} audio check{checks.length === 1 ? '' : 's'} · JSON
          </a>
        )
      )}
    </div>
  )
}

type ReportStatus = 'sending' | 'sent' | 'failed'

export function SetPreview() {
  const [reports, setReports] = useState<Map<number, ReportStatus>>(new Map())
  const [input, setInput] = useState('')
  const [paste, setPaste] = useState('')
  const [result, setResult] = useState<Awaited<ReturnType<typeof findCredits>>['result']>(null)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [unknown, filter] = useState(false)
  const [copied, copy] = useState<number>()
  const [fallback, show] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const url = setLink(input)
  const data = paste.trim() ? previewDjSet(paste, { normalizeMarkers: true }) : result
  const evidence = result?.evidence
  const verdicts = useMemo(
    () => new Map(evidence?.verdicts.map((verdict) => [verdict.start, verdict])),
    [evidence],
  )
  const stale = [...reports.values()].includes('sent')
  const sending = [...reports.values()].includes('sending')
  const hints = data && scanHints(data)
  const byline =
    result?.source === 'description'
      ? 'YouTube description'
      : result?.source === 'comment'
        ? 'YouTube comment · Unverified'
        : result?.source === 'discovery'
          ? 'External tracklist · Unverified'
          : 'ryser.id · Unverified'
  async function reportMismatch(start: number) {
    if (busy || !evidence || !controller.current) return
    const { signal } = controller.current
    const { videoId, revision } = evidence
    const mark = (status: ReportStatus) => setReports((prev) => new Map(prev).set(start, status))
    mark('sending')
    try {
      const response = await fetch('/set-report', {
        method: 'POST',
        headers: { 'X-Audit': 'local', 'Content-Type': 'text/plain' },
        body: JSON.stringify({ videoId, revision, start }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      })
      const ok = response.ok && (await response.json())?.ok === true
      if (!signal.aborted) mark(ok ? 'sent' : 'failed')
    } catch {
      if (!signal.aborted) mark('failed')
    }
  }

  async function find() {
    if (!url || busy || sending || paste.trim() || (result && !stale)) return
    const task = new AbortController()
    controller.current = task
    setBusy(true)
    setSearch('')
    setNotice('')
    try {
      const next = await findCredits(url, task.signal)
      if (task.signal.aborted) return
      setReports(new Map())
      setResult(next.result)
      setNotice(next.notice)
      setSearch(next.search ?? '')
    } catch {
      if (!task.signal.aborted) setNotice('Couldn’t reach the tracklist. You can paste credits below.')
    } finally {
      if (!task.signal.aborted) setBusy(false)
    }
  }
  function reset() {
    controller.current?.abort()
    setReports(new Map())
    setBusy(false)
    setNotice('')
    setResult(null)
    setSearch('')
    filter(false)
    copy(undefined)
    show('')
  }
  return (
    <div className="setPreview">
      <Header>DJ sets</Header>
      <h1>Identify a DJ set</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void find()
        }}
      >
        <label htmlFor="setLink">Public YouTube or SoundCloud set</label>
        <div className="setInput">
          <input
            type="url"
            id="setLink"
            value={input}
            placeholder="Paste a set link"
            maxLength={2000}
            onChange={(e) => {
              reset()
              setInput(e.target.value)
            }}
          />
          {!paste.trim() && (
            <button disabled={!url || busy || !!result}>{busy ? 'Looking…' : 'Find tracks'}</button>
          )}
        </div>
        {input && !url && <p role="alert">Use a full SoundCloud track link or a YouTube video link.</p>}
        <p>
          Checks public credits, sources and{' '}
          <a href="https://ryser.id/guides/api-and-mcp" target="_blank" rel="noreferrer">
            ryser.id
          </a>
          . No audio scan.
        </p>
      </form>
      {notice && <p role="status">{notice}</p>}
      {search && (!data || data.counts.unknown > 0) && (
        <a href={search} target="_blank" rel="noreferrer">
          Search 1001Tracklists <ArrowUpRight size={14} />
        </a>
      )}
      <details>
        <summary>Paste your own tracklist</summary>
        <textarea
          aria-label="Tracklist"
          rows={5}
          maxLength={18000}
          value={paste}
          placeholder={'00:00 Artist – Song\n04:31 ID – ID'}
          onChange={(e) => {
            reset()
            setPaste(e.target.value)
          }}
        />
      </details>
      {data && data.cues.length > 0 && (
        <section>
          <h2>{result?.title || 'Your tracklist'}</h2>
          {result &&
            (result.byline ? (
              <a href={result.byline} target="_blank" rel="noreferrer">
                {byline} <ArrowUpRight size={14} />
              </a>
            ) : (
              <span>{byline}</span>
            ))}
          {evidence && (
            <Evidence evidence={evidence} busy={busy || sending} refresh={stale ? find : undefined} />
          )}
          <div className="cueFilters">
            <button aria-pressed={!unknown} onClick={() => filter(false)}>
              All {data.counts.total}
            </button>
            <button aria-pressed={unknown} onClick={() => filter(true)}>
              {result?.source === 'directory' ? 'Gaps' : 'Unknown'} {data.counts.unknown}
            </button>
          </div>
          {hints && (
            <a download="scan-cues.txt" href={'data:text/plain;charset=utf-8,' + encodeURIComponent(hints)}>
              Export scan timestamps
            </a>
          )}
          {fallback && (
            <textarea
              readOnly
              aria-label="Copy this message"
              value={fallback}
              onFocus={(e) => e.target.select()}
            />
          )}
          <ol>
            {data.cues
              .filter((c) => !unknown || c.issues.includes('unknown'))
              .map((c) => {
                const time = c.startSeconds === null ? '—' : cueTime(c.startSeconds)
                const jump = url && c.startSeconds !== null ? cueUrl(url, c.startSeconds) : undefined
                const ask = c.issues.includes('unknown')
                const start = c.startSeconds
                const copyLabel = copied === c.line ? 'Copied' : ask ? 'Copy ID request' : 'Copy link'
                const verdict = start === null ? undefined : verdicts.get(start)
                const report = start === null ? undefined : reports.get(start)
                const reported = report === 'sent' || verdict?.state === 'reported'
                const label = reported ? 'Mismatch reported' : verdict && verdictLabels.get(verdict.state)
                return (
                  <li key={c.line}>
                    {jump ? (
                      <a href={jump} target="_blank" rel="noreferrer">
                        {time}
                        <ArrowUpRight size={13} />
                      </a>
                    ) : (
                      <span>{time}</span>
                    )}
                    <div>
                      {c.layers.length
                        ? c.layers.map((l, i) => (
                            <div key={i}>
                              <strong>
                                {l.title && l.title !== 'ID'
                                  ? l.title
                                  : result?.source === 'directory'
                                    ? 'Unidentified section'
                                    : 'Unknown ID'}
                              </strong>
                              {l.artist && l.artist !== 'ID' && <small>{l.artist}</small>}
                            </div>
                          ))
                        : 'Check this line'}
                      {label && (
                        <small
                          className="cueVerdict"
                          aria-live="polite"
                          data-state={reported ? 'reported' : verdict?.state}
                        >
                          {label}
                        </small>
                      )}
                      {verdict?.audioLead && !reported && <small>Audio lead · {verdict.audioLead}</small>}
                      {verdict?.lead && (
                        <small>
                          Unverified lead ·{' '}
                          <a href={verdict.lead.url} target="_blank" rel="noreferrer">
                            {verdict.lead.title} <ArrowUpRight size={12} />
                          </a>
                        </small>
                      )}
                      {evidence && start !== null && !reported && (
                        <>
                          <button
                            className="reportMismatch"
                            disabled={busy || report === 'sending'}
                            onClick={() => void reportMismatch(start)}
                          >
                            {report === 'sending' ? 'Reporting…' : 'Report mismatch'}
                          </button>
                          {report === 'failed' && (
                            <small role="alert">Couldn’t save the report. Try again.</small>
                          )}
                        </>
                      )}
                      {c.issues.includes('unreleased') && <small>Unreleased</small>}
                      {c.issues.some((i) => ['check_order', 'invalid_timestamp'].includes(i)) && (
                        <small>Check timestamp</small>
                      )}
                    </div>
                    {jump && (
                      <button
                        className={ask || copied === c.line ? 'light' : 'light copyLink'}
                        title={copyLabel}
                        onClick={async () => {
                          const text =
                            (ask ? 'Anyone know this ID at ' + time + '? ' : 'Listen at ' + time + ' ') + jump
                          try {
                            await navigator.clipboard.writeText(text)
                            copy(c.line)
                            show('')
                          } catch {
                            show(text)
                          }
                        }}
                      >
                        <Copy size={14} />
                        <span>{copyLabel}</span>
                      </button>
                    )}
                  </li>
                )
              })}
          </ol>
          {unknown && !data.counts.unknown && <p>No unknown IDs in these credits.</p>}
        </section>
      )}
    </div>
  )
}
