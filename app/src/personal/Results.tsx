import { Corrected } from './Corrected'
import { PlaylistComparison } from './PlaylistComparison'
import { EditionSettings } from './EditionSettings'
import { Cleanup } from './Cleanup'
import { reviewSample } from '../../engine/sampling'
import { Download } from 'lucide-react'
import { useEffect, useState } from 'react'
import { catalogForReport, Releases } from './Releases'
import type { Summary } from './main'
import { duplicates, type AuditStatus } from '../../engine/audit'
import type { Track } from '../../engine/types'
import { code, isCompilation } from '../../engine/matcher'

// Private localhost preview. Ian can remove the switch after reviewing the flow.
function previewEnabled() {
  try {
    const opt = new URLSearchParams(location.search).get('releases')
    if (opt === '1' || opt === '0') sessionStorage.setItem('pts.releases', opt)
    return sessionStorage.getItem('pts.releases') === '1'
  } catch {
    return false
  }
}
export const previewEditions = previewEnabled()
const preview = previewEditions

export function sourceSummary(tracks: Track[], skipped: number, playlist: boolean) {
  const groups = duplicates(tracks, playlist ? 'playlist' : 'library')
  const compilations = tracks.filter((song) => isCompilation(song))
  return {
    tracks: tracks.length,
    skipped,
    codes: tracks.filter(code).length,
    groups,
    compilations,
  }
}

