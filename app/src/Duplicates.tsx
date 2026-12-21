import { useState, type FormEvent } from 'react'
import { ArrowLeft, CopyCheck } from 'lucide-react'
import { decodeFile, parseTracks, type Track } from '../engine'
import { duplicateReview, type DuplicateReview } from '../engine/duplicateReview'
import { choice, choices, type Choice } from './duplicateChoice'
import { Brand } from './parts'

function release(track: Track) {
  return [
    track.album || 'Album unknown',
    track.explicit === null ? 'Rating unknown' : track.explicit ? 'Explicit' : 'Non-explicit',
    track.seconds &&
      Math.floor(Math.round(track.seconds) / 60) +
        ':' +
        String(Math.round(track.seconds) % 60).padStart(2, '0'),
  ]
    .filter(Boolean)
    .join(' · ')
}

export function Duplicates() {
  const [result, show] = useState<{ rows: DuplicateReview[]; count: number }>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  async function check(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const file = data.get('file') as File
    const text = String(data.get('tracks') || '').trim()
    fail('')
    wait(true)
    try {
      if (file.size && text) throw Error('Choose a file or paste a list, one at a time.')
      if (!file.size && !text) throw Error('Choose a playlist file or paste your tracks.')
      if (file.size > 25 * 1024 * 1024) throw Error('Choose an export smaller than 25 MB.')
      const tracks = parseTracks(file.size ? await decodeFile(file) : text)
      if (tracks.length > 25000) throw Error('Choose up to 25,000 tracks per check.')
      show({ count: tracks.length, rows: duplicateReview(tracks) })
    } catch (err) {
      fail(err instanceof Error ? err.message : 'Check the file and try again.')
    } finally {
      wait(false)
    }
  }
  return (
    <main className="dupPage">
      <Brand />
      <a className="backHome" href="/">
        <ArrowLeft size={16} /> Playlist tools
      </a>
      <h1>Find duplicates</h1>
      <p>Review repeated songs and different versions. Nothing is uploaded or removed.</p>
      {result ? (
        <DuplicateResults result={result} reset={() => show(undefined)} />
      ) : (
        <form onSubmit={check}>
          <label>
            Library or playlist export
            <input type="file" name="file" accept=".csv,.tsv,.txt,.json" />
          </label>
          <p>CSV, TSV, JSON or text. Album, recording code, length and rating help verify versions.</p>
          <label>
            Or paste tracks
            <textarea name="tracks" rows={4} placeholder={'Artist - Song title\nArtist - Song title'} />
          </label>
          {error && <p role="alert">{error}</p>}
          <button className="primary" disabled={busy}>
            <CopyCheck />
            {busy ? 'Checking…' : 'Check for duplicates'}
          </button>
        </form>
      )}
    </main>
  )
}

export function DuplicateResults({
  result,
  reset,
}: {
  result: { rows: DuplicateReview[]; count: number }
  reset: () => void
}) {
  const [tier, setTier] = useState<Choice | 'All'>('All')
  const label = (row: DuplicateReview) => choice(row.tier === 'exact', row.advice)
  const visible = result.rows.filter((row) => tier === 'All' || label(row) === tier)
  const [limit, more] = useState(25)
  return (
    <>
      <div className="resultHeader">
        <p role="status">
          {result.count.toLocaleString()} {result.count === 1 ? 'track' : 'tracks'} checked
          {choices.map((key) => {
            const count = result.rows.filter((row) => label(row) === key).length
            return count ? ' · ' + count.toLocaleString() + ' ' + key.toLowerCase() : ''
          })}
        </p>
        <button className="text" onClick={reset}>
          Check another list
        </button>
      </div>
      {result.rows.length > 0 && (
        <nav aria-label="Filter matches">
          {(['All', ...choices] as const).map((value) => (
            <button
              key={value}
              aria-pressed={tier === value}
              onClick={() => {
                setTier(value)
                more(25)
              }}
            >
              {value}
            </button>
          ))}
        </nav>
      )}
      {result.rows.length > 0 && !visible.length && <p>No groups in this category.</p>}
      {!result.rows.length && <p>No duplicate groups found in the tracks we could verify.</p>}
      {visible.slice(0, limit).map(({ keep, others, tier, reason, advice }, i) => (
        <article key={i} data-tier={tier}>
          <small>{choice(tier === 'exact', advice)}</small>
          <h2>
            {keep.title} · {keep.artist}
          </h2>
          <p>{advice?.reason ?? reason}</p>
          {[keep, ...others].map((t, j) => (
            <div className="copyRow" key={j}>
              <strong>
                {(tier === 'exact' || advice?.choice === 'prefer') && !j ? 'Preferred' : 'Copy ' + (j + 1)}
              </strong>
              <span>
                {t.title !== keep.title || t.artist !== keep.artist ? t.artist + ' — ' + t.title + ' · ' : ''}
                {release(t)}
              </span>
            </div>
          ))}
        </article>
      ))}
      {limit < visible.length && <button onClick={() => more(limit + 25)}>Show more</button>}
    </>
  )
}
