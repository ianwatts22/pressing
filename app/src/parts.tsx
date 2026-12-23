import { useRef, useEffect, type ReactNode } from 'react'
import { X, ArrowUpRight } from 'lucide-react'
import { siSpotify, siApplemusic, siSoundcloud, siYoutubemusic } from 'simple-icons'
import { services, searchUrl } from './library'
import { capture } from './analytics'
import type { Track } from '../engine'

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    // Start at the title so the browser doesn't highlight Close first.
    heading.current?.focus({ preventScroll: true })
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="modal">
        <div className="line">
          <h2 ref={heading} tabIndex={-1}>
            {title}
          </h2>
          <button type="button" className="bare" onClick={close} aria-label="Close">
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

const colors = [
  ['#5c285b', '#f7973e', '#ffd470'],
  ['#ff6818', '#ff9d39', '#fff4d7'],
  ['#28407d', '#ed7554', '#9bd5da'],
  ['#663920', '#bf875a', '#f6d4ac'],
  ['#cadaaa', '#396146', '#8e9c82'],
  ['#71b2b7', '#375571', '#f3f2b8'],
  ['#692426', '#cf4938', '#ffc16f'],
  ['#1d3561', '#557ac4', '#ecbfc4'],
  ['#3c2e2b', '#cab2a7', '#ed6350'],
]
export function Cover({ track, size = 42 }: { track: Track; size?: number }) {
  // The same album always gets the same print.
  const n = [...(track.album || track.title)].reduce((hash, c) => (hash * 33 + c.charCodeAt(0)) >>> 0, 7)
  const [a, b, c] = colors[n % colors.length]!
  return (
    <svg aria-hidden="true" className="cover" width={size} height={size} viewBox="0 0 60 60">
      <rect width="60" height="60" fill={a} />
      <g transform={'rotate(' + ((n >>> 9) % 4) * 90 + ' 30 30)'}>
        {
          [
            <>
              <circle cx="60" cy="60" r="50" fill={b} />
              <circle cx="60" cy="60" r="34" fill={c} />
              <circle cx="60" cy="60" r="18" fill={a} />
            </>,
            <>
              <path d="M0 30a30 30 0 0 1 60 0Z" fill={b} />
              <path d="M0 60a30 30 0 0 1 60 0Z" fill={c} />
            </>,
            <>
              <path d="M0 0h20v60H0Z" fill={b} />
              <circle cx="40" cy="30" r="12" fill={c} />
            </>,
            <>
              <path d="M0 0L60 60H0Z" fill={b} />
              <circle cx="30" cy="30" r="13" fill={c} />
            </>,
            <>
              <path d="M0 0h30a30 30 0 0 1-30 30ZM60 60H30a30 30 0 0 1 30-30Z" fill={b} />
              <path d="M60 0v30A30 30 0 0 1 30 0ZM0 60V30a30 30 0 0 1 30 30Z" fill={c} />
            </>,
          ][(n >>> 5) % 5]
        }
      </g>
    </svg>
  )
}

export function Sleeve({ set }: { set: boolean }) {
  return (
    <svg className="sleeve" viewBox="0 0 160 160" aria-hidden="true">
      <rect width="160" height="160" fill="#21221f" />
      <circle cx="80" cy="73" r="49" fill={set ? '#aaa1ff' : '#ff592e'} />
      {Array.from({ length: 15 }, (_, i) => (
        <path
          key={i}
          d={`M-2 ${64 + i * 5} C 45 ${30 + i * 6}, 100 ${114 + i * 4}, 162 ${60 + i * 5} V162H-2Z`}
          stroke="#f8f6ee"
          strokeWidth="1.4"
          fill="#21221f"
        />
      ))}
    </svg>
  )
}

export function Brand({ href = '/' }: { href?: string }) {
  return (
    <a className="brand" href={href}>
      <svg aria-hidden="true" className="recordLogo" viewBox="0 0 36 36" width="32" height="32">
        <circle cx="18" cy="18" r="18" />
        <g stroke="currentColor" fill="none" strokeLinecap="round" transform="rotate(28 18 18)">
          <circle cx="18" cy="18" r="4.1" strokeWidth="3.5" />
          <path
            d="M9 13a10.3 10.3 0 0 0 0 10M27 23a10.3 10.3 0 0 0 0-10M6 10a14.4 14.4 0 0 0 0 16M30 26a14.4 14.4 0 0 0 0-16"
            strokeWidth="2"
          />
        </g>
      </svg>
      Pass the Set
    </a>
  )
}
const icons = new Map([
  ['Spotify', siSpotify],
  ['Apple Music', siApplemusic],
  ['SoundCloud', siSoundcloud],
  ['YouTube Music', siYoutubemusic],
])

export function ServiceName({ name }: { name: string }) {
  const icon = icons.get(name)
  return (
    <span className="serviceName">
      {icon && (
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill={'#' + icon.hex}>
          <path d={icon.path} />
        </svg>
      )}
      {name}
    </span>
  )
}

export function Listen({ song }: { song: Track }) {
  return (
    <div className="listen">
      <h3>Find this track</h3>
      {services.map((s) => (
        <a
          key={s}
          target="_blank"
          rel="noreferrer"
          href={searchUrl(s, song)}
          onClick={() => capture('service_search_opened', { service: s })}
        >
          <ServiceName name={s} />
          <ArrowUpRight size={15} />
        </a>
      ))}
    </div>
  )
}
export function facts(t: Track) {
  const length = Math.round(t.seconds || 0)
  return [
    length ? Math.floor(length / 60) + ':' + String(length % 60).padStart(2, '0') : '',
    t.explicit === true ? 'Explicit' : t.explicit === false ? 'Non-explicit' : '',
    t.library ? 'In library' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