export function SpotifyResults({ data }: { data: ReturnType<typeof sourceSummary> }) {
  const { tracks, skipped, codes, groups, compilations } = data
  const shared = groups.filter((g) => g.kind === 'sameRecording')
  const differentAlbums = shared.filter((g) => new Set(g.tracks.map((t) => t.album)).size > 1)
  return (
    <section id="spotify-check">
      <h2>Spotify only</h2>
      <p>
        {tracks} readable · {skipped} skipped · {codes} with ISRC ·{' '}
        {groups.filter((g) => g.kind === 'sameId').length} repeated ID groups · {shared.length} recordings
        with multiple IDs ({differentAlbums.length} with different album titles) · {compilations.length}{' '}
        possible compilation tracks
      </p>
      {groups.map((g, i) => (
        <article key={i}>
          <strong>{g.kind === 'sameId' ? 'Repeated ID' : 'Same recording under different IDs'}</strong>
          {g.tracks.map((track, j) => (
            <Song key={j} track={track} spotify />
          ))}
        </article>
      ))}
      {compilations.length > 0 && (
        <details>
          <summary>Review possible compilations</summary>
          {compilations.map((track, i) => (
            <Song key={i} track={track} spotify />
          ))}
        </details>
      )}
    </section>
  )
}
const labels = {
  compilation: 'Possible compilations',
  version: 'Version conflicts',
  libraryOnly: 'Only in library',
  missing: 'No candidate',
  uncertain: 'Needs review',
  matched: 'Same release',
  duplicates: 'Duplicate groups',
}
type Filter = AuditStatus | 'duplicates'
function Song({ track, spotify = false }: { track: Track; spotify?: boolean }) {
  const name = track.artist + ' · ' + track.title
  return (
    <div>
      {spotify ? (
        <a
          href={'https://open.spotify.com/track/' + encodeURIComponent(track.id)}
          target="_blank"
          rel="noreferrer"
        >
          {name}
        </a>
      ) : (
        <b>{name}</b>
      )}
      <small>
        {track.album || 'Unknown album'} ·{' '}
        {track.explicit === null ? 'Unrated' : track.explicit ? 'Explicit' : 'Non-explicit'} ·{' '}
        {track.isrc || 'No ISRC'}
      </small>
    </div>
  )
}
function downloadSample(data: Summary) {
  const blob = new Blob([JSON.stringify(reviewSample(data.report))], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'pass-the-set-review-' + Date.now() + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export function Results({
  data,
  user,
  developer,
  onSaving,
}: {
  onSaving: (saving: boolean) => void
  data: Summary
  user: string
  developer: string
}) {
  const {
    sizes,
    skips,
    source,
    target,
    report: { rows, duplicates, counts },
  } = data
  const [catalog, setCatalog] = useState<ReturnType<typeof catalogForReport>>()
  useEffect(() => {
    if (!preview) return
    const next = catalogForReport(user, developer, data.collection)
    setCatalog(next)
    return next.stop
  }, [data, user, developer])
  const total = { ...counts, duplicates: duplicates.length }
  const filters = Object.keys(labels) as Filter[]
  const [filter, choose] = useState<Filter>(filters.find((key) => total[key]) ?? 'matched')
  const [limit, more] = useState(40)
  const [query, search] = useState('')
  const contains = (t?: Track) =>
    t && [t.artist, t.album, t.title, t.isrc].join(' ').toLowerCase().includes(query.toLowerCase().trim())
  const entries =
    filter === 'duplicates'
      ? duplicates.filter((g) => g.tracks.some(contains))
      : rows.filter(
          (r) => r.status === filter && (contains(r.source) || contains(r.target) || contains(r.alternative)),
        )
  return (
    <section id="report">
      <h2>
        {source} → {target}
      </h2>
      <p>
        {sizes
          .map(
            (n, i) =>
              ['Spotify', 'Apple · all saved songs', 'Apple playlist · ' + target][i] +
              ' ' +
              n.toLocaleString() +
              (skips[i] ? ' (' + skips[i] + ' skipped)' : ''),
          )
          .join(' · ')}
      </p>
      <p>
        {data.playlist && 'Saved songs and playlist entries can overlap. '}
        Each Apple collection is checked separately.
      </p>
      {data.degraded > 0 && (
        <p role="alert">
          {data.degraded} Apple catalog lookups failed. Treat unverified results as incomplete.
        </p>
      )}
      {preview && data.likedSongs && (
        <Corrected
          collection={data.collection}
          onSaving={onSaving}
          sources={data.likedSongs}
          developer={developer}
          user={user}
        />
      )}
      {preview && data.playlist && <PlaylistComparison data={data} />}
      {preview && <EditionSettings />}
      <Cleanup editionPreview={preview} data={data} user={user} developer={developer} />
      <div className="actions">
        {filters
          .filter((k) => k === filter || total[k] > 0)
          .map((k) => (
            <button
              key={k}
              aria-pressed={k === filter}
              onClick={() => {
                choose(k)
                more(40)
              }}
            >
              {labels[k]} · {total[k]}
            </button>
          ))}
      </div>
      <input
        type="search"
        aria-label="Search results"
        placeholder="Search artists, songs, albums or ISRC"
        value={query}
        onChange={(e) => {
          search(e.target.value)
          more(40)
        }}
      />
      {!entries.length && <p>No matching entries.</p>}
      {entries.slice(0, limit).map((r, i) => (
        <article key={i}>
          {'scope' in r ? (
            <>
              <strong>
                Apple {r.scope} · {r.kind === 'sameId' ? 'Repeated ID' : 'Same recording under different IDs'}{' '}
                · {r.tracks.length} entries
              </strong>
              {r.tracks.map((t, j) => (
                <Song key={j} track={t} />
              ))}
            </>
          ) : (
            <>
              <strong>{r.reason}</strong>
              <small>Spotify</small>
              <Song track={r.source} spotify />
              {r.target && (
                <>
                  <small>Apple Music</small>
                  <Song track={r.target} />
                </>
              )}
              {r.alternative && (
                <>
                  <small>Also in your library</small>
                  <Song track={r.alternative} />
                </>
              )}
              {catalog && <Releases key={r.source.id} catalog={catalog} source={r.source} />}
            </>
          )}
        </article>
      ))}
      {limit < entries.length && <button onClick={() => more(limit + 40)}>Show more</button>}
      <div className="reviewInfo">
        <button className="light" onClick={() => downloadSample(data)}>
          <Download size={14} /> Save review sample
        </button>
        <small>Private JSON · up to 50 per outcome</small>
      </div>
    </section>
  )
}
