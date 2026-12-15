import { useMemo, useState } from 'react'
import { comparePlaylists } from '../../engine/consolidateComparison'
import type { Summary } from './main'

function Side({
  name,
  rows,
  incomplete,
}: {
  name: string
  rows: ReturnType<typeof comparePlaylists>['apple']
  incomplete: boolean
}) {
  const [limit, more] = useState(10)
  if (!rows.length) return null
  return (
    <section>
      <h3>
        {name} · {rows.length.toLocaleString()} unmatched
      </h3>
      {rows.slice(0, limit).map(({ track, position, review }) => (
        <p key={position}>
          <b>
            {!incomplete && '#' + position + ' · '}
            {track.artist} · {track.title}
          </b>
          <small>
            {track.album || 'Unknown release'} · {review ? 'Needs review' : 'No counterpart found'}
          </small>
        </p>
      ))}
      {rows.length > limit && (
        <button className="light" onClick={() => more(limit + 20)}>
          Show more
        </button>
      )}
    </section>
  )
}

export function PlaylistComparison({ data }: { data: Summary }) {
  const incomplete = !!(
    data.skips[0] ||
    data.skips[2] ||
    data.playlist?.skipped ||
    data.playlist?.skippedPositions?.length ||
    data.degraded
  )
  const comparison = useMemo(
    () =>
      data.playlist &&
      comparePlaylists(
        data.report.rows.map((r) => r.source),
        data.playlist.tracks,
        incomplete,
      ),
    [data, incomplete],
  )
  if (!comparison || !data.playlist) return null
  const differences = comparison.apple.length + comparison.spotify.length
  return (
    <details className="cleanup">
      <summary>
        Compare both sides · {incomplete ? 'Partial read · ' : ''}
        {differences.toLocaleString()} {differences === 1 ? 'difference' : 'differences'}
        {incomplete ? ' in tracks checked' : ''}
      </summary>
      <p>
        {comparison.matched.toLocaleString()} matched · {comparison.spotify.length.toLocaleString()} unmatched
        on Spotify · {comparison.apple.length.toLocaleString()} unmatched on Apple Music
      </p>
      <p>
        Repeats count separately. Differences can be new tracks, removals or other editions. No changes made.
      </p>
      {incomplete && (
        <small role="alert">Some entries couldn’t be verified. All differences need review.</small>
      )}
      <Side name={'Spotify · ' + data.source} rows={comparison.spotify} incomplete={incomplete} />
      <Side name={'Apple Music · ' + data.playlist.name} rows={comparison.apple} incomplete={incomplete} />
    </details>
  )
}
