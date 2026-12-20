import { useState, type FormEvent } from 'react'
import { ArrowLeft, CopyCheck } from 'lucide-react'
import { decodeFile, parseTracks, type Track } from '../engine'
import { duplicateReview, type DuplicateReview } from '../engine/duplicateReview'
import { Brand } from './parts'

function release(track: Track) {
  return [
    track.album || 'Album unknown',
    track.explicit === null ? 'Rating unknown' : track.explicit ? 'Explicit' : 'Non-explicit',
    track.seconds && Math.round(track.seconds) + 's',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function Duplicates() {
  const [result, show] = useState<{ rows: DuplicateReview[]; count: number }>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [tier, setTier] = useState<'all' | 'exact' | 'review'>('all')
  const visible = result?.rows.filter((row) => tier === 'all' || row.tier === tier) ?? []
  const [limit, more] = useState(25)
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
      setTier('all')
      more(25)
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
      {result ? (
        <>
          <p role="status">
            {result.count.toLocaleString()} tracks checked ·{' '}
            {result.rows.filter((r) => r.tier === 'exact').length} exact groups ·{' '}
            {result.rows.filter((r) => r.tier === 'review').length} to review
          </p>
          <button className="text" onClick={() => show(undefined)}>
            Check another list
          </button>
          {result.rows.length > 0 && (
            <nav aria-label="Filter matches">
              {(['all', 'exact', 'review'] as const).map((value) => (
                <button
                  key={value}
                  aria-pressed={tier === value}
                  onClick={() => {
                    setTier(value)
                    more(25)
                  }}
                >
                  {{ all: 'All', exact: 'Same recording', review: 'Needs review' }[value]}
                </button>
              ))}
            </nav>
          )}
          {result.rows.length > 0 && !visible.length && <p>No groups in this category.</p>}
          {!result.rows.length && (
            <p>
              No duplicates found with the details provided. Include recording codes for a more complete
              check.
            </p>
          )}
          {visible.slice(0, limit).map(({ keep, others, tier, reason }, i) => (
            <article key={i} data-tier={tier}>
              <small>{tier === 'exact' ? 'Same recording' : 'Needs review'}</small>
              <h2>
                {keep.title} · {keep.artist}
              </h2>
              <p>{reason}</p>
              {[keep, ...others].map((t, j) => (
                <div key={j}>
                  <strong>{tier === 'exact' && !j ? 'Preferred' : 'Copy ' + (j + 1)}</strong>{' '}
                  {t.title !== keep.title || t.artist !== keep.artist
                    ? t.artist + ' — ' + t.title + ' · '
                    : ''}
                  {release(t)}
                </div>
              ))}
            </article>
          ))}
          {limit < visible.length && <button onClick={() => more(limit + 25)}>Show more</button>}
        </>
      ) : (
        <form onSubmit={check}>
          <label>
            Library or playlist export
            <input type="file" name="file" accept=".csv,.tsv,.txt,.json" />
          </label>
          <p>CSV, TSV, JSON or text. Include ISRC, album, duration and rating to verify versions.</p>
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
      <p>Only this list is checked. Nothing is uploaded or removed.</p>
    </main>
  )
}
