import { useRef, useEffect, type ReactNode } from 'react'
import { X, Disc3, ArrowUpRight } from 'lucide-react'
import { services, searchUrl } from './library'
import { capture } from './analytics'
import type { Track } from '../engine'

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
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
          <h2>{title}</h2>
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
  const n = [...(track.album || track.title)].reduce((sum, c) => sum + c.charCodeAt(0), 0)
  const [a, b, c] = colors[n % colors.length]!
  return (
    <svg aria-hidden="true" className="cover" width={size} height={size} viewBox="0 0 60 60">
      <rect width="60" height="60" fill={a} />
      <g fill={b} transform={'rotate(' + (n % 180) + ' 30 30)'}>
        {n % 2 ? (
          <>
            <path d="M-20 0L80 52V66L-20 14ZM-20 24L80 76V90L-20 38Z" />
            <circle cx="41" cy="15" r="9" fill={c} />
          </>
        ) : (
          <>
            <circle cx="33" cy="25" r="30" />
            <circle cx="14" cy="33" r="21" fill={c} />
            <path fill={a} d="M0 41h60v4H0z" />
          </>
        )}
      </g>
    </svg>
  )
}

export function Sleeve({ set }: { set: boolean }) {
  return (
    <svg className="sleeve" viewBox="0 0 160 160" aria-hidden="true">
      <rect width="160" height="160" fill={set ? '#8588f5' : '#ff654f'} />
      <g fill="none" stroke="#211b22" strokeWidth="8" transform={set ? 'rotate(38 80 80)' : 'rotate(-29 80 80)'}>
        {[40, 53, 66, 79, 92, 105].map((r) => (
          <g key={r}>
            <circle cx="80" cy="0" r={r} />
            <path d={'M' + (80 - r) + ' 0v220'} />
          </g>
        ))}
      </g>
      <circle cx="118" cy="119" r="29" fill={set ? '#e4ff82' : '#fcecb9'} />
      <circle cx="118" cy="119" r="6" fill="#211b22" />
    </svg>
  )
}

export function Brand() {
  return (
    <a className="brand" href="/">
      <Disc3 size={32} strokeWidth={2.5} />
      Pass the Set
    </a>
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
          {s}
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
