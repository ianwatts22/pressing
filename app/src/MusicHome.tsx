import { ArrowUpRight, ArrowRight, CircleUserRound, Disc3 } from 'lucide-react'
import type { ReactNode } from 'react'
import './musicHome.css'

const tools = [
  ['Compare playlists', 'See what’s missing between two playlist files.', 'new=1'],
  ['Find duplicates', 'Check a library or playlist for repeat tracks.', 'duplicates=1'],
  ['Share a tracklist', 'Paste a playlist or a DJ set and create a link.', 'share=1'],
] as const

function Artwork({ index }: { index: number }) {
  return (
    <svg viewBox="0 0 72 72" className="toolArt" aria-hidden="true">
      <rect width="72" height="72" fill={['#ff663d', '#a8cddf', '#efd65d'][index]} />
      {index === 0 ? (
        <>
          {[22, 50].map((cx, i) => (
            <g key={cx}>
              <circle cx={cx} cy={i ? 43 : 29} r="22" fill={i ? '#20231d' : '#fff8de'} />
              <circle cx={cx} cy={i ? 43 : 29} r="8" fill="#ff663d" />
              <circle cx={cx} cy={i ? 43 : 29} r="2" fill="#20231d" />
            </g>
          ))}
        </>
      ) : index === 1 ? (
        [0, 1, 2, 3, 4, 5].map((i) => (
          <ellipse
            key={i}
            cx={18 + i * 7.2}
            cy="36"
            rx="15"
            ry="26"
            transform="rotate(22 36 36)"
            stroke="#142a37"
            strokeWidth="2.6"
            fill="none"
          />
        ))
      ) : (
        <g transform="rotate(-18 36 36)" fill="#272519">
          {[10, 20, 36, 24, 50, 35, 18, 32, 14].map((h, i) => (
            <rect x={6 + i * 7} y={36 - h / 2} key={i} width="4" height={h} rx="2" />
          ))}
        </g>
      )}
    </svg>
  )
}

export function MusicHome({
  focused,
  profile,
  children,
  onLinks,
}: {
  focused?: boolean
  profile?: ReactNode
  children?: ReactNode
  onLinks?: () => void
}) {
  const account = (import.meta.env.VITE_ACCOUNT_ORIGIN || '') + '/account'
  return (
    <div className="musicHome">
      <div className="musicBar">
        <a href="/" className="musicLogo">
          <Disc3 size={28} strokeWidth={2.4} />
          Pass the Set
        </a>
        {profile ??
          (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY && (
            <a className="musicAccount" href={account}>
              <CircleUserRound size={18} />
              My account
            </a>
          ))}
      </div>
      <main>
        {!focused && (
          <h1>
            {profile ? 'Your music' : 'Playlist tools'}
            <span>.</span>
          </h1>
        )}
        {children}
        {!focused && (
          <>
            <div className="musicActions">
              {tools.map(([label, desc, search], index) => (
                <a key={label} href={'/studio?' + search}>
                  <Artwork index={index} />
                  <div>
                    <h2>{label}</h2>
                    <p>{desc}</p>
                  </div>
                  <ArrowRight size={21} />
                </a>
              ))}
            </div>
            <div className="musicFoot">
              <p>Files stay on your device. Only shared tracklists leave it.</p>
              <div>
                <a href="/studio?demo=playlist">
                  Try the demo <ArrowUpRight size={15} />
                </a>
                {onLinks ? (
                  <button onClick={onLinks}>Saved links</button>
                ) : (
                  <a href="/studio?links=1">Saved links</a>
                )}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  )
}
