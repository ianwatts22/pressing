import { ArrowRight, Menu, Link2, ListMusic, ChevronRight } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { accountUrl, hasAccounts, type Panel } from './accountLinks'
import { GlassRecord, ToolArt } from './art'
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

function Hero() {
  return (
    <section className="homeHero">
      <GlassRecord />
      <div className="homeIntro">
        <h1>{hasAccounts ? 'Your playlists, in sync' : 'Playlist tools'}</h1>
        <div className="homeActions">
          <a className="heroPrimary" href={hasAccounts ? accountUrl('sync') : '/studio?new=1'}>
            {hasAccounts ? 'Sync a playlist' : 'Compare two playlists'}
          </a>
          <a className="heroSecondary" href="/studio?demo=playlist">
            Try the demo
          </a>
        </div>
      </div>
      <a className="nowPlaying" href="/studio?demo=playlist">
        <span>
          <strong>After hours</strong>
          <small>Sample playlist</small>
        </span>
        <span>
          <strong>12</strong>
          <small>tracks</small>
        </span>
        <span className="needsYou">
          <strong>2</strong>
          <small>to review</small>
        </span>
        <ArrowRight size={19} aria-hidden />
      </a>
    </section>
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
              <ToolArt tool={tool.key} />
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
        {!panel && (profile ? <h1>Your music</h1> : <Hero />)}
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
                {profile && <a href="/studio?demo=playlist">Try the demo</a>}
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
