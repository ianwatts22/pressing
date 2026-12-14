import { useEffect, useState } from 'react'
import { Check, LoaderCircle, Square, Timer } from 'lucide-react'

export type Meter = {
  name: string
  tracks: number
  total?: number
  catalog?: number
  catalogTotal?: number
  done?: boolean
}
export type Scan = { started: number; finished?: number; rows: Meter[] }

export function elapsed(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':')
}

function Channel({ meter, index }: { meter: Meter; index: number }) {
  const { name, done, tracks, total, catalog, catalogTotal } = meter
  const details = catalog !== undefined && !done
  const max = details ? catalogTotal : total
  const current = details ? catalog : tracks
  const pct = done ? 100 : max ? Math.min(100, (100 * current) / max) : undefined
  const phase = done ? 'Ready' : details ? 'Album details' : 'Reading'
  return (
    <div className="channel">
      <div className="channelTop">
        <span className="channelNo">0{index + 1}</span>
        <b>{name}</b>
        <span className="count">
          {tracks.toLocaleString()}
          {!!total && !done && !details && <em> / {total.toLocaleString()}</em>} tracks
        </span>
      </div>
      <div className="signal">
        <div
          aria-label={name + ' · ' + phase}
          role="progressbar"
          aria-valuenow={pct === undefined ? undefined : Math.round(pct)}
          aria-valuetext={
            pct === undefined ? tracks.toLocaleString() + ' tracks read' : phase + ' ' + Math.round(pct) + '%'
          }
          className={'rail' + (done ? ' ready' : '') + (pct === undefined ? ' moving' : '')}
        >
          <div style={{ width: pct === undefined ? '38%' : pct + '%' }} />
        </div>
        <span className={done ? 'readyText' : ''}>
          {done ? (
            <>
              <Check size={14} />
              Ready
            </>
          ) : details ? (
            'Albums ' + current.toLocaleString() + (max ? ' / ' + max.toLocaleString() : '')
          ) : pct !== undefined ? (
            Math.floor(pct) + '%'
          ) : (
            'Reading'
          )}
        </span>
      </div>
    </div>
  )
}

export function Progress({ scan, cancel }: { scan: Scan; cancel: () => void }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const interval = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [])
  const finished = scan.rows.every((row) => row.done)
  return (
    <section className="console" aria-label="Live progress">
      <div className="consoleHead">
        <h2 role="status">
          <LoaderCircle className="spin" size={21} />
          {finished ? 'Comparing releases' : 'Reading your music'}
        </h2>
        <span className="timer">
          <Timer size={16} />
          {elapsed(Math.max(0, now - scan.started))}
        </span>
      </div>
      {scan.rows.map((row, i) => (
        <Channel key={i} meter={row} index={i} />
      ))}
      {scan.rows.length === 3 && (
        <p className="why">
          We check the playlist for matches and all saved songs for better copies you already own. A song can
          be in both.
        </p>
      )}
      <div className="consoleFoot">
        <span>Keep this tab open. Your library stays unchanged.</span>
        <button onClick={cancel}>
          <Square size={11} fill="currentColor" /> Stop
        </button>
      </div>
    </section>
  )
}
