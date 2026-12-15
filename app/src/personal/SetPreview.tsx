import { Header } from './Header'
import { useState, useEffect, useRef } from 'react'
import { ArrowUpRight, Copy } from 'lucide-react'
import { cueTime, cueUrl, findCredits, scanHints, setLink } from '../../engine/setLinks'
import { previewDjSet } from '../../engine/djTracklist'
import './setPreview.css'

export function SetPreview() {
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
  const hints = data && scanHints(data)
  async function find() {
    if (!url || busy || paste.trim() || result) return
    const task = new AbortController()
    controller.current = task
    setBusy(true)
    setSearch('')
    setNotice('')
    try {
      const next = await findCredits(url, task.signal)
      if (task.signal.aborted) return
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
          Checks YouTube credits, comments and{' '}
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
          {result && (
            <a href={result.byline} target="_blank" rel="noreferrer">
              {result.source === 'description'
                ? 'YouTube description'
                : result.source === 'comment'
                  ? 'YouTube comment · Unverified'
                  : 'ryser.id · Unverified'}{' '}
              <ArrowUpRight size={14} />
            </a>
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
                      {c.issues.includes('unreleased') && <small>Unreleased</small>}
                      {c.issues.some((i) => ['check_order', 'invalid_timestamp'].includes(i)) && (
                        <small>Check timestamp</small>
                      )}
                    </div>
                    {jump && (
                      <button
                        className="light"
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
                        {copied === c.line ? 'Copied' : ask ? 'Copy ID request' : 'Copy link'}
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
