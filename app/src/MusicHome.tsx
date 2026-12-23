import { ArrowRight, Menu, Link2, ListMusic, Play, ChevronRight } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { accountUrl, hasAccounts, type Panel } from './accountLinks'
import { Brand, Modal } from './parts'
import './musicHome.css'

const tools = [
  {
    key: 'sync',
    label: 'Sync playlists',
    short: 'Sync',
    description: 'Keep Spotify and Apple Music in sync.',
    offline: 'Compare playlists',
    help: 'See what’s missing between two playlists.',
    href: '/studio?new=1',
  },
  {
    key: 'scan',
    label: 'Find duplicates',
    short: 'Cleanup',
    description: 'Keep the right album version.',
    offline: 'Find duplicates',
    help: 'Check a library or playlist for repeat tracks.',
    href: '/studio?duplicates=1',
  },
  {
    key: 'share',
    label: 'Share a playlist',
    short: 'Share',
    description: 'Send a playlist or DJ tracklist.',
    offline: 'Share a tracklist',
    help: 'Create a link for a playlist or DJ set.',
    href: '/studio?share=1',
  },
] as const

function Print({ tool }: { tool: Panel }) {
  return (
    <svg className="toolPrint" aria-hidden viewBox="0 0 300 172" preserveAspectRatio="xMidYMid slice">
      <rect width="300" height="172" fill={{ sync: '#3449ee', scan: '#ff764d', share: '#bedd84' }[tool]} />
      {tool === 'sync' ? (
        <g transform="rotate(-27 150 86)">
          {[109, 191].map((x, i) => (
            <g key={x}>
              <circle cx={x} cy={86} r={77} fill={i ? '#111229' : '#e6f1ff'} />
              {Array.from({ length: 13 }, (_, j) => (
                <circle
                  key={j}
                  cx={x}
                  cy="86"
                  r={32 + 3.35 * j}
                  stroke={i ? '#525594' : '#9eb3fe'}
                  strokeWidth=".88"
                  fill="none"
                />
              ))}
              <circle cx={x} cy={86} r={27} fill={i ? '#c7d4ff' : '#334fe7'} />
              <circle cx={x} cy={86} r={4} fill="#111229" />
            </g>
          ))}
        </g>
      ) : tool === 'scan' ? (
        <g fill="none" stroke="#321414" strokeWidth="2.6" transform="rotate(-32 150 86)">
          {Array.from({ length: 18 }, (_, i) => (
            <ellipse
              key={i}
              cx={82 + i * 8}
              cy="86"
              rx={48}
              ry="77"
              stroke={i === 17 ? '#fff5e2' : undefined}
              strokeWidth={i === 17 ? 8 : undefined}
            />
          ))}
        </g>
      ) : (
        <g transform="rotate(-16 150 86)">
          {Array.from({ length: 42 }, (_, i) => (
            <path
              key={i}
              d={`M-20 ${i * 5 - 45}Q58 ${i * 5 - 135} 150 ${i * 5 - 21}T320 ${i * 5 - 33}`}
              fill="none"
              stroke={i % 12 === 0 ? '#fbffea' : '#102e22'}
              strokeWidth={i % 12 === 0 ? 4 : 2.6}
            />
          ))}
        </g>
      )}
    </svg>
  )
}

export function MusicTools({ open, cleanup }: { open?: (panel: Panel) => void; cleanup?: string }) {
  return (
    <div className="musicActions">
      {tools.map((tool) => {
        const online = hasAccounts || !!open
        const content = (
          <>
            <span className="printFrame">
              <Print tool={tool.key} />
            </span>
            <span className="toolName">
              <strong>{online ? tool.label : tool.offline}</strong>
              <span>{tool.key === 'scan' && cleanup ? cleanup : online ? tool.description : tool.help}</span>
            </span>
            <ArrowRight size={19} aria-hidden />
          </>
        )
        return open ? (
          <button key={tool.key} onClick={() => open(tool.key)}>
            {content}
          </button>
        ) : (
          <a key={tool.key} href={online ? accountUrl(tool.key) : tool.href}>
            {content}
          </a>
        )
      })}
    </div>
  )
}

function Navigation({ panel, go }: { panel?: Panel; go: (tool?: Panel) => void }) {
  const [menu, setMenu] = useState(false)
  function visit(tool?: Panel) {
    setMenu(false)
    go(tool)
  }
  const links = (
    <>
      <button aria-current={!panel ? 'page' : undefined} onClick={() => visit()}>
        Home
      </button>
      {tools.map((t) => (
        <button key={t.key} aria-current={t.key === panel ? 'page' : undefined} onClick={() => visit(t.key)}>
          {t.short}
        </button>
      ))}
    </>
  )
  return (
    <>
      <nav className="mainNav" aria-label="Music tools">
        {links}
      </nav>
      <button className="mobileNavButton" aria-label="Open navigation" onClick={() => setMenu(true)}>
        <Menu size={22} />
      </button>
      {menu && (
        <Modal title="Music tools" close={() => setMenu(false)}>
          <nav className="mobileNav" aria-label="Music tools">
            {links}
          </nav>
        </Modal>
      )}
    </>
  )
}

export function MusicHome({
  panel,
  go,
  profile,
  children,
  onLinks,
}: {
  panel?: Panel
  go?: (tool?: Panel) => void
  profile?: ReactNode
  children?: ReactNode
  onLinks?: () => void
}) {
  return (
    <div className={'musicHome' + (profile ? ' signedIn' : '') + (panel ? ' focusedHome' : '')}>
      <div className="musicBar">
        <Brand href={profile ? accountUrl() : '/'} />
        {go && <Navigation panel={panel} go={go} />}
        {profile ??
          (hasAccounts && (
            <a className="musicAccount" href={accountUrl()}>
              My account <ChevronRight size={16} />
            </a>
          ))}
      </div>
      <main>
        {!panel && (
          <h1>{profile ? 'Your music' : hasAccounts ? 'Your playlists, in sync.' : 'Playlist tools'}</h1>
        )}
        {children}
        {!panel && (
          <>
            {!profile && <MusicTools />}
            <div className="musicFoot">
              {!profile && (
                <p>
                  {hasAccounts
                    ? 'Sync and cleanup require a linked beta account.'
                    : 'Files stay on your device unless you share a tracklist.'}
                </p>
              )}
              <div>
                <a href="/studio?demo=playlist">
                  <Play size={15} />
                  Try the demo
                </a>
                {hasAccounts && (
                  <a href="/studio?tracklist=1">
                    <ListMusic size={18} />
                    DJ tracklist
                  </a>
                )}
                {onLinks ? (
                  <button onClick={onLinks}>
                    <Link2 size={17} />
                    Saved links
                  </button>
                ) : (
                  <a href="/studio?links=1">
                    <Link2 size={17} />
                    Saved links
                  </a>
                )}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  )
}
