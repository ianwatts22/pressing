import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeftRight, ArrowRight, Check, ChevronDown, RotateCcw } from 'lucide-react'
import { siSoundcloud } from 'simple-icons'
import { Header, ServiceIcon } from '../Header'
import {
  initialLists,
  lists,
  preview,
  readFixtures,
  simulate,
  type Fixtures,
  type Partner,
  type Service,
} from './fixtures'
import '../personal.css'
import './style.css'

function duration(seconds: number | null) {
  if (!seconds) return ''
  const value = Math.round(seconds)
  return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0')
}

function Icon({ service }: { service: Service }) {
  if (service !== 'SoundCloud') return <ServiceIcon apple={service === 'Apple Music'} />
  return (
    <svg width="25" height="25" viewBox="0 0 24 24" fill="#ff650d" aria-hidden>
      <path d={siSoundcloud.path} />
    </svg>
  )
}

function Sandbox({ data }: { data: Fixtures }) {
  const [index, setIndex] = useState(0)
  const [partner, setPartner] = useState<Partner>('Spotify')
  const [reverse, flip] = useState(false)
  const [sessions, save] = useState(() => lists.map((_, i) => initialLists(data, i)))
  const [reviews, remember] = useState<Record<string, Record<string, string>>>({})
  const [notice, report] = useState('')
  const [from, to]: [Service, Service] = reverse ? [partner, 'SoundCloud'] : ['SoundCloud', partner]
  const scope = [index, from, to].join('/')
  const choices = reviews[scope] ?? {}
  const playlists = sessions[index]!
  const rows = preview(data, playlists, from, to, choices)
  const additions = rows.filter((r) => r.state === 'add').length
  const held = rows.filter((r) => r.state === 'review' || r.state === 'unmatched').length
  const next = (from === 'SoundCloud' ? data.uploads : data[from]).find(
    (t) =>
      t.available &&
      t.artist &&
      !playlists[from].some((p) => p.id === t.id) &&
      !playlists[to].some((p) => p.isrc === t.isrc) &&
      t.isrc,
  )
  function update(pair: typeof playlists) {
    save(sessions.map((p, i) => (i === index ? pair : p)))
  }
  function choose(key: string, id: string) {
    const copy = { ...choices }
    if (id) copy[key] = id
    else delete copy[key]
    remember({ ...reviews, [scope]: copy })
    report('')
  }
  function sync() {
    const { updated, added } = simulate(data, playlists, from, to, choices)
    update(updated)
    report(
      added
        ? 'Added ' + added + ' to ' + to + ' · ' + updated[to].length + ' tracks now'
        : 'Checked again · No new matches',
    )
  }
  function service(name: Service) {
    return (
      <div className="cloudService">
        <Icon service={name} />
        <div>
          <strong>{name}</strong>
          <span>
            {name === from ? 'From' : 'To'} · {playlists[name].length} tracks
          </span>
        </div>
      </div>
    )
  }
  return (
    <>
      <Header home>Offline demo</Header>
      <div className="cloudIntro">
        <div className={'cover cover' + index} aria-hidden>
          <i />
        </div>
        <div>
          <div className="tag">Sample playlist</div>
          <label className="albumPicker">
            <h1>{lists[index]!.title}</h1>
            <ChevronDown />
            <select
              value={index}
              aria-label="Sample playlist"
              onChange={(e) => {
                setIndex(Number(e.target.value))
                report('')
              }}
            >
              {lists.map((l, i) => (
                <option value={i} key={l.title}>
                  {l.title}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <div className="cloudPair">
        <div className="cloudOptions">
          {(['Spotify', 'Apple Music'] as const).map((p) => (
            <button
              key={p}
              aria-pressed={partner === p}
              onClick={() => {
                setPartner(p)
                report('')
              }}
            >
              {p}
            </button>
          ))}
        </div>
        <div className="cloudRoute">
          {service(from)}
          <button
            className="swap"
            aria-label="Reverse sync direction"
            title="Reverse sync direction"
            onClick={() => {
              flip(!reverse)
              report('')
            }}
          >
            <ArrowLeftRight size={18} />
          </button>
          {service(to)}
        </div>
        <div className="cloudAction">
          <div>
            <strong>{additions ? additions + ' ready to add' : 'No new matches'}</strong>
            <span>{held ? held + ' held back' : 'All tracks accounted for'} · Additions only</span>
          </div>
          <button onClick={sync}>
            {additions ? 'Simulate sync' : 'Check again'} <ArrowRight size={17} />
          </button>
        </div>
      </div>
      <div role="status" className="cloudNotice">
        {notice || 'Sample data only. No accounts connected.'}
      </div>
      <div className="cloudHeading">
        <h2>{from} tracks</h2>
        {next && (
          <button
            className="light"
            onClick={() => {
              update({ ...playlists, [from]: [...playlists[from], next] })
              report('Added “' + next.title + '” to the sample source')
            }}
          >
            + Sample track
          </button>
        )}
      </div>
      <ol className="cloudTracks">
        {rows.map(({ song, state, reason, options, pick }, i) => (
          <li key={scope + i}>
            <span className="cloudNumber">{String(i + 1).padStart(2, '0')}</span>
            <div className="cloudSong">
              <strong>{song.title}</strong>
              <span>
                {song.artist || 'Unknown artist'}
                {'uploader' in song && typeof song.uploader === 'string' && ' · Uploaded by ' + song.uploader}
              </span>
              <span>
                {reason}
                {pick?.album && ' · ' + pick.album}
              </span>
            </div>
            <div className={'cloudState ' + state}>
              {state === 'present' && <Check size={15} />}
              {
                {
                  add: 'Ready',
                  present: 'In playlist',
                  repeat: 'Repeat',
                  review: 'Review',
                  unmatched: 'Held',
                }[state]
              }
            </div>
            {options && (
              <div className="cloudChoices">
                {options.map((t) => (
                  <button className="light" key={t.id} onClick={() => choose(song.id, t.id)}>
                    {t.inPlaylist ? 'Confirm' : 'Use'} {t.album || t.title} · {t.artist}{' '}
                    {t.explicit ? '(Explicit)' : t.explicit === false ? '(Non-explicit)' : ''} ·{' '}
                    {duration(t.seconds)}
                  </button>
                ))}
              </div>
            )}
            {choices[song.id] && state === 'add' && (
              <button className="light cloudUndo" onClick={() => choose(song.id, '')}>
                Undo choice
              </button>
            )}
          </li>
        ))}
      </ol>
      <details className="cloudResult" key={scope}>
        <summary>
          {to} playlist · {playlists[to].length} tracks
        </summary>
        <ol>
          {playlists[to].map((t, i) => (
            <li key={i}>
              {t.title} · {t.artist || 'Unknown artist'}
            </li>
          ))}
        </ol>
      </details>
      <button
        className="light cloudReset"
        onClick={() => {
          save(lists.map((_, i) => initialLists(data, i)))
          remember({})
          report('All sample playlists reset')
        }}
      >
        <RotateCcw size={15} />
        Reset demo
      </button>
    </>
  )
}
const root = createRoot(document.getElementById('sandbox')!)
readFixtures()
  .then((data) => root.render(<Sandbox data={data} />))
  .catch(() => root.render(<p role="alert">Couldn’t read the sample playlists. Reload to retry.</p>))
